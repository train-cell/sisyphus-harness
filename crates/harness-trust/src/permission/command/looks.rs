//! What of a command only the project itself can say, before an automatic review may answer for it (plan §6.2): whether something is lost where
//! it writes, and whether a file has the name that it uses for something else. `programs.rs` reads what it starts.

use super::patterns::Kept;
use super::{Judge, Use};
use crate::paths::{Access, CheckedPath};
use crate::permission::engine::refused;
use crate::permission::harmless::DEVICES;
use crate::permission::saved::Touched;
use crate::permission::{Answerer, Decision, Started};
use crate::rules::command::{Folders, Part, Script, Word};
use crate::rules::{LOST, Look, Verdict, is_frozen, is_made_again, reviewed};
use crate::text::fold;
use std::cell::{Cell, OnceCell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

/// So many files of folders that one command moves or copies are looked at.
const MOST_CARRIED: usize = 512;

const PACKAGES: &str = "what is in it is started later under another name, and only whoever installs a package puts it there";

/// What one command starts and makes, together with all scripts that it starts.
#[derive(Default)]
pub(super) struct Effects {
    /// The files that run, by their name in the project.
    pub(super) read: RefCell<BTreeMap<String, (String, Started)>>,
    /// The places that it makes, as a disk compares names, and the folders that it makes for them.
    made: RefCell<BTreeSet<String>>,
    folders: RefCell<BTreeSet<PathBuf>>,
    /// What it does to files that are there, for `Decision::with_saved`.
    pub(super) touched: RefCell<Touched>,
    /// It gives files of the project another content.
    changes: Cell<bool>,
    /// How many commands do more than read. Each of them can be a build.
    works: Cell<usize>,
    /// How many scripts it starts, and how many files are in the folders that it takes with it.
    pub(super) scripts: Cell<usize>,
    carried: Cell<usize>,
    /// How many files were looked at for its patterns, and what no pattern may mean, read once.
    pub(super) listed: Cell<usize>,
    pub(super) kept: OnceCell<Kept>,
    /// Those of them that nobody may read.
    pub(super) closed: OnceCell<Kept>,
}

impl Effects {
    pub(super) fn started(self) -> Vec<Started> {
        let read = self.read.into_inner();
        read.into_values().map(|(_, started)| started).collect()
    }
}

pub(super) type Answer = Result<(), Decision>;

impl Judge<'_> {
    /// Why only a person may answer for this script, or nothing when a review may.
    pub(super) fn for_a_person(&self, script: &Script) -> Option<Decision> {
        let answer = script.parts.iter().try_for_each(|part| self.review(part));
        answer.err().or_else(|| {
            let effects = &self.effects;
            let read = effects.read.borrow();
            // A build makes such a file again, and then nobody has read what runs.
            let is_built = effects.works.get() > 1 && read.keys().any(|name| is_made_again(name));
            let is_stale = is_built || effects.changes.get() && !read.is_empty();
            is_stale.then(|| {
                self.person("it changes files and starts one, so nobody knows what will run")
            })
        })
    }

    fn review(&self, part: &Part) -> Answer {
        let hit = self.hit(part).filter(|_| !part.wrapper);
        let (is_allowed, reads_only) = hit.map_or((false, false), |hit| {
            let is_allowed = hit.verdict == Verdict::Allow;
            (is_allowed, is_allowed && hit.reads_only)
        });
        // A rule that allows a part has looked at all of its words.
        let looks = if is_allowed {
            Vec::new()
        } else {
            reviewed(part).map_err(|why| self.person(&why))?
        };
        // What a script of the package does counts by its own parts.
        let is_script = looks.iter().any(|look| matches!(look, Look::Script(..)));
        if !(part.wrapper || reads_only || is_script) {
            self.effects.works.set(self.effects.works.get() + 1);
        }
        looks.iter().try_for_each(|look| self.look(part, look))?;
        let written = part.files.iter().filter(|(access, word)| {
            *access == Access::Write && !DEVICES.contains(&word.text.as_str())
        });
        for (_, word) in written {
            if part.adds {
                self.effects.changes.set(true);
                self.rewrites(part, word)?;
            } else {
                self.makes(part, word, &[], false)?;
            }
        }
        Ok(())
    }

    fn look(&self, part: &Part, look: &Look) -> Answer {
        match look {
            Look::Runs(file, language) => self.runs(part, file, *language),
            Look::Script(name, more) => self.script_of_package(part, name, more),
            Look::Makes {
                target,
                sources,
                moves,
            } => self.makes(part, target, sources, *moves),
            Look::NoFile(name) => self.places_of(part, name)?.iter().try_for_each(|place| {
                let is_there = self.found(place)?.exists;
                self.unless(
                    is_there,
                    "a file of the project has this name, so it means that file",
                )
            }),
            Look::Deletes(name) => self.places_of(part, name)?.iter().try_for_each(|place| {
                let found = self.found(place)?;
                self.unless(!is_made_again(&found.relative), LOST)?;
                self.clears(found);
                Ok(())
            }),
            Look::Names(words) => words.iter().try_for_each(|word| {
                let decision = self.once(Use::Pattern, part, &word.text, || {
                    self.means(part, word).err()
                });
                decision.map_or(Ok(()), Err)
            }),
            Look::Rewrites(words) => words.iter().try_for_each(|word| self.rewrites(part, word)),
            Look::Folder(word) => self
                .places_of(part, &word.text)?
                .iter()
                .try_for_each(|place| {
                    self.may_hold(place)?;
                    let found = self.found(place)?;
                    if !found.exists {
                        self.effects.folders.borrow_mut().insert(found.path);
                    }
                    Ok(())
                }),
            Look::NoShadow => self.shadows(&self.one_place(part, ".")?),
            Look::Changes => {
                self.effects.changes.set(true);
                Ok(())
            }
        }
    }

    pub(super) fn unless(&self, is_wrong: bool, why: &str) -> Answer {
        if is_wrong {
            Err(self.person(why))
        } else {
            Ok(())
        }
    }

    /// It changes what is here, or all that a pattern can mean. Whether something is lost says git (`Decision::with_saved`).
    fn rewrites(&self, part: &Part, word: &Word) -> Answer {
        let text = word.text.as_str();
        let is_fixed = word.fixed && !text.contains("...");
        let fixed = text.split(['*', '?', '[', '{']).next().unwrap_or_default();
        let is_pattern = fixed != text;
        let fixed = fixed.split("...").next().unwrap_or_default();
        let folder = fixed.rfind('/').map_or(".", |at| &fixed[..=at]);
        for place in self.places_of(part, if is_fixed { text } else { folder })? {
            let path = self.found(&place)?.path;
            self.effects.touched.borrow_mut().rewrites.push(path);
        }
        // A tool can read a pattern itself, so quotes around it change nothing.
        if is_pattern {
            for place in self.places_of(part, folder)? {
                let path = self.found(&place)?.path;
                self.effects.touched.borrow_mut().patterns.push(path);
            }
        }
        Ok(())
    }

    /// What is here goes away, because a build makes it again. Whether that is so says git.
    fn clears(&self, found: CheckedPath) {
        self.effects.touched.borrow_mut().clears.push(found.path);
    }

    /// Whether a command may make this file or folder, by the rules about it and about whatever is in it. The scope of the run is held by the
    /// sandbox.
    fn may_hold(&self, place: &Path) -> Answer {
        let found = self.found(place)?;
        self.unless(is_frozen(&found.relative), PACKAGES)?;
        let is_file = found.exists && !found.path.is_dir();
        let inside = (!is_file)
            .then(|| self.found(&place.join("x")))
            .transpose()?;
        let rule = |found: &CheckedPath| self.engine.path_rule(found, Access::Write);
        let mut rules = [Some(found), inside]
            .into_iter()
            .flatten()
            .filter_map(|found| rule(&found));
        let hit = rules.find(|decision| decision.verdict != Verdict::Allow);
        hit.map_or(Ok(()), |decision| Err(for_a_person(decision)))
    }

    pub(super) fn found(&self, place: &Path) -> Result<CheckedPath, Decision> {
        let found = self.engine.guard.check(place, Access::Read);
        found.map_err(|error| for_a_person(refused(&error)))
    }

    /// Where this name can be. After a `cd` that may have failed there are several places.
    pub(super) fn places_of(&self, part: &Part, name: &str) -> Result<Vec<PathBuf>, Decision> {
        let places = self.places(part, name);
        places.ok_or_else(|| self.person("it is not clear in which folder it runs"))
    }

    pub(super) fn one_place(&self, part: &Part, name: &str) -> Result<PathBuf, Decision> {
        let is_one = matches!(&part.folders, Folders::Known(names) if names.len() == 1);
        self.unless(!is_one, "it is not clear in which folder it runs")?;
        let place = self.places_of(part, name)?.pop();
        place.ok_or_else(|| self.person("it is not clear in which folder it runs"))
    }

    /// Something is made here. What is there already would be lost, unless a build makes it again. What is in such a folder goes away without a
    /// question, so nothing may be moved there.
    fn makes(&self, part: &Part, target: &Word, sources: &[Word], moves: bool) -> Answer {
        self.unless(
            !target.fixed || target.home,
            "it is not clear where it writes",
        )?;
        for place in self.places_of(part, &target.text)? {
            self.may_hold(&place)?;
            let found = self.found(&place)?;
            if is_made_again(&found.relative) {
                self.unless(moves, LOST)?;
                // It can be a program that was read as it is now.
                self.effects
                    .changes
                    .set(self.effects.changes.get() || found.exists);
                self.clears(found);
                continue;
            }
            let is_new_folder = self.effects.folders.borrow().contains(&found.path);
            let is_folder = !sources.is_empty() && (found.path.is_dir() || is_new_folder);
            if sources.is_empty() {
                self.makes_new(&found.path)?;
            }
            for source in sources {
                self.unless(!source.fixed, "it is not clear what it writes over")?;
                let mut to = found.path.clone();
                if is_folder {
                    // With these endings it is what the folder holds, and not the folder.
                    let is_open = source.text.ends_with(['/', '.']);
                    let name = Path::new(&source.text).file_name().filter(|_| !is_open);
                    to.push(
                        name.ok_or_else(|| self.person("it is not clear what it writes over"))?,
                    );
                }
                self.makes_new(&to)?;
                for from in self.places_of(part, &source.text)? {
                    self.carries(&self.found(&from)?.path, &to, moves)?;
                }
                if moves {
                    self.rewrites(part, source)?;
                }
            }
        }
        Ok(())
    }

    /// Nothing is there, and no earlier part of the command has put something there.
    fn makes_new(&self, place: &Path) -> Answer {
        let found = self.found(place)?;
        let mut made = self.effects.made.borrow_mut();
        let mut above = found
            .path
            .ancestors()
            .map(|path| fold(&path.to_string_lossy()));
        let is_made = above.any(|path| made.contains(&path));
        made.insert(fold(&found.path.to_string_lossy()));
        self.unless(found.exists || is_made, LOST)
    }

    /// A folder takes its files with it, and one of them can be a file that only a person changes.
    fn carries(&self, from: &Path, to: &Path, moves: bool) -> Answer {
        let mut folders = vec![from.to_path_buf()];
        let seen = &self.effects.carried;
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
                seen.set(seen.get() + 1);
                self.unless(
                    seen.get() > MOST_CARRIED,
                    "it takes more files with it than anybody looks at",
                )?;
                let path = entry.path();
                if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                    folders.push(path);
                    continue;
                }
                let new = path.strip_prefix(from).map(|rest| to.join(rest));
                for place in new.into_iter().chain(moves.then_some(path)) {
                    let decision = self.engine.judge_path(&place, Access::Write, None);
                    if decision.verdict != Verdict::Allow {
                        return Err(for_a_person(decision));
                    }
                }
            }
        }
        Ok(())
    }
}

/// The same decision as a question, because the command itself is one.
pub(super) fn for_a_person(decision: Decision) -> Decision {
    Decision {
        verdict: Verdict::Ask,
        answered_by: Some(Answerer::Person),
        ..decision
    }
}
