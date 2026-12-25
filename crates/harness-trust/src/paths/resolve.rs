//! What a path really means: links, `..`, other spellings and names that do not exist yet.

use crate::error::{Code, Result, TrustError, io_error};
use crate::text::fold;
use nix::fcntl::OFlag;
use std::collections::VecDeque;
use std::ffi::{OsStr, OsString};
use std::fs::{self, File, OpenOptions};
use std::io::ErrorKind;
use std::os::unix::fs::{DirEntryExt, MetadataExt, OpenOptionsExt};
use std::path::{Component, Path, PathBuf};

/// As many links as the system itself follows in one path.
const MAX_LINKS: usize = 40;

/// The real place of a path: the part that exists, in the spelling of the disk, and the names after it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Resolved {
    pub existing: PathBuf,
    pub missing: Vec<OsString>,
}

impl Resolved {
    pub fn path(&self) -> PathBuf {
        let mut path = self.existing.clone();
        path.extend(&self.missing);
        path
    }
}

/// One step of a path that is still to go.
enum Step {
    Top,
    Up,
    Name(OsString),
}

fn steps(path: &Path) -> impl DoubleEndedIterator<Item = Step> + '_ {
    path.components().filter_map(|part| match part {
        Component::RootDir => Some(Step::Top),
        Component::ParentDir => Some(Step::Up),
        Component::Normal(name) => Some(Step::Name(name.to_owned())),
        Component::CurDir | Component::Prefix(_) => None,
    })
}

pub(super) fn invalid(message: &str) -> TrustError {
    TrustError::new(Code::PathInvalid, message)
}

/// Walks an absolute path like the system does. `a/link/..` is the parent of the target of the link.
pub(super) fn resolve(path: &Path) -> Result<Resolved> {
    let mut place = PathBuf::from("/");
    walk(path, &mut place)
}

/// Like `resolve`. When the walk fails, `place` is the real folder where it stopped, so the caller need not walk again to
/// learn where that was.
pub(super) fn walk(path: &Path, place: &mut PathBuf) -> Result<Resolved> {
    let mut waiting: VecDeque<Step> = steps(path).collect();
    *place = PathBuf::from("/");
    let mut links = 0;
    while let Some(step) = waiting.pop_front() {
        let name = match step {
            Step::Top => {
                *place = PathBuf::from("/");
                continue;
            }
            Step::Up => {
                place.pop();
                continue;
            }
            Step::Name(name) => name,
        };
        let next = place.join(&name);
        let kind = match fs::symlink_metadata(&next) {
            Ok(meta) => meta.file_type(),
            Err(error) if error.kind() == ErrorKind::NotFound => {
                return finish(place, name, waiting);
            }
            Err(error) => return Err(io_error(Code::PathInvalid, "a path cannot be read", &error)),
        };
        if kind.is_symlink() {
            links += 1;
            if links > MAX_LINKS {
                return Err(invalid("the path has too many links"));
            }
            let target = fs::read_link(&next)
                .map_err(|error| io_error(Code::PathInvalid, "a link cannot be read", &error))?;
            for step in steps(&target).rev() {
                waiting.push_front(step);
            }
        } else if kind.is_dir() || waiting.is_empty() {
            if !(kind.is_dir() || kind.is_file()) {
                return Err(TrustError::new(
                    Code::PathKind,
                    "only files and folders can be used",
                ));
            }
            *place = next;
        } else {
            return Err(invalid("the path goes on below a file"));
        }
    }
    Ok(Resolved {
        existing: spelled(place)?,
        missing: Vec::new(),
    })
}

/// The rest of a path below a name that does not exist. The system finds nothing behind such a name, so a `..`
/// there has no meaning.
fn finish(place: &Path, name: OsString, rest: VecDeque<Step>) -> Result<Resolved> {
    let mut missing = vec![name];
    for step in rest {
        match step {
            Step::Name(name) => missing.push(name),
            Step::Top | Step::Up => {
                return Err(invalid(
                    "the path goes back from a folder that does not exist",
                ));
            }
        }
    }
    Ok(Resolved {
        existing: spelled(place)?,
        missing,
    })
}

/// The path of a file or folder as the disk spells it.
///
/// For a file with several names the system answers with any one of them, so then the folder is asked, which has
/// only one name, and the file is looked up in it.
pub(crate) fn spelled(place: &Path) -> Result<PathBuf> {
    let unread = |error| io_error(Code::PathInvalid, "a path cannot be read", &error);
    let meta = fs::symlink_metadata(place).map_err(unread)?;
    let (Some(folder), Some(name)) = (place.parent(), place.file_name()) else {
        return opened_path(place);
    };
    if !meta.is_file() || meta.nlink() <= 1 {
        return opened_path(place);
    }
    let folder = opened_path(folder)?;
    let wanted = fold(readable(name)?);
    for entry in fs::read_dir(&folder).map_err(unread)?.flatten() {
        let is_it = entry.ino() == meta.ino()
            && entry
                .file_name()
                .to_str()
                .is_some_and(|found| fold(found) == wanted);
        if is_it {
            return Ok(entry.path());
        }
    }
    Err(TrustError::new(
        Code::PathChanged,
        "the path changed while it was checked",
    ))
}

fn opened_path(place: &Path) -> Result<PathBuf> {
    let flags = OFlag::O_NOFOLLOW | OFlag::O_NONBLOCK;
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(flags.bits())
        .open(place)
        .map_err(|error| io_error(Code::PathInvalid, "a path cannot be read", &error))?;
    path_of(&file)
}

/// Where an open file is now, as the system knows it.
#[cfg(target_vendor = "apple")]
pub(super) fn path_of(file: &File) -> Result<PathBuf> {
    let mut path = PathBuf::new();
    nix::fcntl::fcntl(file, nix::fcntl::FcntlArg::F_GETPATH(&mut path))
        .map_err(|error| io_error(Code::PathInvalid, "an open file has no path", &error.into()))?;
    Ok(path)
}

/// Where an open file is now, as the system knows it.
#[cfg(not(target_vendor = "apple"))]
pub(super) fn path_of(file: &File) -> Result<PathBuf> {
    use std::os::fd::AsRawFd;
    fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))
        .map_err(|error| io_error(Code::PathInvalid, "an open file has no path", &error))
}

/// A name that a person can read and a rule can compare. Greek and other letters are fine.
pub(super) fn readable(name: &OsStr) -> Result<&str> {
    let text = name
        .to_str()
        .ok_or_else(|| invalid("a name of the path is not valid text"))?;
    if text.chars().any(crate::text::is_deceptive) {
        return Err(invalid("a name of the path has control characters"));
    }
    Ok(text)
}
