//! Places outside the project that a command may name without a question.

use crate::text::fold;
use std::path::Path;

/// Where programs and their libraries are. The sandbox lets a command read there, and nothing there is private.
const SYSTEM: [&str; 9] = [
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/lib64",
    "/System",
    "/opt/homebrew",
    "/opt/local",
    "/Library/Developer",
];
/// Settings and data of services that the user runs. They lie among the programs and are not like them. And macOS shows all disks
/// once more below `/System`, with every file of the user.
const SERVICES: [&str; 7] = [
    "/System/Volumes",
    "/opt/homebrew/etc",
    "/opt/homebrew/var",
    "/usr/local/etc",
    "/usr/local/var",
    "/opt/local/etc",
    "/opt/local/var",
];
/// Devices that hold nothing.
pub(super) const DEVICES: [&str; 6] = [
    "/dev/null",
    "/dev/zero",
    "/dev/stdin",
    "/dev/stdout",
    "/dev/stderr",
    "/dev/urandom",
];

/// A place of the system, or a text like `/api/v1` that is no place on this disk at all. A project can lie among the programs, and
/// its own files are judged as such.
pub(super) fn is_harmless_place(text: &str, project: &Path) -> bool {
    let Some(rest) = text.strip_prefix('/') else {
        return false;
    };
    let path = Path::new(text);
    let has_steps = path
        .components()
        .any(|part| matches!(part, std::path::Component::ParentDir));
    let own = fold(&project.to_string_lossy());
    if has_steps || Path::new(&fold(text)).starts_with(own) {
        return false;
    }
    if DEVICES.contains(&text)
        || (SYSTEM.iter().any(|place| path.starts_with(place))
            && !SERVICES.iter().any(|place| path.starts_with(place)))
    {
        return true;
    }
    let first = rest.split('/').find(|name| !name.is_empty());
    first.is_some_and(|first| !Path::new("/").join(first).exists())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_are_harmless_and_the_data_of_the_user_is_not() {
        let project = Path::new("/Users/example/code");
        for text in [
            "/usr/bin/env",
            "/System/Library/Fonts",
            "/opt/homebrew/bin",
            "/dev/null",
            "/no-such-place/v1",
        ] {
            assert!(is_harmless_place(text, project), "{text}");
        }
        for text in [
            "usr/bin",
            "/usr/../etc/passwd",
            "/opt/homebrew/etc/x",
            "/opt/local/var/db",
            // The whole disk with the data of the user, under its second name.
            "/System/Volumes/Data/Users/example/.ssh/id_ed25519",
            "/System/Volumes",
        ] {
            assert!(!is_harmless_place(text, project), "{text}");
        }
    }

    /// A project can lie among the programs, as in many containers. Its files are judged as files of a project.
    #[test]
    fn nothing_in_the_project_is_harmless_by_its_place() {
        let project = Path::new("/usr/src/Έργο");
        for text in [
            "/usr/src/Έργο/.env",
            "/usr/src/Έργο",
            "/usr/src/έργο/.env",
            "/USR/src//Έργο/.env",
        ] {
            assert!(!is_harmless_place(text, project), "{text}");
        }
        assert!(is_harmless_place("/usr/src/other/a", project));
        assert!(is_harmless_place("/usr/src/Έργο-2/a", project));
    }
}
