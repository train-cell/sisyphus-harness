//! Which folder a command runs in, after the `cd` commands before it.

use super::{Folders, Part};

/// More folders than this are treated as unknown.
const MAX_FOLDERS: usize = 16;
/// The same for names that are together longer than this. Each `cd` makes the names longer for all commands after it, so
/// without an end the work would grow with the square of the number of commands. No system opens a longer path at once.
const MAX_NAMES: usize = 4096;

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
            let real = moved(&part.folders, &target.text);
            Some(union(&real, &by_name(&real)))
        }
        _ => Some(Folders::Unknown),
    }
}

/// The folders after a change to `target`.
pub(super) fn moved(folders: &Folders, target: &str) -> Folders {
    match folders {
        _ if target.starts_with('/') => limited(vec![target.to_owned()]),
        Folders::Unknown => Folders::Unknown,
        Folders::Known(names) => {
            let join = |name: &String| match name.as_str() {
                "." => target.to_owned(),
                name => format!("{name}/{target}"),
            };
            limited(names.iter().map(join).collect())
        }
    }
}

/// The same folders as a shell means them: it takes a `..` and the name before it away, without a look at the disk. After a link
/// that is another folder.
fn by_name(folders: &Folders) -> Folders {
    let Folders::Known(names) = folders else {
        return Folders::Unknown;
    };
    let short = |name: &String| {
        let mut kept: Vec<&str> = Vec::new();
        for step in name.split('/') {
            match step {
                "" | "." => {}
                ".." if kept.last().is_some_and(|last| *last != "..") => {
                    kept.pop();
                }
                _ => kept.push(step),
            }
        }
        let kept = kept.join("/");
        match (name.starts_with('/'), kept.is_empty()) {
            (true, _) => format!("/{kept}"),
            (false, true) => ".".to_owned(),
            (false, false) => kept,
        }
    };
    let changed = names.iter().filter(|name| name.contains(".."));
    limited(changed.map(short).collect())
}

fn limited(names: Vec<String>) -> Folders {
    if names.len() > MAX_FOLDERS || names.iter().map(String::len).sum::<usize>() > MAX_NAMES {
        return Folders::Unknown;
    }
    Folders::Known(names)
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
    limited(all)
}

#[cfg(test)]
mod tests {
    use super::super::read_shell;
    use super::*;

    /// Each command keeps its folders. Sixteen names that grow with every `cd` would fill hundreds of megabytes.
    #[test]
    fn the_folders_of_a_long_command_stay_small() {
        let step = format!("cd {}&&", "β".repeat(11));
        let text = format!("{}{}", "cd a; ".repeat(15), step.repeat(1900));
        assert!(text.len() < crate::rules::command::MAX_TEXT);
        let script = read_shell(&text);
        let kept = |part: &Part| match &part.folders {
            Folders::Known(names) => names.iter().map(String::len).sum::<usize>(),
            Folders::Unknown => 0,
        };
        let bytes: usize = script.parts.iter().map(kept).sum();
        assert!(script.parts.len() > 1900 && bytes < 1 << 20, "{bytes}");
        // An ordinary way is still known, also a long one.
        let long = format!("cd {}/src && cat a", "φάκελος/".repeat(20));
        assert!(
            matches!(&read_shell(&long).parts[1].folders, Folders::Known(names) if names.len() == 1)
        );
    }
}
