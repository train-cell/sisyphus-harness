//! The guard of one project.

use super::resolve::{Resolved, invalid, path_of, readable, resolve, spelled, walk};
use super::ring0;
use crate::error::{Code, Result, TrustError, io_error};
use crate::text::fold;
use nix::errno::Errno;
use nix::fcntl::{OFlag, openat};
use nix::sys::stat::{Mode, mkdirat};
use nix::unistd::{UnlinkatFlags, unlinkat};
use std::ffi::{OsStr, OsString};
use std::fs::{self, File, Metadata};
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

/// More entries than this are not searched for the other names of a hard link, and then the file is refused. The worst case,
/// measured on an M-series Mac with a debug build: 0.35 seconds for one file with two names among 200,000. A file with one
/// name needs no search.
const MAX_LINK_SEARCH: usize = 200_000;

/// What the agent wants to do with a path.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Access {
    Read,
    /// Change, make, move or delete.
    Write,
}

/// Whether `open_write` may make the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Create {
    Never,
    IfMissing,
    /// A file that is already there is a conflict.
    Must,
}

/// A path that the guard allowed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckedPath {
    /// The real place, as the disk spells it.
    pub path: PathBuf,
    /// The place in the project with composed letters and `/`, for rules and people. The project itself is `.`.
    pub relative: String,
    pub exists: bool,
}

/// An open file that was judged again after it was opened.
#[derive(Debug)]
pub struct OpenedFile {
    pub file: File,
    /// `exists` says whether the file was there before.
    pub path: CheckedPath,
}

/// Decides about every path of one project.
#[derive(Debug)]
pub struct PathGuard {
    root: PathBuf,
    /// Held open, so that a new folder under the old name is noticed.
    folder: File,
    read_only: Vec<String>,
    hidden: Vec<String>,
    /// The same places as real paths, for the sandbox.
    read_only_places: Vec<PathBuf>,
    hidden_places: Vec<PathBuf>,
}

fn outside() -> TrustError {
    TrustError::new(Code::PathOutside, "the path is outside the project")
}

fn protected(why: &str) -> TrustError {
    TrustError::new(Code::PathProtected, why)
}

fn changed() -> TrustError {
    TrustError::new(Code::PathChanged, "the path changed while it was checked")
}

impl PathGuard {
    /// The guard of the project in `root`, an absolute path. A home folder or a folder above one is no project:
    /// the keys and settings of the user are in it.
    pub fn new(root: &Path) -> Result<Self> {
        if !root.is_absolute() {
            return Err(invalid("the project folder needs an absolute path"));
        }
        let place = resolve(root)?;
        if !place.missing.is_empty() {
            return Err(TrustError::new(
                Code::NotFound,
                "the project folder does not exist",
            ));
        }
        let root = place.existing;
        if holds_a_home(&root) {
            return Err(TrustError::new(
                Code::PathOutside,
                "a home folder, or a folder above one, cannot be a project",
            ));
        }
        let folder = File::open(&root)
            .map_err(|error| io_error(Code::PathInvalid, "the project cannot be opened", &error))?;
        if !folder.metadata().is_ok_and(|meta| meta.is_dir()) {
            return Err(TrustError::new(Code::PathKind, "a project is a folder"));
        }
        Ok(Self {
            root,
            folder,
            read_only: Vec::new(),
            hidden: Vec::new(),
            read_only_places: Vec::new(),
            hidden_places: Vec::new(),
        })
    }

    /// Paths of the project that the agent may read and not change: tests, a baseline, other protected files.
    pub fn read_only(mut self, names: &[&str]) -> Result<Self> {
        for name in names {
            let (place, folded) = self.place_of(name)?;
            self.read_only_places.push(place);
            self.read_only.push(folded);
        }
        Ok(self)
    }

    /// Paths of the project that the agent may not see: private and sealed inputs.
    pub fn hidden(mut self, names: &[&str]) -> Result<Self> {
        for name in names {
            let (place, folded) = self.place_of(name)?;
            self.hidden_places.push(place);
            self.hidden.push(folded);
        }
        Ok(self)
    }

    #[must_use]
    pub(crate) fn read_only_places(&self) -> Vec<PathBuf> {
        self.read_only_places.clone()
    }

    #[must_use]
    pub(crate) fn hidden_places(&self) -> Vec<PathBuf> {
        self.hidden_places.clone()
    }

    fn place_of(&self, name: &str) -> Result<(PathBuf, String)> {
        let place = resolve(&self.root.join(name))?.path();
        let relative = place.strip_prefix(&self.root).map_err(|_| outside())?;
        let folded = fold(&relative_name(relative)?);
        Ok((place, folded))
    }

    /// The real folder of the project.
    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Whether the agent may use a path, absolute or relative to the project. Something that does not exist yet is
    /// judged by the folder that it would be made in.
    pub fn check(&self, path: &Path, access: Access) -> Result<CheckedPath> {
        self.check_root()?;
        let first = path
            .components()
            .next()
            .ok_or_else(|| invalid("the path is empty"))?;
        if first == Component::Normal(OsStr::new("~")) {
            // A shell would mean the home folder. No program that gets the text as it is does.
            return Err(outside());
        }
        for part in path.components() {
            if let Component::Normal(name) = part {
                readable(name)?;
            }
        }
        let mut stop = PathBuf::new();
        let place =
            walk(&self.root.join(path), &mut stop).map_err(|error| self.discreet(stop, error))?;
        self.judge(&place, access)
    }

    /// Opens a file for reading.
    pub fn open_read(&self, path: &Path) -> Result<OpenedFile> {
        let checked = self.check(path, Access::Read)?;
        if !checked.exists {
            return Err(not_found());
        }
        let (folder, name) = self.walk(&checked, false)?;
        let file = open_in(&folder, &name, OFlag::O_RDONLY)?;
        self.judge_open(file, checked, Access::Read)
    }

    /// Opens a file for reading and writing. Nothing is cut off: the caller changes the content after this check.
    /// Missing folders are made when the file may be made.
    pub fn open_write(&self, path: &Path, create: Create) -> Result<OpenedFile> {
        let checked = self.check(path, Access::Write)?;
        match create {
            Create::Never if !checked.exists => return Err(not_found()),
            Create::Must if checked.exists => {
                return Err(TrustError::new(
                    Code::CommandConflict,
                    "the file exists already",
                ));
            }
            _ => {}
        }
        let (folder, name) = self.walk(&checked, true)?;
        if checked.exists {
            let file = open_in(&folder, &name, OFlag::O_RDWR)?;
            return self.judge_open(file, checked, Access::Write);
        }
        // The folder is judged before anything is made in it.
        self.judge_folder(&folder, &checked)?;
        let flags = OFlag::O_RDWR | OFlag::O_CREAT | OFlag::O_EXCL;
        let file = open_in(&folder, &name, flags)?;
        let made = self.judge_open(file, checked, Access::Write);
        if made.is_err() {
            // Only the file that this call has just made. intentionally ignored: the refusal is what counts.
            let _ = unlinkat(&folder, name.as_os_str(), UnlinkatFlags::NoRemoveDir);
        }
        made
    }

    /// The folder must still be the one that the guard was made for.
    fn check_root(&self) -> Result<()> {
        let held = self.folder.metadata();
        let named = fs::symlink_metadata(&self.root);
        match (held, named) {
            (Ok(held), Ok(named)) if is_same(&held, &named) => Ok(()),
            _ => Err(TrustError::new(
                Code::PathChanged,
                "the project folder was moved or replaced",
            )),
        }
    }

    /// An error about a place outside says only that it is outside, so nobody learns what exists there. `stop` is where the
    /// walk along the path ended.
    fn discreet(&self, mut stop: PathBuf, error: TrustError) -> TrustError {
        loop {
            // What cannot be opened has no spelling of its own, but it is where its folder is.
            if let Ok(found) = spelled(&stop) {
                let inside = found.starts_with(&self.root);
                return if inside { error } else { outside() };
            }
            if !stop.pop() {
                return outside();
            }
        }
    }

    fn judge(&self, place: &Resolved, access: Access) -> Result<CheckedPath> {
        let path = place.path();
        let relative = path
            .strip_prefix(&self.root)
            .map_err(|_| outside())?
            .to_path_buf();
        let exists = place.missing.is_empty();
        self.judge_name(&relative, access)?;
        let checked = CheckedPath {
            relative: match relative_name(&relative)? {
                name if name.is_empty() => ".".to_owned(),
                name => name.nfc().collect(),
            },
            path,
            exists,
        };
        if exists {
            let meta = fs::symlink_metadata(&checked.path).map_err(|_| changed())?;
            self.judge_links(&meta, access)?;
            if access == Access::Write && meta.is_dir() {
                self.judge_whole_folder(&checked.path, &relative)?;
            }
        }
        if access == Access::Write && ring0::verdict(&checked.path, false).ring0 {
            return Err(is_ring0());
        }
        Ok(checked)
    }

    /// Rules about the name of a place in the project.
    fn judge_name(&self, relative: &Path, access: Access) -> Result<()> {
        for part in relative.components() {
            if fold(readable(part.as_os_str())?) == ".git" {
                return Err(protected("git keeps its own data; use git commands"));
            }
        }
        let name = fold(&relative_name(relative)?);
        if self.hidden.iter().any(|kept| is_below(&name, kept)) {
            return Err(protected("the path is not available to the agent"));
        }
        if access == Access::Write && self.read_only.iter().any(|kept| is_below(&name, kept)) {
            return Err(protected("the path is read-only for the agent"));
        }
        Ok(())
    }

    /// A folder that holds protected places cannot be moved, replaced or deleted as a whole.
    fn judge_whole_folder(&self, path: &Path, relative: &Path) -> Result<()> {
        let name = fold(&relative_name(relative)?);
        let mut kept = self.hidden.iter().chain(&self.read_only);
        if kept.any(|kept| is_below(kept, &name)) || path.join(".git").symlink_metadata().is_ok() {
            return Err(protected("the folder holds protected files"));
        }
        if ring0::verdict(path, true).ring0 {
            return Err(is_ring0());
        }
        Ok(())
    }

    /// A file with more names than the project shows has a name outside, or in a protected place.
    fn judge_links(&self, meta: &Metadata, access: Access) -> Result<()> {
        if !meta.is_file() || meta.nlink() <= 1 || self.allowed_names(meta, access) == meta.nlink()
        {
            return Ok(());
        }
        Err(TrustError::new(
            Code::PathHardLink,
            "the file has another name outside the project or in a protected place",
        ))
    }

    /// How many names of a file the agent could use directly.
    fn allowed_names(&self, wanted: &Metadata, access: Access) -> u64 {
        let mut folders = vec![self.root.clone()];
        let (mut found, mut seen) = (0, 0);
        while let Some(folder) = folders.pop() {
            let Ok(entries) = fs::read_dir(&folder) else {
                continue;
            };
            for entry in entries.flatten() {
                seen += 1;
                if seen > MAX_LINK_SEARCH {
                    return 0;
                }
                // `DirEntry::metadata` does not follow links. Nearly every file is another one, so its name is judged last.
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                if !meta.is_dir() && !is_same(&meta, wanted) {
                    continue;
                }
                let path = entry.path();
                let is_allowed = path
                    .strip_prefix(&self.root)
                    .is_ok_and(|relative| self.judge_name(relative, access).is_ok());
                if !is_allowed {
                    continue;
                }
                if meta.is_dir() {
                    folders.push(path);
                } else if access == Access::Read || !ring0::verdict(&path, false).ring0 {
                    found += 1;
                }
            }
        }
        found
    }

    /// Goes from the project folder to the folder of a file, one name at a time and never through a link.
    fn walk(&self, checked: &CheckedPath, make: bool) -> Result<(File, OsString)> {
        let relative = checked
            .path
            .strip_prefix(&self.root)
            .map_err(|_| outside())?;
        let name = relative.file_name().ok_or_else(not_a_file)?.to_owned();
        let mut folder = self
            .folder
            .try_clone()
            .map_err(|error| io_error(Code::Internal, "the project cannot be opened", &error))?;
        for part in relative.parent().into_iter().flat_map(Path::components) {
            let part = part.as_os_str();
            let flags = OFlag::O_RDONLY | OFlag::O_DIRECTORY;
            folder = match open_in(&folder, part, flags) {
                Err(error) if make && error.code() == Code::NotFound => {
                    self.judge_folder(&folder, checked)?;
                    match mkdirat(&folder, part, Mode::from_bits_truncate(0o755)) {
                        Ok(()) | Err(Errno::EEXIST) => {}
                        Err(error) => {
                            return Err(io_error(
                                Code::PathInvalid,
                                "a folder cannot be made",
                                &error.into(),
                            ));
                        }
                    }
                    open_in(&folder, part, flags)?
                }
                other => other?,
            };
        }
        Ok((folder, name))
    }

    /// An open folder must still be on the way to the checked place.
    fn judge_folder(&self, folder: &File, checked: &CheckedPath) -> Result<()> {
        let place = path_of(folder)?;
        let relative = place.strip_prefix(&self.root).map_err(|_| changed())?;
        self.judge_name(relative, Access::Write)?;
        let wanted = fold(&relative_name(
            checked
                .path
                .strip_prefix(&self.root)
                .map_err(|_| outside())?,
        )?);
        if is_below(&wanted, &fold(&relative_name(relative)?)) {
            Ok(())
        } else {
            Err(changed())
        }
    }

    /// The second judgement, on what is really open now.
    fn judge_open(&self, file: File, checked: CheckedPath, access: Access) -> Result<OpenedFile> {
        let meta = file
            .metadata()
            .map_err(|error| io_error(Code::Internal, "an open file cannot be read", &error))?;
        if !meta.is_file() {
            return Err(not_a_file());
        }
        if meta.nlink() > 1 {
            // The system may name any of the names, so all of them must be allowed.
            self.judge_links(&meta, access)?;
        } else {
            let place = path_of(&file)?;
            let relative = place.strip_prefix(&self.root).map_err(|_| changed())?;
            let wanted = checked
                .path
                .strip_prefix(&self.root)
                .map_err(|_| outside())?;
            if fold(&relative_name(relative)?) != fold(&relative_name(wanted)?) {
                return Err(changed());
            }
            self.judge_name(relative, access)?;
            if access == Access::Write && ring0::verdict(&place, false).ring0 {
                return Err(is_ring0());
            }
        }
        Ok(OpenedFile {
            file,
            path: checked,
        })
    }
}

fn is_ring0() -> TrustError {
    TrustError::new(Code::Ring0, "only a person changes this path (Ring 0)")
}

fn not_found() -> TrustError {
    TrustError::new(Code::NotFound, "the file does not exist")
}

fn not_a_file() -> TrustError {
    TrustError::new(Code::PathKind, "the path is not a file")
}

fn is_same(one: &Metadata, other: &Metadata) -> bool {
    one.dev() == other.dev() && one.ino() == other.ino()
}

/// `name` is `top` or lies below it. The empty name is the project itself.
fn is_below(name: &str, top: &str) -> bool {
    top.is_empty()
        || name
            .strip_prefix(top)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

fn relative_name(relative: &Path) -> Result<String> {
    let names: Result<Vec<&str>> = relative.iter().map(readable).collect();
    Ok(names?.join("/"))
}

/// True for the home of this user and for a folder above it, by its real path. Neither is ever a project.
#[must_use]
pub fn holds_a_home(root: &Path) -> bool {
    let user = nix::unistd::User::from_uid(nix::unistd::getuid())
        .ok()
        .flatten();
    let named = std::env::var_os("HOME").map(PathBuf::from);
    let homes = [user.map(|user| user.dir), named];
    root == Path::new("/")
        || homes.into_iter().flatten().any(|home| {
            let real = home.canonicalize().unwrap_or(home);
            real.starts_with(root)
        })
}

fn open_in(folder: &File, name: &OsStr, flags: OFlag) -> Result<File> {
    let always = OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC | OFlag::O_NONBLOCK;
    openat(
        folder,
        name,
        flags | always,
        Mode::from_bits_truncate(0o644),
    )
    .map(File::from)
    .map_err(|error| match error {
        Errno::ENOENT => not_found(),
        // A link, or a file in the place of a folder, that was not there a moment ago.
        Errno::ELOOP | Errno::ENOTDIR | Errno::EEXIST => changed(),
        Errno::EISDIR => not_a_file(),
        other => io_error(
            Code::PathInvalid,
            "the file cannot be opened",
            &other.into(),
        ),
    })
}
