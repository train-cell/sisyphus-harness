//! Files of a project that no command changes: what a rule refuses, what runs by itself later and needs a person (plan §6.1,
//! Ring 2B), and git data, whose settings name programs that git starts when a person only looks. The profile of macOS refuses each of
//! these names, and on Linux those that are there lie under a read-only bind.
//!
//! One way is left, on both systems: a folder that is moved carries its files, and neither system looks into it. So the names in the
//! project are listed before the command and after it. A new one that no person has put there gets another name, under which nothing
//! reads it, and the run ends with an error that says so. The same holds for a repository without a folder `.git`, which has no name that
//! a profile could refuse, and for a link that shows such a file from a place where it may lie.

mod aside;
mod search;

use super::plan::refuse;
use crate::error::{Code, Result, TrustError};
use crate::rules::Pattern;
use aside::{ENDING, aside, aside_link, set_mode};
use search::{Doors, Found, Limit, Search, is_usable};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, Metadata};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// A larger project than this is not searched, and then nothing runs in it. `names` has the same limit.
const MAX_ENTRIES: usize = 2_000_000;
/// The search after a command has no limit of entries, because the command could go over it on purpose. When it takes longer than
/// this, a person has to look. Two million entries take about ten seconds with a debug build.
const LONGEST: Duration = Duration::from_secs(60);
/// More folders than this that have to stay in their place make a profile slow.
const MAX_PINS: usize = 2_000;
/// So many names stand in the error. The rest is a number.
const SHOWN: usize = 10;

/// The number of a file on the disk.
type Number = (u64, u64);
/// When something about a file was changed last. Nobody can set it.
type Changed = (i64, i64);

/// What was there before the command.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Kept {
    /// Where the command may write: folders, and single files.
    areas: Vec<PathBuf>,
    search: Search,
    names: BTreeSet<PathBuf>,
    /// The same files by their number on the disk. With its folder one can get another name and is still the same.
    files: HashSet<Number>,
    /// Folders and files with git data.
    git: BTreeSet<PathBuf>,
    /// Links that showed a kept file already.
    showing: BTreeMap<PathBuf, Number>,
    /// Folders that nobody could look into, with their mode. The second list has those of which even that much is not known.
    shut: HashMap<Number, (Changed, u32)>,
    unknown: HashSet<PathBuf>,
}

fn number_of(meta: &Metadata) -> Number {
    (meta.dev(), meta.ino())
}

fn number_at(path: &Path) -> Option<Number> {
    path.symlink_metadata().ok().as_ref().map(number_of)
}

fn changed(meta: &Metadata) -> Changed {
    (meta.ctime(), meta.ctime_nsec())
}

impl Kept {
    /// Lists what is there now in the places that a command may change. `tops` are the folders that the patterns are about, and `results`
    /// is the one for build tools. `brought` are more patterns: files of Ring 0 that come with a folder.
    pub(super) fn of(
        tops: Vec<PathBuf>,
        areas: Vec<PathBuf>,
        results: Option<PathBuf>,
        patterns: &[Pattern],
        brought: &[Pattern],
    ) -> Result<Self> {
        let search = Search::of(tops, results, patterns).and_brought(brought);
        Self::within(areas, search, MAX_ENTRIES)
    }

    fn within(areas: Vec<PathBuf>, search: Search, entries: usize) -> Result<Self> {
        let mut kept = Self {
            areas,
            search,
            ..Self::default()
        };
        // Nothing of the person is opened, and git data that is there stays as it is.
        let doors = Doors {
            open: &is_usable,
            is_new_git: &|_| false,
        };
        let mut limit = Limit {
            entries,
            until: None,
        };
        let mut is_whole = true;
        for area in &kept.areas {
            let mut found = kept.search.below(area, &doors, &mut limit);
            is_whole &= found.is_whole;
            for link in found.links {
                let Some(mut shown) = kept.search.behind(&link, &doors, &mut limit) else {
                    continue;
                };
                is_whole &= shown.is_whole;
                found.shut.append(&mut shown.shut);
                if !shown.names.is_empty()
                    && let Some(number) = number_at(&link)
                {
                    kept.showing.insert(link, number);
                }
            }
            for folder in found.shut {
                match folder.symlink_metadata() {
                    Ok(meta) => {
                        let as_it_was = (changed(&meta), meta.mode());
                        kept.shut.insert(number_of(&meta), as_it_was);
                    }
                    Err(_) => drop(kept.unknown.insert(folder)),
                }
            }
            kept.names.extend(found.names);
            kept.git.extend(found.git);
        }
        if !is_whole || limit.entries == 0 {
            return Err(refuse(
                "the project is too large to be searched for files that only a person may change",
            ));
        }
        let known = kept.names.iter().chain(&kept.git);
        kept.files = known.filter_map(|path| number_at(path)).collect();
        Ok(kept)
    }

    /// The files that were there before the command, and the folders that fit as a whole. No link: what is bound is what it leads to, and
    /// `behind_links` names that. Git data is not here either (`git`).
    pub(super) fn places(&self) -> BTreeSet<&Path> {
        let is_kept = |path: &&Path| self.search.is_kept(path);
        let is_git = |path: &Path| path.ancestors().any(|folder| self.git.contains(folder));
        let files = self.names.iter();
        files
            .filter(|path| !path.is_symlink() && !is_git(path))
            .map(|path| {
                let above = path
                    .ancestors()
                    .take_while(|folder| self.is_in_area(folder));
                above.filter(is_kept).last().unwrap_or(path)
            })
            .collect()
    }

    /// The git data below the places that a command may change. No pattern names a repository without a folder `.git`, so each one is a
    /// protected part. The `.git` of an area itself has a line of its own on both systems.
    pub(super) fn git(&self) -> Vec<PathBuf> {
        let is_own = |path: &PathBuf| self.areas.iter().any(|area| *path == area.join(".git"));
        let others = self.git.iter().filter(|path| !is_own(path));
        others.filter(|path| !path.is_symlink()).cloned().collect()
    }

    fn is_in_area(&self, path: &Path) -> bool {
        self.areas
            .iter()
            .any(|area| path.starts_with(area) && path != area)
    }

    /// The folders above these files. A folder that moved would give its files another path, and then no line would fit them, or one that
    /// lets package managers write.
    pub(super) fn pins(&self) -> Result<Vec<PathBuf>> {
        let mut found = BTreeSet::new();
        for path in &self.names {
            let above = path.ancestors().skip(1);
            found.extend(above.take_while(|folder| self.is_in_area(folder)));
        }
        if found.len() > MAX_PINS {
            return Err(refuse(
                "the project has too many folders with files that only a person may change",
            ));
        }
        Ok(found.into_iter().map(Path::to_path_buf).collect())
    }

    /// Where the links among these files lead. Whoever writes there changes what is read under the kept name.
    pub(super) fn behind_links(&self) -> Vec<PathBuf> {
        let behind = |path: &PathBuf| {
            let to = path.parent()?.join(fs::read_link(path).ok()?);
            to.canonicalize()
                .ok()
                .or_else(|| Some(to.parent()?.canonicalize().ok()?.join(to.file_name()?)))
        };
        let links = self.names.iter().filter(|path| path.is_symlink());
        links
            .filter_map(behind)
            .filter(|to| {
                let tops = &self.search.tops;
                tops.iter().any(|top| to.starts_with(top) && to != top)
            })
            .collect()
    }

    /// Looks for new names after the command. Whatever has one is put aside.
    pub(super) fn put_aside(&self) -> Result<()> {
        self.put_aside_until(Instant::now() + LONGEST)
    }

    fn put_aside_until(&self, until: Instant) -> Result<()> {
        // A command can shut a folder to hide what it has put there. One that was shut before stays as it is, and so does all that is in it.
        let open = |folder: &Path| {
            is_usable(folder)
                || folder.symlink_metadata().is_ok_and(|meta| {
                    self.may_be_changed(folder)
                        && self.was_shut(folder).is_none()
                        && set_mode(folder, number_of(&meta), meta.mode() | 0o700)
                })
        };
        let is_known = |number: Number| self.files.contains(&number);
        let is_same = |path: &Path| number_at(path).is_some_and(is_known);
        let doors = Doors {
            open: &open,
            is_new_git: &|folder| !is_same(folder),
        };
        let mut limit = Limit {
            entries: usize::MAX,
            until: Some(until),
        };
        let mut left = Left::default();
        for area in &self.areas {
            let found = self.search.below(area, &doors, &mut limit);
            left.is_unfinished |= !found.is_whole;
            let is_new = |path: &&PathBuf| !self.names.contains(*path) && !is_same(path);
            for path in found.names.iter().filter(is_new) {
                // It can be a file of the person that nobody could see. When its folder is shut again, nothing reads it.
                if let Some((folder, number, mode)) = self.was_shut(path) {
                    set_mode(folder, number, mode);
                    left.shut.insert(folder.to_path_buf());
                } else {
                    left.came.insert(path.clone());
                }
            }
            for link in &found.links {
                let was_there = self.showing.get(link).copied();
                if was_there.is_some() && was_there == number_at(link) {
                    continue;
                }
                let Some(shown) = self.search.behind(link, &doors, &mut limit) else {
                    continue;
                };
                left.is_unfinished |= !shown.is_whole;
                if !shown.names.is_empty() {
                    left.links.insert(link.clone());
                }
                left.shut.extend(self.newly_shut(shown));
            }
            left.shut.extend(self.newly_shut(found));
        }
        // What is deepest goes first: a folder with another name would give its files another path.
        for path in left.came.iter().rev() {
            left.stays |= !aside(path, is_known);
        }
        for link in &left.links {
            left.stays |= !aside_link(link);
        }
        left.came.append(&mut left.links);
        left.into_result(&self.search)
    }

    /// Where the command could write. Behind a link that it made are other places too.
    fn may_be_changed(&self, folder: &Path) -> bool {
        self.areas.iter().any(|area| folder.starts_with(area)) || self.search.is_result(folder)
    }

    /// The folder on the way to this path that nobody could look into before the command, with the mode that it had.
    fn was_shut<'a>(&self, path: &'a Path) -> Option<(&'a Path, Number, u32)> {
        if self.shut.is_empty() {
            return None;
        }
        path.ancestors().find_map(|folder| {
            let number = number_at(folder)?;
            let (_, mode) = self.shut.get(&number)?;
            Some((folder, number, *mode))
        })
    }

    /// The folders that nobody can look into, without those that were so before and that nobody has touched since.
    fn newly_shut(&self, found: Found) -> impl Iterator<Item = PathBuf> {
        let is_new = |folder: &PathBuf| match folder.symlink_metadata() {
            Ok(meta) => {
                let was = self.shut.get(&number_of(&meta));
                was.is_none_or(|(was, _)| *was != changed(&meta))
            }
            Err(_) => !self.unknown.contains(folder),
        };
        found.shut.into_iter().filter(is_new)
    }
}

/// What a command has left behind.
#[derive(Debug, Default)]
struct Left {
    came: BTreeSet<PathBuf>,
    /// Links that show such a file under a name that is kept.
    links: BTreeSet<PathBuf>,
    /// One of them could not get another name.
    stays: bool,
    shut: BTreeSet<PathBuf>,
    is_unfinished: bool,
}

impl Left {
    fn into_result(self, search: &Search) -> Result<()> {
        let list = |paths: &BTreeSet<PathBuf>| {
            let name = |path: &PathBuf| {
                let short = search.names_of(path).next();
                short.unwrap_or_else(|| path.to_string_lossy().into_owned())
            };
            let mut names: Vec<String> = paths.iter().take(SHOWN).map(name).collect();
            if paths.len() > SHOWN {
                names.push(format!("{} more", paths.len() - SHOWN));
            }
            names.join(", ")
        };
        let mut words = Vec::new();
        if !self.came.is_empty() {
            let what = if self.stays {
                "not all of them could get another name, so look at them before anything else runs"
                    .to_owned()
            } else {
                format!("they have the ending {ENDING} now")
            };
            words.push(format!(
                "the command brought files that only a person may put there; {what}: {}",
                list(&self.came)
            ));
        }
        if !self.shut.is_empty() {
            words.push(format!(
                "nobody can look into folders that the command has changed, so look at them before anything else runs: {}",
                list(&self.shut)
            ));
        }
        if self.is_unfinished {
            words.push(
                "the project could not be searched to its end in time, so look at what the command has made before anything else runs"
                    .to_owned(),
            );
        }
        if words.is_empty() {
            return Ok(());
        }
        Err(TrustError::new(Code::PathProtected, words.join("; ")))
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests;
