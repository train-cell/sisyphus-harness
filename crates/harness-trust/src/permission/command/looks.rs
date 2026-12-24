//! What of a command only the project itself can say, before an automatic review may answer for it (plan §6.2): what stands in the files that
//! it starts, and whether something is lost where it writes. What was read here is what the approval binds (`Decision::started`).

use super::Judge;
use crate::paths::{Access, CheckedPath};
use crate::permission::engine::refused;
use crate::permission::harmless::DEVICES;
use crate::permission::{Answerer, Decision, Started};
use crate::rules::command::{Folders, Part, Script, Word, read_shell};
use crate::rules::{
    LOST, Language, Look, Verdict, has_hidden_signs, is_made_again, loads_beside, reaches_beyond,
    reviewed,
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::path::{Path, PathBuf};

/// A model reads all of these files with care, and a small one can read so much. More is for a person.
const MOST_FILES: usize = 16;
const MOST_BYTES: usize = 32 << 10;
const MOST_IN_ALL: usize = 64 << 10;
/// So deep scripts may start scripts, and so many of them in all.
const MOST_STEPS: usize = 4;
const MOST_SCRIPTS: usize = 64;
/// So many files of folders that one command moves or copies are looked at.
const MOST_CARRIED: usize = 512;

/// What one command starts and makes, together with all scripts that it starts.
#[derive(Default)]
pub(super) struct Effects {
    /// The files that run, by their name in the project.
    read: RefCell<BTreeMap<String, (String, Started)>>,
    /// The places that it makes.
    made: RefCell<BTreeSet<PathBuf>>,
    /// It gives files of the project another content.
    changes: Cell<bool>,
    /// How many commands do more than read. Each of them can be a build.
    works: Cell<usize>,
    /// How many scripts it starts, and how many files are in the folders that it takes with it.
    scripts: Cell<usize>,
    carried: Cell<usize>,
}

impl Effects {
    pub(super) fn started(self) -> Vec<Started> {
        let read = self.read.into_inner();
        read.into_values().map(|(_, started)| started).collect()
    }
}

type Answer = Result<(), Decision>;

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
                let is_made_again = is_made_again(&self.found(place)?.relative);
                self.unless(!is_made_again, LOST)
            }),
            Look::Changes => {
                self.effects.changes.set(true);
                Ok(())
            }
        }
    }

    fn unless(&self, is_wrong: bool, why: &str) -> Answer {
        if is_wrong {
            Err(self.person(why))
        } else {
            Ok(())
        }
    }

    fn found(&self, place: &Path) -> Result<CheckedPath, Decision> {
        let found = self.engine.guard.check(place, Access::Read);
        found.map_err(|error| for_a_person(refused(&error)))
    }

    /// Where this name can be. After a `cd` that may have failed there are several places.
    fn places_of(&self, part: &Part, name: &str) -> Result<Vec<PathBuf>, Decision> {
        let places = self.places(part, name);
        places.ok_or_else(|| self.person("it is not clear in which folder it runs"))
    }

    fn one_place(&self, part: &Part, name: &str) -> Result<PathBuf, Decision> {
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
            let found = self.found(&place)?;
            if is_made_again(&found.relative) {
                self.unless(moves, LOST)?;
                // It can be a program that was read as it is now.
                self.effects
                    .changes
                    .set(self.effects.changes.get() || found.exists);
                continue;
            }
            let is_folder = !sources.is_empty() && found.path.is_dir();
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
            }
        }
        Ok(())
    }

    fn makes_new(&self, place: &Path) -> Answer {
        let found = self.found(place)?;
        let is_first = self.effects.made.borrow_mut().insert(found.path);
        self.unless(found.exists || !is_first, LOST)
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

    /// Reads a file that runs, once for the whole command.
    fn text_of(&self, place: &Path) -> Result<(String, String), Decision> {
        let unread =
            |name: &str| self.person(&format!("nobody can read {name} to its end, and it runs"));
        let opened = self.engine.guard.open_read(place);
        let opened =
            opened.map_err(|_| unread(&place.file_name().unwrap_or_default().to_string_lossy()))?;
        let name = opened.path.relative;
        let mut read = self.effects.read.borrow_mut();
        if let Some((text, _)) = read.get(&name) {
            return Ok((name, text.clone()));
        }
        let mut bytes = Vec::new();
        let length = opened
            .file
            .take(MOST_BYTES as u64 + 1)
            .read_to_end(&mut bytes);
        let in_all = read.values().map(|(text, _)| text.len()).sum::<usize>() + bytes.len();
        let is_short = length.is_ok()
            && bytes.len() <= MOST_BYTES
            && in_all <= MOST_IN_ALL
            && read.len() < MOST_FILES;
        let sha256 = Sha256::digest(&bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let text = String::from_utf8(bytes)
            .ok()
            .map(|text| text.replace("\r\n", "\n"));
        let text = text
            .filter(|text| is_short && !has_hidden_signs(text))
            .ok_or_else(|| unread(&name))?;
        let started = Started {
            name: name.clone(),
            sha256,
        };
        read.insert(name.clone(), (text.clone(), started));
        Ok((name, text))
    }

    /// A file of the project that runs. What it says is judged like the command itself.
    fn runs(&self, part: &Part, file: &str, language: Option<Language>) -> Answer {
        let place = self.one_place(part, file)?;
        let (name, text) = self.text_of(&place)?;
        let language = language.or_else(|| by_shebang(&text));
        let language =
            language.ok_or_else(|| self.person(&format!("nobody knows what reads {name}")))?;
        if language == Language::Shell {
            return self.text(&name, &text, self.one_place(part, ".")?);
        }
        // Another encoding makes another program of the same signs.
        let mut head = text.lines().take(2).map(str::to_lowercase);
        let is_encoded = head.any(|line| line.contains("coding") && !line.contains("utf-8"));
        let is_beside = match language {
            Language::Python if is_encoded => true,
            Language::Python => imports(&text).iter().any(|module| {
                let beside = self
                    .found(&place)
                    .ok()
                    .and_then(|found| Some(found.path.parent()?.join(module)));
                module.is_empty()
                    || beside
                        .is_some_and(|path| path.is_dir() || path.with_extension("py").exists())
            }),
            _ => loads_beside(&text),
        };
        self.unless(
            is_beside,
            &format!("{name} loads another file of the project, and nobody has read that one"),
        )?;
        self.unless(
            reaches_beyond(&text),
            &format!("{name} reaches beyond its own work"),
        )
    }

    /// `npm run X`: the text of X, and of what npm starts before and after it.
    fn script_of_package(&self, part: &Part, name: &str, more: &[String]) -> Answer {
        let folder = self.one_place(part, ".")?;
        let (file, text) = self.text_of(&folder.join("package.json"))?;
        let package: Value = serde_json::from_str(&text).unwrap_or_default();
        let script = |name: &str| package["scripts"][name].as_str();
        let own =
            script(name).ok_or_else(|| self.person(&format!("{file} has no script {name}")))?;
        let own = more
            .iter()
            .fold(own.to_owned(), |text, word| format!("{text} {word}"));
        for (name, text) in [
            (format!("pre{name}"), None),
            (name.to_owned(), Some(own.as_str())),
            (format!("post{name}"), None),
        ] {
            if let Some(text) = text.or_else(|| script(&name)) {
                self.text(&format!("{file}, {name}"), text, folder.clone())?;
            }
        }
        Ok(())
    }

    /// The text of a script that starts in this folder.
    fn text(&self, name: &str, text: &str, start: PathBuf) -> Answer {
        let scripts = &self.effects.scripts;
        scripts.set(scripts.get() + 1);
        self.unless(
            self.depth == MOST_STEPS || scripts.get() > MOST_SCRIPTS,
            "scripts start scripts, and nobody follows them to the end",
        )?;
        let below = Judge {
            engine: self.engine,
            granted: self.granted,
            reviewed: self.reviewed,
            effects: self.effects,
            depth: self.depth + 1,
            began: self.began,
            looked: self.looked.clone(),
            steps: self.steps.clone(),
            known: RefCell::default(),
            start,
        };
        let decision = below.whole(text, &read_shell(text));
        self.looked.set(below.looked.get());
        self.steps.set(below.steps.get());
        if decision.verdict == Verdict::Allow || decision.review_may_answer() {
            return Ok(());
        }
        let reason = format!("{name}: {}", decision.reason);
        Err(for_a_person(Decision { reason, ..decision }))
    }
}

/// The same decision as a question, because the command itself is one.
fn for_a_person(decision: Decision) -> Decision {
    Decision {
        verdict: Verdict::Ask,
        answered_by: Some(Answerer::Person),
        ..decision
    }
}

/// The language that the first line of a file names. A file without such a line is read by a shell.
fn by_shebang(text: &str) -> Option<Language> {
    let Some(rest) = text.strip_prefix("#!") else {
        return Some(Language::Shell);
    };
    let mut words = rest.lines().next()?.split_whitespace();
    let mut program = words.next()?;
    if program == "/usr/bin/env" {
        program = words.next()?;
    } else {
        let folders = [
            "/bin/",
            "/usr/bin/",
            "/usr/local/bin/",
            "/opt/homebrew/bin/",
        ];
        program = folders
            .iter()
            .find_map(|folder| program.strip_prefix(folder))?;
    }
    let language = match program {
        "sh" | "bash" | "zsh" | "dash" => Language::Shell,
        "node" => Language::JavaScript,
        "python3" => Language::Python,
        _ => return None,
    };
    let is_known =
        |option: &str| language == Language::Shell && matches!(option, "-e" | "-u" | "-eu");
    words.all(is_known).then_some(language)
}

/// The names that a program of Python imports, up to the first dot. An empty one is a module beside it.
fn imports(text: &str) -> Vec<&str> {
    let mut found = Vec::new();
    for line in text.split(['\n', ';', ':']).map(str::trim_start) {
        let behind = |word: &str| {
            line.strip_prefix(word)
                .filter(|rest| rest.starts_with([' ', '\t', '.']))
        };
        let names: Vec<&str> = match (behind("import"), behind("from")) {
            (Some(names), _) => names.split(',').collect(),
            (_, Some(name)) => vec![name],
            _ => Vec::new(),
        };
        let is_end = |sign: char| !(sign.is_alphanumeric() || sign == '_');
        found.extend(
            names
                .iter()
                .filter_map(|name| name.trim_start().split(is_end).next()),
        );
    }
    found
}
