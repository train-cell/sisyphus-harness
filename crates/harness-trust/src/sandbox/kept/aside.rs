//! Gives a file that came without a person a name that nothing looks for.
//!
//! Another command can run in the same project at this moment, and it can exchange a folder for a link. So nothing is changed by its path:
//! the folder around it is opened step by step, no step is a link, and the change is made in the folder that is open.

use super::Number;
use nix::errno::Errno;
use nix::fcntl::{AtFlags, OFlag, openat, readlinkat, renameat};
use nix::sys::stat::{FchmodatFlags, Mode, fchmodat, fstatat, mode_t};
use nix::unistd::{UnlinkatFlags, unlinkat};
use std::ffi::OsStr;
use std::fs::{File, Permissions};
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Component, Path};

/// The end of the new name.
pub(super) const ENDING: &str = ".put-aside";
/// So much of the old name stays when a name is full. A disk takes 255 bytes.
const SHORT: usize = 100;
/// The first name can be taken. The others are drawn, so a command cannot have taken them.
const TRIES: usize = 4;
/// Enough to go through a folder that this user may not list, like one with the homes of others.
#[cfg(target_os = "linux")]
const THROUGH: OFlag = OFlag::O_PATH;
#[cfg(not(target_os = "linux"))]
const THROUGH: OFlag = OFlag::from_bits_retain(nix::libc::O_SEARCH);

/// A name in a folder that is open.
struct Place<'a> {
    folder: File,
    name: &'a OsStr,
}

impl<'a> Place<'a> {
    /// None when a part of the way is a link.
    fn of(path: &'a Path) -> Option<Self> {
        let name = path.file_name()?;
        let step = OFlag::O_DIRECTORY | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC;
        let mut folder = File::open("/").ok()?;
        let mut parts = path.parent()?.components().skip(1).peekable();
        while let Some(part) = parts.next() {
            let Component::Normal(name) = part else {
                return None;
            };
            // Through the last one something is changed, so it has to be opened as a whole.
            let how = if parts.peek().is_some() {
                THROUGH
            } else {
                OFlag::O_RDONLY
            };
            folder = openat(&folder, name, step | how, Mode::empty())
                .ok()?
                .into();
        }
        Some(Self { folder, name })
    }

    #[allow(
        clippy::unnecessary_cast,
        reason = "the number of a disk has 32 bits on macOS and 64 on Linux"
    )]
    fn number(&self) -> Option<Number> {
        let stat = fstatat(&self.folder, self.name, AtFlags::AT_SYMLINK_NOFOLLOW).ok()?;
        Some((stat.st_dev as u64, stat.st_ino))
    }

    /// Tries free names in the folder until `give` has used one.
    fn with_free_name(&self, give: impl Fn(&str) -> bool) -> bool {
        let Ok(meta) = self.folder.metadata() else {
            return false;
        };
        // A command can take away its own right to change the folder.
        let mode = meta.permissions();
        let is_shut = mode.mode() & 0o300 != 0o300;
        if is_shut {
            // intentionally ignored: when it cannot be opened, no name fits below, and that is told.
            let _ = self
                .folder
                .set_permissions(Permissions::from_mode(mode.mode() & 0o7777 | 0o700));
        }
        let name = self.name.to_string_lossy();
        let mut end = name.len().min(SHORT);
        while !name.is_char_boundary(end) {
            end -= 1;
        }
        let is_free = |name: &str| {
            let found = fstatat(&self.folder, name, AtFlags::AT_SYMLINK_NOFOLLOW);
            found.err() == Some(Errno::ENOENT)
        };
        let is_done = (0..=TRIES).any(|number| {
            let new = if number == 0 {
                format!("{name}{ENDING}")
            } else {
                let drawn: u64 = rand::random();
                format!("{}.{drawn:016x}{ENDING}", &name[..end])
            };
            is_free(&new) && give(&new)
        });
        if is_shut {
            // intentionally ignored: the folder is open now, and more is not lost.
            let _ = self.folder.set_permissions(mode);
        }
        is_done
    }
}

/// It takes no name that is there. False when the file still has its own, and that is so for each one that `is_known` from before.
pub(super) fn aside(path: &Path, is_known: impl Fn(Number) -> bool) -> bool {
    let Some(place) = Place::of(path) else {
        return false;
    };
    let is_new = || place.number().is_some_and(|number| !is_known(number));
    place.with_free_name(|new| {
        is_new() && renameat(&place.folder, place.name, &place.folder, new).is_ok()
    })
}

/// A link would show the same files under its new name. So a small file with the new name says where it led.
pub(super) fn aside_link(link: &Path) -> bool {
    let Some(place) = Place::of(link) else {
        return false;
    };
    let Ok(to) = readlinkat(&place.folder, place.name) else {
        return false;
    };
    let text = format!("This was a link to {}\n", to.display());
    let flags = OFlag::O_WRONLY | OFlag::O_CREAT | OFlag::O_EXCL | OFlag::O_CLOEXEC;
    place.with_free_name(|new| {
        let file = openat(&place.folder, new, flags, Mode::from_bits_truncate(0o644));
        file.is_ok_and(|file| File::from(file).write_all(text.as_bytes()).is_ok())
            && unlinkat(&place.folder, place.name, UnlinkatFlags::NoRemoveDir).is_ok()
    })
}

/// Changes who may go into a folder, if it is still the one with this number.
pub(super) fn set_mode(folder: &Path, number: Number, mode: u32) -> bool {
    let mode = Mode::from_bits_truncate((mode & 0o7777) as mode_t);
    Place::of(folder).is_some_and(|place| {
        place.number() == Some(number)
            && fchmodat(
                &place.folder,
                place.name,
                mode,
                FchmodatFlags::NoFollowSymlink,
            )
            .is_ok()
    })
}
