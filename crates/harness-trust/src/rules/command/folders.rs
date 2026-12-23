//! Which folder a command runs in, after the `cd` commands before it.

use super::{Folders, Part};

/// More folders than this are treated as unknown.
const MAX_FOLDERS: usize = 16;

/// Where a command that changes the folder leads, or nothing when it does not change it.
pub(super) fn moves_to(part: &Part) -> Option<Folders> {
    let mut words = part.words.as_slice();
    while words
        .first()
        .is_some_and(|word| matches!(word.text.as_str(), "command" | "builtin"))
    {
        words = &words[1..];
    }
    let first = words.first()?;
    match first.text.as_str() {
        "cd" | "chdir" => {}
        "pushd" | "popd" | "eval" | "source" | "." => return Some(Folders::Unknown),
        _ => return None,
    }
    match &words[1..] {
        [target] if target.fixed && !target.home && !target.text.starts_with('-') => {
            Some(moved(&part.folders, &target.text))
        }
        _ => Some(Folders::Unknown),
    }
}

/// The folders after a change to `target`.
pub(super) fn moved(folders: &Folders, target: &str) -> Folders {
    match folders {
        _ if target.starts_with('/') => Folders::Known(vec![target.to_owned()]),
        Folders::Unknown => Folders::Unknown,
        Folders::Known(names) => {
            let join = |name: &String| match name.as_str() {
                "." => target.to_owned(),
                name => format!("{name}/{target}"),
            };
            Folders::Known(names.iter().map(join).collect())
        }
    }
}

pub(super) fn union(one: &Folders, other: &Folders) -> Folders {
    let (Folders::Known(one), Folders::Known(other)) = (one, other) else {
        return Folders::Unknown;
    };
    let mut all = one.clone();
    for name in other {
        if !all.contains(name) {
            all.push(name.clone());
        }
    }
    if all.len() > MAX_FOLDERS {
        return Folders::Unknown;
    }
    Folders::Known(all)
}
