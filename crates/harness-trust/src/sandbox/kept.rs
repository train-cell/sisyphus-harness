//! Files of a project that no command changes: what a rule refuses, and what runs by itself later and needs a person (plan §6.1,
//! Ring 2B). The profile of macOS refuses each of these names, and on Linux those that are there lie under a read-only bind.
//!
//! One way is left, on both systems: a folder that is moved carries its files, and neither system looks into it. So the names in the
//! project are listed before the command and after it. A new one that no person has put there gets another name, under which nothing
//! reads it, and the run ends with an error that says so.

use super::pattern::{is_closed, ways, with_folder};
use super::plan::refuse;
use crate::error::{Code, Result, TrustError};
use crate::rules::Pattern;
use crate::text::{Star, fold, glob_matches};
use std::collections::{BTreeSet, HashSet};
use std::fs::{self, Metadata};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};

/// A larger project than this is not searched, and then nothing runs in it. `names` has the same limit.
const MAX_ENTRIES: usize = 2_000_000;
/// More folders than this that have to stay in their place make a profile slow.
const MAX_PINS: usize = 2_000;
/// So many names stand in the error. The rest is a number.
const SHOWN: usize = 10;
/// Added to the name of a file that came without a person.
const ASIDE: &str = "put-aside";

/// What was there before the command.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Kept {
    /// Where the command may write: folders, and single files.
    areas: Vec<PathBuf>,
    search: Search,
    names: BTreeSet<PathBuf>,
    /// The same files by their number on the disk. With its folder one can get another name and is still the same. Folders that nobody
    /// can list are here too.
    files: HashSet<(u64, u64)>,
}

/// What is looked for.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Search {
    /// The patterns are about names below these folders. An area can be a part of one.
    tops: Vec<PathBuf>,
    /// Each with its last name when that is a plain one. Most names of a project are none of these, and need no other comparison.
    files: Vec<(Option<String>, Pattern)>,
    /// Folders on the way to one. A link with such a name leads to other ones.
    ways: Vec<(Option<String>, Pattern)>,
    /// Folders in which no pattern holds.
    left_out: Vec<String>,
}

fn number_of(meta: &Metadata) -> (u64, u64) {
    (meta.dev(), meta.ino())
}

impl Search {
    fn of(tops: Vec<PathBuf>, patterns: &[Pattern]) -> Self {
        let with_last = |pattern: Pattern| {
            let last = pattern.0.rsplit('/').next().unwrap_or_default();
            let last = (!last.contains(['*', '?', '['])).then(|| fold(last));
            (last, pattern)
        };
        let folders = |unless: &[String]| -> BTreeSet<String> {
            let below = unless.iter().filter_map(|place| place.strip_suffix("/**"));
            below.map(str::to_owned).collect()
        };
        let left_out = patterns
            .iter()
            .map(|(_, unless)| folders(unless))
            .reduce(|all, one| &all & &one);
        Self {
            tops,
            files: patterns.iter().map(with_folder).map(with_last).collect(),
            ways: ways(patterns).into_iter().map(with_last).collect(),
            left_out: left_out.unwrap_or_default().into_iter().collect(),
        }
    }

    fn fits(&self, patterns: &[(Option<String>, Pattern)], path: &Path) -> bool {
        let name = path.file_name().map(|name| fold(&name.to_string_lossy()));
        let near = patterns
            .iter()
            .filter(|(last, _)| last.is_none() || *last == name);
        let near: Vec<Pattern> = near.map(|(_, pattern)| pattern.clone()).collect();
        !near.is_empty()
            && self
                .names_of(path)
                .any(|relative| is_closed(&near, &relative))
    }

    /// The name of a path below each folder that has it.
    fn names_of<'a>(&'a self, path: &'a Path) -> impl Iterator<Item = String> + 'a {
        let below = self
            .tops
            .iter()
            .filter_map(|top| path.strip_prefix(top).ok());
        below
            .filter(|relative| !relative.as_os_str().is_empty())
            .map(|relative| relative.to_string_lossy().into_owned())
    }

    fn is_left_out(&self, folder: &Path) -> bool {
        folder
            .file_name()
            .is_some_and(|name| fold(&name.to_string_lossy()) == ".git")
            || (!self.left_out.is_empty()
                && self.names_of(folder).any(|relative| {
                    let fits = |place: &String| glob_matches(place, &relative, Star::OneName);
                    self.left_out.iter().any(fits)
                }))
    }

    /// Every file and link that fits below an area, also those in a folder that fits as a whole. `shut` says what to do about a folder
    /// that cannot be listed.
    fn below(&self, area: &Path, shut: &mut dyn FnMut(&Path)) -> Result<Vec<PathBuf>> {
        let is_kept = area.ancestors().any(|path| self.fits(&self.files, path));
        if !area.is_dir() || area.is_symlink() {
            let is_there = is_kept && area.symlink_metadata().is_ok();
            return Ok(is_there.then(|| area.to_path_buf()).into_iter().collect());
        }
        let mut found = Vec::new();
        let mut waiting = vec![(area.to_path_buf(), is_kept)];
        let mut seen = 0;
        while let Some((folder, is_whole)) = waiting.pop() {
            let entries = fs::read_dir(&folder).or_else(|_| {
                shut(&folder);
                fs::read_dir(&folder)
            });
            // What nobody can list is told by `shut`.
            for entry in entries.into_iter().flatten().flatten() {
                seen += 1;
                if seen > MAX_ENTRIES {
                    return Err(refuse(
                        "the project is too large to be searched for files that only a person may change",
                    ));
                }
                let (path, kind) = (entry.path(), entry.file_type());
                let fits = is_whole || self.fits(&self.files, &path);
                if kind.as_ref().is_ok_and(fs::FileType::is_dir) {
                    if !self.is_left_out(&path) {
                        waiting.push((path, fits));
                    }
                } else if fits
                    || (kind.is_ok_and(|kind| kind.is_symlink()) && self.fits(&self.ways, &path))
                {
                    found.push(path);
                }
            }
        }
        Ok(found)
    }
}

impl Kept {
    /// Lists what is there now in the places that a command may change. `tops` are the folders that the patterns are about.
    pub(super) fn of(
        tops: Vec<PathBuf>,
        areas: Vec<PathBuf>,
        patterns: &[Pattern],
    ) -> Result<Self> {
        let mut kept = Self {
            areas,
            search: Search::of(tops, patterns),
            ..Self::default()
        };
        if patterns.is_empty() {
            kept.areas.clear();
        }
        let mut files = HashSet::new();
        for area in &kept.areas {
            let mut shut = |folder: &Path| {
                files.extend(folder.symlink_metadata().ok().as_ref().map(number_of));
            };
            kept.names.extend(kept.search.below(area, &mut shut)?);
        }
        let known = kept
            .names
            .iter()
            .filter_map(|path| path.symlink_metadata().ok());
        files.extend(known.map(|meta| number_of(&meta)));
        kept.files = files;
        Ok(kept)
    }

    /// The files that were there before the command, and the folders that fit as a whole. No link: what is bound is what it leads to, and
    /// `behind_links` names that.
    pub(super) fn places(&self) -> BTreeSet<&Path> {
        let is_kept = |path: &&Path| self.search.fits(&self.search.files, path);
        let files = self.names.iter().filter(|path| !path.is_symlink());
        files
            .map(|path| {
                let above = path
                    .ancestors()
                    .take_while(|folder| self.is_in_area(folder));
                above.filter(is_kept).last().unwrap_or(path)
            })
            .collect()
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
        let is_same = |path: &Path| {
            let meta = path.symlink_metadata();
            meta.is_ok_and(|meta| self.files.contains(&number_of(&meta)))
        };
        // A command can shut a folder to hide what it has put there. One that was shut before stays as it is.
        let mut open = |folder: &Path| {
            if let Ok(meta) = folder.symlink_metadata()
                && !is_same(folder)
            {
                // intentionally ignored: a folder that does not open is one that this user cannot use either.
                let _ = fs::set_permissions(
                    folder,
                    fs::Permissions::from_mode(meta.mode() & 0o7777 | 0o700),
                );
            }
        };
        let mut came = Vec::new();
        for area in &self.areas {
            for path in self.search.below(area, &mut open)? {
                if !self.names.contains(&path) && !is_same(&path) {
                    let is_aside = aside(&path).is_some();
                    came.push((path, is_aside));
                }
            }
        }
        if came.is_empty() {
            return Ok(());
        }
        came.sort();
        let name = |path: &Path| {
            let short = self.search.names_of(path).next();
            short.unwrap_or_else(|| path.to_string_lossy().into_owned())
        };
        let mut names: Vec<String> = came
            .iter()
            .take(SHOWN)
            .map(|(path, _)| name(path))
            .collect();
        if came.len() > SHOWN {
            names.push(format!("{} more", came.len() - SHOWN));
        }
        let what = if came.iter().all(|(_, is_aside)| *is_aside) {
            format!("they have the ending .{ASIDE} now")
        } else {
            "not all of them could get another name, so look at them before anything else runs"
                .to_owned()
        };
        Err(TrustError::new(
            Code::PathProtected,
            format!(
                "the command brought files that only a person may put there; {what}: {}",
                names.join(", ")
            ),
        ))
    }
}

/// Gives a file a name that nothing looks for. It takes no name that is there.
fn aside(path: &Path) -> Option<()> {
    let name = path.file_name()?.to_str()?;
    let free = (0..100).find_map(|number| {
        let ending = if number == 0 {
            String::new()
        } else {
            format!("-{number}")
        };
        let place = path.with_file_name(format!("{name}.{ASIDE}{ending}"));
        place.symlink_metadata().is_err().then_some(place)
    })?;
    fs::rename(path, free).ok()
}
