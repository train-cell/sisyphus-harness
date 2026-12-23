//! Folders by what they are and not by what they are called. A name can go through links, have another spelling or lead somewhere else a
//! moment later, so a folder is judged by its real path and by the numbers that the system gives it.

use harness_ledger::runs::Folder;
use std::fs::{self, Metadata};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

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

fn lies_in(place: &Path, holder: &Path) -> bool {
    let of = |path: &Path| fs::symlink_metadata(path).ok().map(|meta| number(&meta));
    let wanted = of(holder);
    place.starts_with(holder)
        || (wanted.is_some() && place.ancestors().any(|above| of(above) == wanted))
}
