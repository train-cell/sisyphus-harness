//! Walks through a project and finds every name that only a person may put there: what the patterns name, and git data, which names
//! programs that git starts when somebody only looks.

use super::super::pattern::{Folded, folders_of, ways, with_folder};
use crate::rules::Pattern;
use crate::text::{Star, fold, glob_matches};
use nix::unistd::getuid;
use std::collections::{BTreeSet, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::Instant;

/// What is looked for.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Search {
    /// The patterns are about names below these folders. An area can be a part of one.
    pub tops: Vec<PathBuf>,
    /// Where build tools keep what they make. No pattern holds there, and nobody reads it, but a link can lead there.
    results: Option<PathBuf>,
    /// Each with its last name. Most names of a project are none of these, and need no other comparison.
    files: Vec<(Last, Pattern)>,
    /// Folders on the way to one. A link with such a name leads to other ones.
    ways: Vec<(Last, Pattern)>,
    /// Folders in which no pattern holds, like those of package managers.
    left_out: Vec<String>,
}

/// The last name of a pattern, as far as it can rule out a file by the name alone.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Last {
    Name(String),
    /// One `*`, with what stands before it and after it.
    Around(String, String),
    Any,
}

impl Last {
    fn of(pattern: &str) -> Self {
        let last = fold(pattern.rsplit('/').next().unwrap_or_default());
        if last.contains(['?', '[']) {
            return Self::Any;
        }
        match last.split_once('*') {
            None => Self::Name(last),
            Some((before, after)) if !after.contains('*') => {
                Self::Around(before.to_owned(), after.to_owned())
            }
            Some(_) => Self::Any,
        }
    }

    fn may_fit(&self, folded: &str) -> bool {
        match self {
            Self::Name(name) => name == folded,
            Self::Around(before, after) => folded.starts_with(before) && folded.ends_with(after),
            Self::Any => true,
        }
    }
}

/// What a walk has found.
#[derive(Debug)]
pub(super) struct Found {
    /// Files and links that fit, `.git` whatever it is, and the file `HEAD` of every other folder that git takes for a repository.
    pub names: BTreeSet<PathBuf>,
    /// The folders and files with git data.
    pub git: BTreeSet<PathBuf>,
    /// The other links. What they show may be held.
    pub links: Vec<PathBuf>,
    /// Folders that nobody can look into.
    pub shut: Vec<PathBuf>,
    /// False when the walk was stopped by its limit.
    pub is_whole: bool,
}

/// How far a walk goes. One limit is for all walks with it.
pub(super) struct Limit {
    pub entries: usize,
    pub until: Option<Instant>,
}

impl Limit {
    fn is_reached(&mut self) -> bool {
        self.entries = self.entries.saturating_sub(1);
        // The clock is asked now and then only.
        self.entries == 0
            || (self.entries.is_multiple_of(256)
                && self.until.is_some_and(|until| Instant::now() >= until))
    }
}

/// What a walk does at a door.
pub(super) struct Doors<'a> {
    /// Whether this folder can be looked into. It may open one that this user has shut.
    pub open: &'a dyn Fn(&Path) -> bool,
    /// Whether this folder with the name `.git` is looked into. What was there before nobody could change.
    pub is_new_git: &'a dyn Fn(&Path) -> bool,
}

/// A folder that waits. Behind a link its files have two names: where they are, and where they show.
struct Step {
    real: PathBuf,
    shown: PathBuf,
    /// Everything in it is kept, because the folder fits as a whole.
    is_kept: bool,
    /// No pattern holds in it. Git data counts there too: nobody asks git in which folder it is.
    is_free: bool,
}

/// What git looks for in a folder before it takes it for a repository, with any name around it.
#[derive(Default)]
struct GitParts {
    head: Option<PathBuf>,
    has_objects: bool,
    has_refs: bool,
    has_common: bool,
}

impl GitParts {
    fn add(&mut self, folded: &str, is_folder: bool, entry: &fs::DirEntry) {
        match folded {
            // Git reads it as a file or as a link.
            "head" if !is_folder => self.head = Some(entry.path()),
            "objects" => self.has_objects = true,
            "refs" => self.has_refs = true,
            "commondir" => self.has_common = true,
            _ => {}
        }
    }

    /// The file without which it is none.
    fn head(self) -> Option<PathBuf> {
        let is_whole = self.has_common || (self.has_objects && self.has_refs);
        self.head.filter(|_| is_whole)
    }
}

impl Search {
    pub(super) fn of(tops: Vec<PathBuf>, results: Option<PathBuf>, patterns: &[Pattern]) -> Self {
        let with_last = |pattern: Pattern| (Last::of(&pattern.0), pattern);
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
            results,
            files: patterns.iter().map(with_folder).map(with_last).collect(),
            ways: ways(patterns).into_iter().map(with_last).collect(),
            left_out: left_out.unwrap_or_default().into_iter().collect(),
        }
    }

    /// Looks for these files too. Every folder on the way counts, also one with a `*` in its name: a link there shows them.
    pub(super) fn and_brought(mut self, patterns: &[Pattern]) -> Self {
        for pattern in patterns {
            self.files.push((Last::of(&pattern.0), pattern.clone()));
            for folder in folders_of(&pattern.0) {
                self.ways.push((Last::of(&folder), (folder, Vec::new())));
            }
        }
        self
    }

    /// True for a file or a whole folder that a pattern names.
    pub(super) fn is_kept(&self, path: &Path) -> bool {
        let name = path.file_name().unwrap_or_default();
        self.fits(&self.files, path, &folded(name))
    }

    fn fits(&self, patterns: &[(Last, Pattern)], path: &Path, folded: &str) -> bool {
        let near = patterns.iter().filter(|(last, _)| last.may_fit(folded));
        let mut near = near.map(|(_, pattern)| pattern).peekable();
        if near.peek().is_none() {
            return false;
        }
        let near = Folded::of(near);
        self.names_of(path).any(|relative| near.fits(&relative))
    }

    /// The name of a path below each folder that has it.
    pub(super) fn names_of<'a>(&'a self, path: &'a Path) -> impl Iterator<Item = String> + 'a {
        let below = self
            .tops
            .iter()
            .filter_map(|top| path.strip_prefix(top).ok());
        below
            .filter(|relative| !relative.as_os_str().is_empty())
            .map(|relative| relative.to_string_lossy().into_owned())
    }

    fn is_left_out(&self, folder: &Path) -> bool {
        !self.left_out.is_empty()
            && self.names_of(folder).any(|relative| {
                let fits = |place: &String| glob_matches(place, &relative, Star::OneName);
                self.left_out.iter().any(fits)
            })
    }

    /// Everything below an area, also in a folder that fits as a whole. Links are not followed.
    pub(super) fn below(&self, area: &Path, doors: &Doors<'_>, limit: &mut Limit) -> Found {
        let is_kept = area.ancestors().any(|path| self.is_kept(path));
        self.walk(
            area.to_path_buf(),
            area.to_path_buf(),
            is_kept,
            false,
            doors,
            limit,
        )
    }

    /// Whether this lies in the folder for build tools.
    pub(super) fn is_result(&self, path: &Path) -> bool {
        self.results
            .as_ref()
            .is_some_and(|top| path.starts_with(top))
    }

    /// The first file that a link shows under a name that is kept, although no pattern holds where the file is. None when the link leads to
    /// no such place: what lies elsewhere in the project is found there, and no command can change what lies outside of it.
    pub(super) fn behind(
        &self,
        link: &Path,
        doors: &Doors<'_>,
        limit: &mut Limit,
    ) -> Option<Found> {
        let real = link.canonicalize().ok().filter(|real| real.is_dir())?;
        let is_free =
            self.is_result(&real) || real.ancestors().any(|folder| self.is_left_out(folder));
        is_free.then(|| self.walk(real, link.to_path_buf(), false, true, doors, limit))
    }

    /// `behind` says that the walk began behind a link. Then it follows the links that it meets, and one name is enough.
    fn walk(
        &self,
        real: PathBuf,
        shown: PathBuf,
        is_kept: bool,
        behind: bool,
        doors: &Doors<'_>,
        limit: &mut Limit,
    ) -> Found {
        let mut found = Found {
            names: BTreeSet::new(),
            git: BTreeSet::new(),
            links: Vec::new(),
            shut: Vec::new(),
            is_whole: true,
        };
        if !real.is_dir() || real.is_symlink() {
            // An area can be a single file of the scope.
            if is_kept && real.symlink_metadata().is_ok() {
                found.names.insert(real);
            }
            return found;
        }
        let mut seen = HashSet::new();
        let is_free = self.is_left_out(&shown);
        let mut waiting = vec![Step {
            real,
            shown,
            is_kept,
            is_free,
        }];
        while let Some(step) = waiting.pop() {
            if behind && !(found.names.is_empty() && seen.insert(step.real.clone())) {
                continue;
            }
            let is_open = (doors.open)(&step.real);
            let Some(entries) = is_open.then(|| fs::read_dir(&step.real).ok()).flatten() else {
                found.shut.push(step.real);
                continue;
            };
            let mut parts = GitParts::default();
            for entry in entries {
                if limit.is_reached() {
                    found.is_whole = false;
                    return found;
                }
                let Ok(entry) = entry else {
                    // A list that breaks off is as good as none.
                    found.shut.push(step.real.clone());
                    break;
                };
                let name = entry.file_name();
                let folded = folded(&name);
                let kind = entry.file_type();
                let is_folder = kind.as_ref().is_ok_and(fs::FileType::is_dir);
                let is_link = kind.is_ok_and(|kind| kind.is_symlink());
                parts.add(&folded, is_folder, &entry);
                if step.is_free && !is_folder && !(is_link && behind) && folded != ".git" {
                    // Most files of a project lie in its packages.
                    continue;
                }
                let (real, shown) = (entry.path(), step.shown.join(name));
                if folded == ".git" {
                    found.names.insert(real.clone());
                    found.git.insert(real.clone());
                    if is_folder && (doors.is_new_git)(&real) {
                        // The folder gets another name, and git would still take it for a repository.
                        waiting.push(Step {
                            real,
                            shown,
                            is_kept: false,
                            is_free: true,
                        });
                    }
                    continue;
                }
                let is_kept =
                    !step.is_free && (step.is_kept || self.fits(&self.files, &shown, &folded));
                if is_folder {
                    let is_free = step.is_free || self.is_left_out(&shown);
                    waiting.push(Step {
                        real,
                        shown,
                        is_kept,
                        is_free,
                    });
                } else if is_kept
                    || (is_link && !step.is_free && self.fits(&self.ways, &shown, &folded))
                {
                    found.names.insert(real);
                } else if is_link && behind {
                    let Some(to) = real.canonicalize().ok().filter(|to| to.is_dir()) else {
                        continue;
                    };
                    waiting.push(Step {
                        real: to,
                        shown,
                        is_kept,
                        is_free: step.is_free,
                    });
                } else if is_link && !step.is_free {
                    found.links.push(real);
                }
            }
            if let Some(head) = parts.head() {
                found.git.insert(step.real);
                found.names.insert(head);
            }
        }
        found
    }
}

/// A name in the spelling in which names are compared.
fn folded(name: &OsStr) -> String {
    let name = name.to_string_lossy();
    if name.is_ascii() {
        // The same as `fold` for these, and nearly all names are such ones.
        name.to_ascii_lowercase()
    } else {
        fold(&name)
    }
}

/// Whether this user can list a folder and go into it.
pub(super) fn is_usable(folder: &Path) -> bool {
    folder.symlink_metadata().is_ok_and(|meta| {
        meta.uid() != getuid().as_raw() || meta.permissions().mode() & 0o500 == 0o500
    })
}
