//! Folders in a project that git says nothing about, although nobody could bring them back (plan §6.2): another checkout, and a virtual
//! environment, whose programs are started later. They can have any name, and they can lie in a folder that git leaves out, so this looks for
//! them on the disk.

use crate::text::fold;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// A walk through 200,000 files needs about a third of a second.
pub(super) const MOST_ENTRIES: usize = 1_000_000;
pub(super) const LONGEST_WALK: Duration = Duration::from_secs(10);

/// These folders below `root`, without what is in them. Links are not followed. A folder that cannot be listed counts as one, because nobody
/// knows what is in it. An error says why nobody knows them all.
pub(super) fn nested(root: &Path, most: usize, longest: Duration) -> Result<Vec<PathBuf>, String> {
    let began = Instant::now();
    let mut found = Vec::new();
    let mut waiting = vec![root.to_path_buf()];
    let mut seen = 0;
    while let Some(folder) = waiting.pop() {
        let Ok(entries) = folder.read_dir() else {
            found.push(folder);
            continue;
        };
        let mut below = Vec::new();
        let (mut is_checkout, mut is_environment) = (false, false);
        for entry in entries {
            seen += 1;
            if seen > most || began.elapsed() > longest {
                return Err("it is too large to look for other checkouts in it".to_owned());
            }
            let read = entry.and_then(|entry| Ok((entry.file_type()?, entry)));
            let (kind, entry) = read.map_err(|error| error.kind().to_string())?;
            match fold(&entry.file_name().to_string_lossy()).as_str() {
                ".git" => is_checkout = true,
                "pyvenv.cfg" => is_environment = true,
                _ if kind.is_dir() => below.push(entry.path()),
                _ => {}
            }
        }
        if folder == root {
            if is_environment {
                return Err("it is a virtual environment itself".to_owned());
            }
            waiting = below;
        } else if is_checkout || is_environment {
            found.push(folder);
        } else {
            waiting.append(&mut below);
        }
    }
    Ok(found)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;

    fn put(root: &Path, names: &[&str]) {
        for name in names {
            let path = root.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "x").unwrap();
        }
    }

    fn names(root: &Path) -> Result<Vec<String>, String> {
        let found = nested(root, MOST_ENTRIES, LONGEST_WALK)?;
        let below = |path: &PathBuf| path.strip_prefix(root).unwrap().display().to_string();
        let mut names: Vec<String> = found.iter().map(below).collect();
        names.sort();
        Ok(names)
    }

    #[test]
    fn it_finds_what_is_somebody_elses_and_does_not_go_into_it() {
        let place = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let root = place.path();
        put(other.path(), &[".git/HEAD"]);
        put(
            root,
            &[
                ".git/HEAD",
                "src/git/a.ts",
                "src/.gitignore",
                // A second worktree has a file there, and a checkout a folder.
                ".worktrees/αντίγραφο/.git",
                "dist/ext/.GIT/HEAD",
                "dist/ext/more/.git/HEAD",
                "node_modules/a/node_modules/.cache/x/.git/HEAD",
                "περιβάλλον/pyvenv.cfg",
                "περιβάλλον/lib/site/.git/HEAD",
            ],
        );
        std::os::unix::fs::symlink(other.path(), root.join("link")).unwrap();
        let wanted = [
            ".worktrees/αντίγραφο",
            "dist/ext",
            "node_modules/a/node_modules/.cache/x",
            "περιβάλλον",
        ];
        assert_eq!(names(root).unwrap(), wanted);
        put(root, &["pyvenv.cfg"]);
        assert!(names(root).unwrap_err().contains("virtual environment"));
    }

    #[test]
    fn nobody_waits_for_the_end_of_a_large_project() {
        let place = tempfile::tempdir().unwrap();
        let root = place.path();
        put(root, &["a", "b", "c/d"]);
        // Three names in the project and one below them.
        assert!(nested(root, 4, LONGEST_WALK).unwrap().is_empty());
        assert!(nested(root, 3, LONGEST_WALK).is_err());
        assert!(nested(root, MOST_ENTRIES, Duration::ZERO).is_err());
    }
}
