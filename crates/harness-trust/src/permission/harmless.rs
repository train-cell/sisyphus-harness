//! Places outside the project that a command may name without a question.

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
/// Settings and data of services that the user runs. They lie among the programs and are not like them.
const SERVICES: [&str; 6] = [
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

/// A place of the system, or a text like `/api/v1` that is no place on this disk at all.
pub(super) fn is_harmless_place(text: &str) -> bool {
    let Some(rest) = text.strip_prefix('/') else {
        return false;
    };
    let path = Path::new(text);
    let has_steps = path
        .components()
        .any(|part| matches!(part, std::path::Component::ParentDir));
    if has_steps {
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
