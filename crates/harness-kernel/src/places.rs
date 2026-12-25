//! Folders by what they are and not by what they are called. A name can go through links, have another spelling or lead somewhere else a
//! moment later, so a folder is judged by its real path and by the numbers that the system gives it.

use harness_ledger::runs::Folder;
use std::collections::{HashSet, VecDeque};
use std::ffi::OsString;
use std::fs::{self, Metadata};
use std::io::ErrorKind;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};

/// The system follows no more links than this in one path.
const LINKS: usize = 40;

type Number = (u64, u64);

fn number(meta: &Metadata) -> Number {
    (meta.dev(), meta.ino())
}

/// The real path as far as it is there, with the names after it as they are.
#[must_use]
pub fn real_or_new(place: &Path) -> PathBuf {
    place
        .ancestors()
        .find_map(|there| {
            let real = there.canonicalize().ok()?;
            let rest = place.strip_prefix(there).ok()?;
            // `join` would leave a `/` at the end, and this path is also shown and compared as text.
            Some(if rest.as_os_str().is_empty() {
                real
            } else {
                real.join(rest)
            })
        })
        .unwrap_or_else(|| place.to_path_buf())
}

/// The folder at this real path, or nothing when none is there or its name is no text.
#[must_use]
pub fn folder_at(real: &Path) -> Option<Folder> {
    let meta = fs::symlink_metadata(real)
        .ok()
        .filter(|meta| meta.is_dir())?;
    let (device, inode) = number(&meta);
    Some(Folder {
        path: real.to_str()?.to_owned(),
        device: device.to_string(),
        inode: inode.to_string(),
    })
}

/// True when one of two real places is the other one or lies in it. A disk can show one folder under two paths that are both real, like
/// `/System/Volumes/Data` on macOS, so the numbers of the folders above are compared too.
#[must_use]
pub fn overlap(one: &Path, other: &Path) -> bool {
    lies_in(one, other) || lies_in(other, one)
}

/// True when a real place is this folder or lies in it.
#[must_use]
pub fn lies_in(place: &Path, holder: &Path) -> bool {
    let of = |path: &Path| fs::symlink_metadata(path).ok().map(|meta| number(&meta));
    let wanted = of(holder);
    place.starts_with(holder)
        || (wanted.is_some() && place.ancestors().any(|above| of(above) == wanted))
}

/// Places that stay closed, whatever they are called.
#[derive(Debug, Default)]
pub struct Closed {
    paths: Vec<PathBuf>,
    numbers: HashSet<Number>,
}

impl Closed {
    /// Closes a real place.
    pub fn close(&mut self, place: PathBuf) {
        self.numbers
            .extend(fs::symlink_metadata(&place).ok().map(|meta| number(&meta)));
        self.paths.push(place);
    }

    /// Closes a folder wherever it is now.
    pub fn close_folder(&mut self, folder: &Folder) {
        if let (Ok(device), Ok(inode)) = (folder.device.parse(), folder.inode.parse()) {
            self.numbers.insert((device, inode));
        }
    }

    /// True when a closed place lies in this real one, or is it.
    #[must_use]
    pub fn is_below(&self, place: &Path) -> bool {
        self.paths.iter().any(|closed| closed.starts_with(place))
    }

    fn holds(&self, place: &Path, meta: &Metadata) -> bool {
        self.numbers.contains(&number(meta))
            || self.paths.iter().any(|closed| place.starts_with(closed))
    }

    /// Goes along an absolute name as the system does, and gives the real path of the folder at its end, or nothing when none is there.
    /// A name that goes into a closed place is refused, also when it comes out again.
    ///
    /// It goes there once. Whoever can write in a closed place could change the way between two looks, and outside of them nobody does
    /// who is not the owner. So what this walk found is what counts, and no name is followed a second time.
    pub fn folder(&self, named: &Path) -> Result<Option<PathBuf>, &'static str> {
        const LEADS_IN: &str =
            "a folder lies in a place that stays closed, or its name leads through one";
        let mut waiting: VecDeque<Step> = steps(named);
        let mut place = PathBuf::from("/");
        // What the system said about each folder of `place`.
        let mut seen: Vec<Number> = Vec::new();
        let mut links = 0;
        while let Some(step) = waiting.pop_front() {
            let name = match step {
                Step::Top => {
                    place = PathBuf::from("/");
                    seen.clear();
                    continue;
                }
                Step::Up => {
                    place.pop();
                    seen.pop();
                    continue;
                }
                Step::Name(name) => name,
            };
            let next = place.join(name);
            let meta = match fs::symlink_metadata(&next) {
                Ok(meta) => meta,
                Err(error)
                    if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
                {
                    // It can appear there later, and in a closed place somebody else would say what it is.
                    let is_closed = self.paths.iter().any(|closed| next.starts_with(closed));
                    return if is_closed { Err(LEADS_IN) } else { Ok(None) };
                }
                Err(_) => return Err("a folder cannot be looked at"),
            };
            if meta.is_symlink() {
                links += 1;
                if links > LINKS {
                    return Err("the name of a folder has too many links");
                }
                let target = fs::read_link(&next).map_err(|_| "a link cannot be read")?;
                for step in steps(&target).into_iter().rev() {
                    waiting.push_front(step);
                }
                continue;
            }
            if self.holds(&next, &meta) {
                return Err(LEADS_IN);
            }
            if !meta.is_dir() {
                return Ok(None);
            }
            seen.push(number(&meta));
            place = next;
        }
        // No link is left in it. Only the spelling of the disk is asked for now, and it has to be the same folder.
        let real = place
            .canonicalize()
            .map_err(|_| "a folder cannot be looked at")?;
        let now = fs::symlink_metadata(&real).map_err(|_| "a folder cannot be looked at")?;
        if seen.last().is_some_and(|seen| *seen != number(&now)) {
            return Err("a folder changed while it was looked at");
        }
        if self.paths.iter().any(|closed| real.starts_with(closed)) {
            return Err(LEADS_IN);
        }
        Ok(Some(real))
    }
}

/// One step of a path that is still to go.
enum Step {
    Top,
    Up,
    Name(OsString),
}

fn steps(path: &Path) -> VecDeque<Step> {
    let step = |part| match part {
        Component::RootDir => Some(Step::Top),
        Component::ParentDir => Some(Step::Up),
        Component::Normal(name) => Some(Step::Name(OsString::from(name))),
        Component::CurDir | Component::Prefix(_) => None,
    };
    path.components().filter_map(step).collect()
}
