//! A disposable copy of a project: a run can change everything in it, and the project stays as it is.

use super::folder::remove_tree;
use super::pattern::Folded;
use super::plan::{closed_places, real_folder, refuse};
use crate::error::Result;
use crate::text::fold;
use nix::dir::Dir;
use nix::errno::Errno;
use nix::fcntl::{AtFlags, OFlag, openat, readlinkat};
use nix::sys::stat::{Mode, SFlag, fstatat};
use std::ffi::{OsStr, OsString};
use std::fs::{self, File, OpenOptions, Permissions};
use std::io::{self, BufWriter, ErrorKind};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt, symlink};
use std::path::{Component, Path, PathBuf};
use tempfile::TempDir;

/// A larger project than this needs a worktree instead.
const MAX_ENTRIES: usize = 500_000;
/// More links than this on one way are no way. Linux follows 40 and macOS 32.
const MAX_LINKS: usize = 40;

/// The copy. It is removed when it is dropped.
#[derive(Debug)]
pub struct Overlay {
    /// Nothing only while it is dropped.
    folder: Option<TempDir>,
    root: PathBuf,
    left_out: Vec<PathBuf>,
}

fn failed(error: &io::Error) -> crate::TrustError {
    refuse(format!(
        "the copy of the project cannot be made: {}",
        error.kind()
    ))
}

fn failed_at(error: Errno) -> crate::TrustError {
    match error {
        // The listing said something else about this name a moment ago.
        Errno::ELOOP | Errno::ENOTDIR | Errno::EMLINK | Errno::ENOENT => changed(),
        other => failed(&other.into()),
    }
}

fn changed() -> crate::TrustError {
    refuse("the project was changed while it was copied")
}

/// Opens one name in an open folder, never through a link.
fn open_in(folder: &File, name: &OsStr, flags: OFlag) -> Result<File> {
    let always = OFlag::O_RDONLY | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC | OFlag::O_NONBLOCK;
    openat(folder, name, flags | always, Mode::empty())
        .map(File::from)
        .map_err(failed_at)
}

/// One name in a folder of the project.
struct Entry {
    name: OsString,
    kind: SFlag,
}

fn list(folder: &File) -> Result<Vec<Entry>> {
    let own = folder.try_clone().map_err(|error| failed(&error))?;
    let mut listing = Dir::from_fd(own.into()).map_err(failed_at)?;
    let mut found = Vec::new();
    for entry in listing.iter() {
        let entry = entry.map_err(failed_at)?;
        let name = OsStr::from_bytes(entry.file_name().to_bytes()).to_owned();
        if name == "." || name == ".." {
            continue;
        }
        let meta = fstatat(folder, name.as_os_str(), AtFlags::AT_SYMLINK_NOFOLLOW);
        let kind = SFlag::from_bits_truncate(meta.map_err(failed_at)?.st_mode) & SFlag::S_IFMT;
        found.push(Entry { name, kind });
    }
    Ok(found)
}

impl Overlay {
    /// Copies a project without its git data, without `hidden` (absolute paths) and without the files that fit
    /// `unreadable`. Links that lead out of the project and things that are no files are left out too.
    pub fn new(
        project: &Path,
        hidden: &[PathBuf],
        unreadable: &[(String, Vec<String>)],
    ) -> Result<Self> {
        let source = real_folder(project)?;
        if closed_places()
            .iter()
            .any(|place| place.starts_with(&source))
        {
            return Err(refuse(
                "a home or another private place cannot be copied as a project",
            ));
        }
        let hidden: Vec<PathBuf> = hidden
            .iter()
            .map(|path| path.canonicalize().unwrap_or_else(|_| path.clone()))
            .collect();
        let folder = tempfile::Builder::new()
            .prefix("harness-overlay-")
            // Without this others could look at the project where the folder for temporary files is shared.
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir()
            .map_err(|error| failed(&error))?;
        let root = folder
            .path()
            .canonicalize()
            .map_err(|error| failed(&error))?
            .join("project");
        fs::create_dir(&root).map_err(|error| failed(&error))?;
        let mut overlay = Self {
            folder: Some(folder),
            root,
            left_out: Vec::new(),
        };
        let unreadable = Folded::of(unreadable);
        let top = File::open(&source).map_err(|error| failed(&error))?;
        let mut waiting = vec![PathBuf::new()];
        let mut links = Vec::new();
        let mut seen = 0;
        while let Some(place) = waiting.pop() {
            let mut folder = top.try_clone().map_err(|error| failed(&error))?;
            for part in &place {
                folder = open_in(&folder, part, OFlag::O_DIRECTORY)?;
            }
            for Entry { name, kind } in list(&folder)? {
                seen += 1;
                if seen > MAX_ENTRIES {
                    return Err(refuse("the project is too large for a copy"));
                }
                let relative = place.join(&name);
                let text = relative
                    .to_str()
                    .ok_or_else(|| refuse("a name in the project cannot be read"))?;
                let is_left_out = fold(&name.to_string_lossy()) == ".git"
                    || hidden.iter().any(|path| *path == source.join(&relative))
                    || unreadable.fits(text);
                if is_left_out {
                    overlay.left_out.push(relative);
                } else if kind == SFlag::S_IFDIR {
                    fs::create_dir(overlay.root.join(&relative)).map_err(|error| failed(&error))?;
                    waiting.push(relative);
                } else if kind == SFlag::S_IFREG {
                    overlay.copy_file(&folder, &name, &relative)?;
                } else if kind == SFlag::S_IFLNK {
                    let target = readlinkat(&folder, name.as_os_str()).map_err(failed_at)?;
                    links.push((relative, target));
                } else {
                    overlay.left_out.push(relative);
                }
            }
        }
        overlay.make_links(links)?;
        overlay.left_out.sort();
        Ok(overlay)
    }

    /// Copies what is behind the name now, if it is a file. Another program can have put a link there since the listing.
    fn copy_file(&self, folder: &File, name: &OsStr, relative: &Path) -> Result<()> {
        let mut from = open_in(folder, name, OFlag::empty())?;
        let meta = from.metadata().map_err(|error| failed(&error))?;
        if !meta.is_file() {
            return Err(changed());
        }
        let mut copy = || -> io::Result<()> {
            let to = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(self.root.join(relative))?;
            let mut to = BufWriter::with_capacity(256 * 1024, to);
            io::copy(&mut from, &mut to)?;
            let to = to.into_inner().map_err(io::IntoInnerError::into_error)?;
            to.set_permissions(Permissions::from_mode(meta.mode() & 0o777))
        };
        copy().map_err(|error| failed(&error))
    }

    /// Makes all links when everything else is there, and takes away those that lead out of the copy. Without one of them another
    /// can lead elsewhere, so it looks again until all that are left stay inside.
    fn make_links(&mut self, links: Vec<(PathBuf, OsString)>) -> Result<()> {
        for (relative, target) in &links {
            symlink(target, self.root.join(relative)).map_err(|error| failed(&error))?;
        }
        let mut left: Vec<PathBuf> = links.into_iter().map(|(relative, _)| relative).collect();
        loop {
            let (inside, away): (Vec<_>, Vec<_>) = left
                .into_iter()
                .partition(|link| stays_inside(&self.root, link));
            if away.is_empty() {
                return Ok(());
            }
            for link in away {
                fs::remove_file(self.root.join(&link)).map_err(|error| failed(&error))?;
                self.left_out.push(link);
            }
            left = inside;
        }
    }

    /// The top of the copy, for `SandboxSpec::writable`. A run can make new links in it, to any place. So whoever reads the copy
    /// after a run from outside of the sandbox must not follow them: a `PathGuard` of this folder refuses them.
    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// What is not in the copy, relative to the project.
    #[must_use]
    pub fn left_out(&self) -> &[PathBuf] {
        &self.left_out
    }
}

impl Drop for Overlay {
    fn drop(&mut self) {
        // `TempDir` calls itself for each folder, and a command can make too many of them for that.
        if let Some(folder) = self.folder.take() {
            remove_tree(&folder.keep());
        }
    }
}

enum Step {
    Up,
    Down(OsString),
}

/// True when a link of the copy never leaves it, on its whole way. It goes step by step like the system, because behind another link
/// `..` means another place than the words say. A name that is missing counts as a folder: somebody can make it later.
fn stays_inside(root: &Path, link: &Path) -> bool {
    let mut here: Vec<OsString> = Vec::new();
    let mut ahead: Vec<Step> = link
        .iter()
        .rev()
        .map(|name| Step::Down(name.to_owned()))
        .collect();
    let mut links = 0;
    while let Some(step) = ahead.pop() {
        let name = match step {
            Step::Down(name) => name,
            Step::Up if here.pop().is_some() => continue,
            Step::Up => return false,
        };
        here.push(name);
        let target = match fs::read_link(root.join(here.iter().collect::<PathBuf>())) {
            Ok(target) => target,
            Err(error) => match error.kind() {
                // No link, or nothing at all.
                ErrorKind::InvalidInput | ErrorKind::NotFound | ErrorKind::NotADirectory => {
                    continue;
                }
                _ => return false,
            },
        };
        here.pop();
        links += 1;
        if links > MAX_LINKS {
            return false;
        }
        for part in target.components().rev() {
            match part {
                Component::Normal(name) => ahead.push(Step::Down(name.to_owned())),
                Component::ParentDir => ahead.push(Step::Up),
                Component::CurDir => {}
                Component::RootDir | Component::Prefix(_) => return false,
            }
        }
    }
    true
}
