//! What a word with the signs of a pattern can mean, before an automatic review may answer for it (plan §6.2). The shell or the program behind it
//! looks for the files, so quotes around a pattern change nothing.
//!
//! The letters of the pattern are compared with the names that a rule or a ring protects: `AGENT?.md` is for a person, whether the file is there or
//! not. A star says nothing about the letters that it stands for, so where no other sign speaks of the name (`docs/*.md`) the files that are there
//! are asked about. What a program finds by itself in a folder that the word names, nobody looks at here, as with `cp -r docs out`. That holds for
//! hidden files too: a shell needs their dot, and some tools (prettier) take them for a star as well. The sandbox keeps the closed ones closed.

mod name;

use self::name::{Name, SIGNS, can_mean, spelled};
use super::looks::{Answer, for_a_person};
use super::{Judge, Touch};
use crate::paths::{CheckedPath, ring0_names};
use crate::permission::Decision;
use crate::permission::engine::strictest;
use crate::rules::command::{Part, Word};
use crate::rules::{Pattern, RuleSet};
use std::cell::LazyCell;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// So many names in folders are compared for the stars of a whole command. `**/*.{ts,tsx,js,css}` goes through a project four times. A file that is
/// meant is asked about each rule, and that is as much work as many names.
const MOST_LISTED: usize = 262_144;
const WORK_FOR_A_FILE: usize = 16;

/// The names that a rule or a ring protects, as patterns below a folder.
pub(super) type Kept = Vec<(PathBuf, Vec<Vec<Name>>)>;

impl Judge<'_> {
    /// Why a review may not answer for this word: it can mean a file whose plain name is refused or for a person.
    pub(super) fn means(&self, part: &Part, word: &Word) -> Answer {
        if !word.text.contains(SIGNS) {
            return Ok(());
        }
        self.unless(
            word.masked && !word.fixed,
            "quotes in a pattern hide which files it means; quote the whole word or nothing of it",
        )?;
        let names = spelled(&word.text)
            .ok_or_else(|| self.person("it has more names in braces than anybody compares"))?;
        for name in names {
            unless_for_a_person(self.named(part, &name, Touch::Changes))?;
            if !name.contains(SIGNS) {
                continue;
            }
            for place in self.places_of(part, &name)? {
                // An error too when it leads up behind a sign: no folder has this name.
                let found = self.found(&place)?;
                self.unless(
                    self.is_kept(&found.path),
                    "a pattern in it can mean a file that only a person changes, or one with keys; write the names of the files",
                )?;
                for file in self.there(&found)? {
                    // The walk has its own bound, so these do not count for the names that a command may have.
                    self.unless(
                        self.is_over(),
                        "it took too long to look at the files that it means",
                    )?;
                    let decision = self.look_at(part, self.written(&file)?, Touch::Changes);
                    unless_for_a_person(decision)?;
                }
            }
        }
        Ok(())
    }

    /// What is to say about a pattern in a command that only reads. Its letters may not spell a name that nobody may read (`.en?`), whether the
    /// file is there or not, and each file that it means now is judged by its own name. What comes after this look is closed by the sandbox. A
    /// pattern from the top of the disk is outside, also `/U*/…`: a name with the same letters would be no place at all.
    pub(super) fn meant(&self, part: &Part, text: &str) -> Option<Decision> {
        self.all_meant(part, text).unwrap_or_else(Some)
    }

    fn all_meant(&self, part: &Part, text: &str) -> Result<Option<Decision>, Decision> {
        let mut all = Vec::new();
        // The first letter of the word is for the shell to say, so it can be a `-`.
        let is_open = text.starts_with(SIGNS) || text.starts_with('-');
        for place in self.places_of(part, text)? {
            let found = self.found(&place)?;
            let closed = self.effects.closed.get_or_init(|| self.all_closed());
            self.unless(
                is_one_of(closed, &found.path),
                "a pattern in it can mean a file with keys; write the names of the files",
            )?;
            for file in self.there(&found)? {
                self.unless(
                    self.is_over(),
                    "it took too long to look at the files that it means",
                )?;
                // `wc *` with a file `--files0-from=list`: the program reads that as an option, and no rule has looked at it.
                let below = file.strip_prefix(self.engine.guard.root()).unwrap_or(&file);
                let is_option = |name: &OsStr| name.as_encoded_bytes().starts_with(b"-");
                self.unless(
                    is_open && below.iter().any(is_option),
                    "a file that it means has the name of an option; write ./ before the pattern",
                )?;
                all.extend(self.look_at(part, self.written(&file)?, Touch::Reads));
            }
        }
        Ok(strictest(all.into_iter()))
    }

    /// The name of a file as text. One that is no text would be looked at under another name.
    fn written<'a>(&self, file: &'a Path) -> Result<&'a str, Decision> {
        file.to_str()
            .ok_or_else(|| self.person("a file that it means has a name that is no text"))
    }

    fn is_kept(&self, path: &Path) -> bool {
        is_one_of(self.effects.kept.get_or_init(|| self.all_kept()), path)
    }

    /// The names that nobody may read.
    fn all_closed(&self) -> Kept {
        vec![self.kept_by(|set| set.unreadable(true))]
    }

    /// Those, and the names that no command or only a person changes.
    fn all_kept(&self) -> Kept {
        let of_the_rules =
            self.kept_by(|set| [set.unwritable(false), set.unreadable(true)].concat());
        let of_ring_0 = ring0_names(self.engine.guard.root()).into_iter();
        std::iter::once(of_the_rules)
            .chain(of_ring_0.map(|(top, names)| (top, split_all(&names))))
            .collect()
    }

    /// The hidden places of the project, what git keeps for itself, and what the rules say.
    fn kept_by(&self, of: impl Fn(&RuleSet) -> Vec<Pattern>) -> (PathBuf, Vec<Vec<Name>>) {
        let guard = &self.engine.guard;
        let hidden = guard.hidden_places().into_iter().filter_map(|place| {
            let below = place.strip_prefix(guard.root()).ok()?.to_str()?;
            Some(format!("{below}/**"))
        });
        let mut names: Vec<String> = hidden.chain(["**/.git/**".to_owned()]).collect();
        for set in &self.engine.rules {
            names.extend(of(set).into_iter().map(|(name, _)| name));
        }
        names.sort();
        names.dedup();
        (guard.root().to_path_buf(), split_all(&names))
    }

    /// The files that are there now and that this pattern means.
    fn there(&self, pattern: &CheckedPath) -> Result<Vec<PathBuf>, Decision> {
        let mut places = vec![self.engine.guard.root().to_path_buf()];
        let mut is_deep = false;
        for text in pattern.relative.split('/') {
            let name = Name::of(text);
            if name.is_deep {
                is_deep = true;
            } else if is_deep || text.contains(SIGNS) {
                // Many shells find `..` in each folder, and no list of a folder has it.
                self.unless(
                    text.starts_with('.') && name.fits(&Name::plain(".."))[0],
                    "a pattern in it can mean the folder above",
                )?;
                places = self.listed(places, is_deep, text)?;
                is_deep = false;
            } else {
                places.iter_mut().for_each(|place| place.push(text));
            }
        }
        if is_deep {
            let below = self.listed(places.clone(), true, "*")?;
            places.extend(below);
        }
        places.retain(|place| place.symlink_metadata().is_ok());
        Ok(places)
    }

    /// The files in these folders that a name means, and behind `**` also those in every folder below them. A place that is no folder has none, and
    /// behind a link only the next names count, so that no circle of links is walked. A star at the beginning means no hidden file. In `node_modules`
    /// only the next names count too: no tool looks through it, but for most shells `**` is one star.
    fn listed(
        &self,
        folders: Vec<PathBuf>,
        is_deep: bool,
        text: &str,
    ) -> Result<Vec<PathBuf>, Decision> {
        let count = |work: usize| {
            let seen = &self.effects.listed;
            seen.set(seen.get() + work);
            self.unless(
                seen.get() > MOST_LISTED,
                "a pattern in it means more files than anybody looks at",
            )
        };
        let name = Name::of(text);
        // `*(.env)` spells the dot.
        let without_hidden = text.starts_with('*') && !text.starts_with("*(");
        let loose = LazyCell::new(|| name.loose());
        let mut found = Vec::new();
        let mut waiting: Vec<_> = folders.into_iter().map(|place| (place, is_deep)).collect();
        let is_late = || {
            self.unless(
                self.is_over(),
                "it took too long to look at the files that it means",
            )
        };
        while let Some((folder, is_deep)) = waiting.pop() {
            // To open a folder is work too, also when nothing is in it.
            count(1)?;
            for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
                count(1)?;
                is_late()?;
                let other = entry.file_name().to_string_lossy().into_owned();
                let is_hidden = other.starts_with('.');
                let plain = Name::plain(&other);
                let is_meant =
                    name.fits(&plain)[0] || !other.is_ascii() && loose.fits(&plain.loose())[0];
                if is_meant && !(is_hidden && without_hidden) {
                    count(WORK_FOR_A_FILE)?;
                    found.push(entry.path());
                }
                if is_deep && !is_hidden {
                    let kind = entry.file_type().ok();
                    let is_link = kind.is_some_and(|kind| kind.is_symlink());
                    if is_link || kind.is_some_and(|kind| kind.is_dir()) {
                        waiting.push((entry.path(), !is_link && other != "node_modules"));
                    }
                }
            }
        }
        Ok(found)
    }
}

fn split_all(names: &[String]) -> Vec<Vec<Name>> {
    let split = |name: &String| name.split('/').map(Name::of).collect();
    names.iter().map(split).collect()
}

/// Whether the letters of this pattern can spell one of these names.
fn is_one_of(kept: &Kept, path: &Path) -> bool {
    kept.iter().any(|(top, kept)| {
        let below = path.strip_prefix(top).ok().and_then(Path::to_str);
        below.is_some_and(|below| {
            let below: Vec<Name> = below.split('/').map(Name::of).collect();
            kept.iter().any(|kept| can_mean(&below, kept))
        })
    })
}

fn unless_for_a_person(decision: Option<Decision>) -> Answer {
    let decision = decision.filter(|decision| !decision.review_may_answer());
    decision.map_or(Ok(()), |decision| Err(for_a_person(decision)))
}
