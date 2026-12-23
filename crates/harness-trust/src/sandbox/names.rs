//! Files with more than one name. A sandbox knows a file by the name that is used, so a second name in an open place would
//! open a file that is closed under its first one. A run cannot make such a name itself; this finds those that are there.

use super::plan::refuse;
use crate::error::Result;
use std::collections::{BTreeMap, BTreeSet};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

/// A larger project than this is not searched, and then nothing runs in it. Each run searches once: measured with a debug
/// build it adds 0.35 seconds for 200,000 files, to 0.14 seconds for a run in a small project.
const MAX_ENTRIES: usize = 2_000_000;
/// More names than this make a profile slow. Then their folders are closed instead.
const MAX_NAMES: usize = 2_000;

/// What a run may do with a place under its own name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Reach {
    Closed,
    Read,
    Write,
}

/// The names that must be closed because of another name of the same file.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Names {
    /// Another name is closed for reading.
    pub hidden: Vec<PathBuf>,
    /// Another name may not be changed, or lies where nobody looked.
    pub protected: Vec<PathBuf>,
}

/// Walks through the project once. Links are not followed. `reach` answers for one path.
pub(super) fn second_names(roots: &[PathBuf], reach: impl Fn(&Path) -> Reach) -> Result<Names> {
    // A folder below another root would be counted twice.
    let tops: BTreeSet<&PathBuf> = roots
        .iter()
        .filter(|root| {
            !roots
                .iter()
                .any(|other| *root != other && root.starts_with(other))
        })
        .collect();
    let mut files: BTreeMap<(u64, u64), (u64, Vec<PathBuf>)> = BTreeMap::new();
    let mut waiting: Vec<PathBuf> = tops
        .into_iter()
        .filter(|top| top.is_dir())
        .cloned()
        .collect();
    let mut seen = 0;
    while let Some(folder) = waiting.pop() {
        // What this user cannot list, the run cannot list either, because it runs as the same user.
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        for entry in entries.flatten() {
            seen += 1;
            if seen > MAX_ENTRIES {
                return Err(refuse(
                    "the project is too large to be searched for files with two names",
                ));
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                waiting.push(entry.path());
            } else if kind.is_file()
                && let Ok(meta) = entry.metadata()
                && meta.nlink() > 1
            {
                let found = files
                    .entry((meta.dev(), meta.ino()))
                    .or_insert_with(|| (meta.nlink(), Vec::new()));
                found.1.push(entry.path());
            }
        }
    }
    let mut names = Names::default();
    for (count, paths) in files.into_values() {
        let lowest = paths
            .iter()
            .map(|path| reach(path))
            .min()
            .unwrap_or(Reach::Closed);
        if lowest == Reach::Closed {
            names.hidden.extend(paths);
        } else if lowest == Reach::Read || (paths.len() as u64) < count {
            names
                .protected
                .extend(paths.into_iter().filter(|path| reach(path) == Reach::Write));
        }
    }
    if names.hidden.len() > MAX_NAMES {
        return Err(refuse(
            "the project has too many files with a second name in a closed place",
        ));
    }
    names.protected = few(names.protected);
    names.hidden.sort();
    Ok(names)
}

/// Package managers link thousands of files into a project from a store that all projects share. Then the folder that holds
/// them is closed as a whole: the longest beginning of the paths that leaves few enough of them.
fn few(mut paths: Vec<PathBuf>) -> Vec<PathBuf> {
    paths.sort();
    let mut depth = paths
        .iter()
        .map(|path| path.components().count())
        .max()
        .unwrap_or(0);
    while paths.len() > MAX_NAMES && depth > 1 {
        depth -= 1;
        for path in &mut paths {
            *path = path.components().take(depth).collect();
        }
        paths.dedup();
    }
    paths
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;

    #[test]
    fn many_names_become_their_folder() {
        let one = |folder: usize, name: usize| {
            PathBuf::from(format!("/p/node_modules/{folder}/lib/{name}"))
        };
        let all = |folders: usize| {
            (0..folders)
                .flat_map(|folder| (0..5).map(move |name| one(folder, name)))
                .collect::<Vec<_>>()
        };
        assert_eq!(few(all(400)).len(), 2_000);
        assert_eq!(few(all(401)).len(), 401);
        assert!(few(all(401)).contains(&PathBuf::from("/p/node_modules/7/lib")));
        assert_eq!(few(all(3_000)), [PathBuf::from("/p/node_modules")]);
        assert!(few(Vec::new()).is_empty());
    }

    #[test]
    fn a_name_is_as_closed_as_the_most_closed_one() {
        let folder = tempfile::tempdir().unwrap();
        let top = folder.path().join("p");
        for name in ["open", "read", "closed"] {
            std::fs::create_dir_all(top.join(name)).unwrap();
        }
        let link = |from: &str, to: &str| std::fs::hard_link(top.join(from), top.join(to)).unwrap();
        for name in ["read/a", "closed/b", "open/c", "open/d", "open/alone"] {
            std::fs::write(top.join(name), "x").unwrap();
        }
        link("read/a", "open/a");
        link("closed/b", "open/b");
        link("closed/b", "read/b");
        link("open/c", "open/c2");
        std::fs::hard_link(top.join("open/d"), folder.path().join("elsewhere")).unwrap();
        let reach = |path: &Path| match path
            .strip_prefix(&top)
            .unwrap()
            .iter()
            .next()
            .unwrap()
            .to_str()
            .unwrap()
        {
            "open" => Reach::Write,
            "read" => Reach::Read,
            _ => Reach::Closed,
        };
        let names = second_names(&[top.clone(), top.join("open")], reach).unwrap();
        assert_eq!(
            names.protected,
            ["open/a", "open/d"].map(|name| top.join(name))
        );
        assert_eq!(
            names.hidden,
            ["closed/b", "open/b", "read/b"].map(|name| top.join(name))
        );
    }
}
