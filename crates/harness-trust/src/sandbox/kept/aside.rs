//! Gives a file that came without a person a name that nothing looks for.

use std::fs;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

/// The end of the new name.
pub(super) const ENDING: &str = ".put-aside";
/// So much of the old name stays when a name is full. A disk takes 255 bytes.
const SHORT: usize = 100;
/// The first name can be taken. The others are drawn, so a command cannot have taken them.
const TRIES: usize = 4;

/// It takes no name that is there. False when the file still has its own.
pub(super) fn aside(path: &Path) -> bool {
    with_free_name(path, |place| fs::rename(path, place).is_ok())
}

/// A link would show the same files under its new name. So a small file with the new name says where it led.
pub(super) fn aside_link(link: &Path) -> bool {
    let Ok(to) = fs::read_link(link) else {
        return false;
    };
    let text = format!("This was a link to {}\n", to.display());
    with_free_name(link, |place| {
        let file = fs::File::create_new(place);
        file.is_ok_and(|mut file| file.write_all(text.as_bytes()).is_ok())
            && fs::remove_file(link).is_ok()
    })
}

/// Tries free names beside a file until `give` has used one.
fn with_free_name(path: &Path, give: impl Fn(&Path) -> bool) -> bool {
    let (Some(folder), Some(name)) = (path.parent(), path.file_name()) else {
        return false;
    };
    let Ok(meta) = folder.symlink_metadata() else {
        return false;
    };
    // A command can take away its own right to change the folder.
    let mode = meta.permissions();
    let is_shut = mode.mode() & 0o300 != 0o300;
    if is_shut {
        // intentionally ignored: when it cannot be opened, no name fits below, and that is told.
        let _ = fs::set_permissions(
            folder,
            fs::Permissions::from_mode(mode.mode() & 0o7777 | 0o700),
        );
    }
    let name = name.to_string_lossy();
    let mut end = name.len().min(SHORT);
    while !name.is_char_boundary(end) {
        end -= 1;
    }
    let is_done = (0..=TRIES).any(|number| {
        let place = folder.join(if number == 0 {
            format!("{name}{ENDING}")
        } else {
            let drawn: u64 = rand::random();
            format!("{}.{drawn:016x}{ENDING}", &name[..end])
        });
        place.symlink_metadata().is_err() && give(&place)
    });
    if is_shut {
        // intentionally ignored: the folder is open now, and more is not lost.
        let _ = fs::set_permissions(folder, mode);
    }
    is_done
}
