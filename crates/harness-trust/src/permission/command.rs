//! A command: every program in it, the files of its redirections, the places that its arguments name, and what it deletes.

use super::engine::{by_hit, refused, strictest};
use super::{CommandLine, Decision, Engine, Ring};
use crate::error::Code;
use crate::paths::Access;
use crate::rules::command::{Folders, Part, Script, Word, program, read_argv, read_shell};
use crate::rules::{DELETERS, Verdict, hidden_ring3, ring3_reason};
use harness_protocol::contracts_generated::run_generated::RunMode;
use std::path::{Path, PathBuf};

/// Where programs and their libraries are. The sandbox lets a command read there, and nothing there is private.
const SYSTEM: [&str; 9] = [
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/lib64",
    "/System",
    "/opt/homebrew",
    "/opt/local",
    "/Library/Developer",
];
/// Settings and data of services that the user runs. They lie among the programs and are not like them.
const SERVICES: [&str; 6] = [
    "/opt/homebrew/etc",
    "/opt/homebrew/var",
    "/usr/local/etc",
    "/usr/local/var",
    "/opt/local/etc",
    "/opt/local/var",
];
/// Devices that hold nothing.
const DEVICES: [&str; 6] = [
    "/dev/null",
    "/dev/zero",
    "/dev/stdin",
    "/dev/stdout",
    "/dev/stderr",
    "/dev/urandom",
];
/// Programs that print or compare their words and open none of them.
const TALKERS: [&str; 6] = ["echo", "printf", "true", "false", "sleep", "cd"];
/// Options whose value is a pattern for names and no file.
const PATTERNS: [(&str, &[&str]); 2] = [
    (
        "find",
        &[
            "-name",
            "-iname",
            "-path",
            "-ipath",
            "-wholename",
            "-regex",
            "-iregex",
        ],
    ),
    ("grep", &["--exclude", "--exclude-dir", "--include"]),
];

pub(super) fn judge(
    engine: &Engine,
    line: &CommandLine,
    folder: Option<&str>,
    granted: Option<&[String]>,
) -> Decision {
    let start = match engine
        .guard
        .check(Path::new(folder.unwrap_or(".")), Access::Read)
    {
        Ok(found) => found.path,
        Err(error) => return refused(&error),
    };
    let script = match line {
        CommandLine::Argv(argv) => read_argv(argv),
        CommandLine::Shell(text) => read_shell(text),
    };
    let judge = Judge {
        engine,
        start,
        granted,
    };
    let parts = script.parts.iter().map(|part| judge.part(part));
    let decision = strictest(parts.chain(judge.doubts(&script)))
        .unwrap_or_else(|| Decision::ask("core:unclear", "there is no command in it"));
    if decision.review_may_answer()
        && let Some(why) = hidden_ring3(&script.parts)
    {
        return Decision::ask_person("core:ring-3", why, Some(Ring::Ring3));
    }
    decision
}

struct Judge<'a> {
    engine: &'a Engine,
    /// The folder that the command starts in.
    start: PathBuf,
    granted: Option<&'a [String]>,
}

impl Judge<'_> {
    fn plans(&self) -> bool {
        self.engine.rights.mode == RunMode::Plan
    }

    /// What is not allowed for sure is a question, or a refusal when the run only plans.
    fn question(&self, rule: &str, reason: &str) -> Decision {
        if self.plans() {
            return Engine::plan_refusal();
        }
        Decision::ask(rule, reason)
    }

    /// What could not be read may be anything, also Ring 3. So it is for a person, and the reason says how it can be read.
    fn doubts(&self, script: &Script) -> Option<Decision> {
        let why = script.doubts.first()?;
        if self.plans() {
            return Some(Engine::plan_refusal());
        }
        let reason = format!(
            "{why}; write it as plain commands, one for each step, so that the rules can read it"
        );
        Some(Decision::ask_person("core:unclear", &reason, None))
    }

    fn part(&self, part: &Part) -> Decision {
        let files = part
            .files
            .iter()
            .map(|(access, word)| self.file(part, *access, word));
        let files = strictest(files);
        let Some(first) = part.words.first() else {
            return files
                .unwrap_or_else(|| self.question("core:unclear", "there is no command in it"));
        };
        let mut all = vec![self.program(part, first)];
        all.extend(files);
        all.extend(self.folder(part));
        let name = program(first);
        if !part.wrapper && !TALKERS.contains(&name.as_str()) {
            all.extend(self.arguments(part, &name));
        }
        all.extend(self.deletion(part, &name));
        // There is always one: the program itself.
        strictest(all.into_iter())
            .unwrap_or_else(|| self.question("core:unclear", "there is no command in it"))
    }

    /// The program and its rule.
    fn program(&self, part: &Part, first: &Word) -> Decision {
        if self
            .granted
            .is_some_and(|names| !names.contains(&first.text))
        {
            return Decision::deny(
                "core:manifest",
                "the manifest of the organ does not name this program",
            );
        }
        let hit = strictest_hit(self.engine, part);
        if let Some((decision, _)) = hit
            .as_ref()
            .filter(|(decision, _)| decision.verdict == Verdict::Deny)
        {
            return decision.clone();
        }
        if let Some(why) = ring3_reason(part) {
            if self.plans() {
                return Decision {
                    ring: Some(Ring::Ring3),
                    ..Engine::plan_refusal()
                };
            }
            return Decision::ask_person("core:ring-3", why, Some(Ring::Ring3));
        }
        match hit {
            Some((decision, reads_only)) if decision.verdict == Verdict::Allow && !reads_only => {
                match self.engine.rights.mode {
                    RunMode::Plan => Engine::plan_refusal(),
                    RunMode::Ask => Decision::ask(
                        "core:mode",
                        "this run asks before each command that can change something",
                    ),
                    _ => decision,
                }
            }
            Some((decision, _)) if decision.verdict == Verdict::Ask && self.plans() => {
                Engine::plan_refusal()
            }
            Some((decision, _)) => decision,
            None if part.wrapper && is_plain(first) => {
                Decision::allow("core:wrapper", "it only starts another command")
            }
            None => self.question("core:no-rule", "no rule allows this command"),
        }
    }

    /// The folder that it runs in, after the `cd` before it.
    fn folder(&self, part: &Part) -> Option<Decision> {
        let is_inside = match &part.folders {
            Folders::Unknown => false,
            Folders::Known(names) => names.iter().all(|name| {
                self.engine
                    .guard
                    .check(&self.start.join(name), Access::Read)
                    .is_ok()
            }),
        };
        (!is_inside).then(|| self.question("core:outside", "it does not run in the project"))
    }

    /// The places that a relative or absolute name can mean, or nothing when that is not known.
    fn places(&self, part: &Part, text: &str) -> Option<Vec<PathBuf>> {
        if text.starts_with('/') {
            return Some(vec![PathBuf::from(text)]);
        }
        match &part.folders {
            Folders::Unknown => None,
            Folders::Known(names) => Some(
                names
                    .iter()
                    .map(|name| self.start.join(name).join(text))
                    .collect(),
            ),
        }
    }

    /// The file of a redirection.
    fn file(&self, part: &Part, access: Access, word: &Word) -> Decision {
        if word.fixed && DEVICES.contains(&word.text.as_str()) {
            return Decision::allow("core:device", "a device that keeps nothing");
        }
        if access == Access::Read {
            let decision = if word.fixed && !word.home {
                self.named(part, &word.text)
            } else {
                Some(self.unknown_place())
            };
            return decision.unwrap_or_else(|| {
                Decision::allow("core:read", "reading in the project is allowed")
            });
        }
        let places = if word.fixed && !word.home {
            self.places(part, &word.text)
        } else {
            None
        };
        let Some(places) = places else {
            return self.unknown_place();
        };
        let all = places
            .iter()
            .map(|place| self.engine.judge_path(place, Access::Write, None));
        strictest(all).unwrap_or_else(|| self.unknown_place())
    }

    fn unknown_place(&self) -> Decision {
        self.question("core:unclear", "it is not clear which file it uses")
    }

    /// The places that the arguments name.
    fn arguments(&self, part: &Part, name: &str) -> Option<Decision> {
        let patterns = PATTERNS
            .iter()
            .find(|(program, _)| *program == name)
            .map_or(&[][..], |(_, options)| options);
        let mut before = "";
        let mut all = Vec::new();
        for word in &part.words[1..] {
            let text = word.text.as_str();
            let option = text.split('=').next().unwrap_or(text);
            let is_pattern =
                patterns.contains(&before) || (text.contains('=') && patterns.contains(&option));
            before = text;
            if is_pattern {
                continue;
            }
            if word.home {
                all.push(self.question("core:outside", "it names a place outside the project"));
            }
            if !word.fixed || word.home {
                continue;
            }
            all.extend(self.named(part, text));
            // `--file=x` and `-fx`
            if let Some((_, value)) = text.split_once('=') {
                all.extend(self.named(part, value));
            }
            if let Some(value) = text.strip_prefix('-').filter(|rest| !rest.starts_with('-')) {
                all.extend(
                    value
                        .char_indices()
                        .nth(1)
                        .and_then(|(at, _)| self.named(part, &value[at..])),
                );
            }
        }
        strictest(all.into_iter())
    }

    /// What is to say about a word that may be a path. Nothing when it is a harmless place or no path at all.
    fn named(&self, part: &Part, text: &str) -> Option<Decision> {
        if text.is_empty() || text.contains("://") || is_harmless_place(text) {
            return None;
        }
        let places = self.places(part, text)?;
        let all =
            places
                .iter()
                .filter_map(|place| match self.engine.guard.check(place, Access::Read) {
                    Ok(found) => self
                        .engine
                        .path_rule(&found, Access::Read)
                        .filter(|decision| decision.verdict != Verdict::Allow),
                    Err(error) => match error.code() {
                        Code::PathProtected | Code::Ring0 | Code::PathHardLink => {
                            Some(refused(&error))
                        }
                        Code::PathOutside => Some(
                            self.question("core:outside", "it names a place outside the project"),
                        ),
                        // It is no name of a file here, so the program cannot open it.
                        _ => None,
                    },
                });
        strictest(all)
    }

    /// Deleting outside the project is Ring 3, and deleting the project itself is refused (plan §6.1).
    fn deletion(&self, part: &Part, name: &str) -> Option<Decision> {
        let is_find = name == "find" && part.words.iter().any(|word| word.text == "-delete");
        if !is_find && !DELETERS.contains(&name) {
            return None;
        }
        let person = || {
            if self.plans() {
                return Engine::plan_refusal();
            }
            Decision::ask_person(
                "core:ring-3",
                "it deletes something outside the project, or it is not clear what",
                Some(Ring::Ring3),
            )
        };
        let mut targets: Vec<&Word> = Vec::new();
        let mut options = true;
        for word in &part.words[1..] {
            if options && word.fixed && word.text == "--" {
                options = false;
            } else if options && word.fixed && word.text.starts_with('-') {
                // The places of `find` stand before its first test.
                if is_find && !targets.is_empty() {
                    break;
                }
            } else {
                targets.push(word);
            }
        }
        let mut all = Vec::new();
        if part.more_words {
            all.push(person());
        }
        for word in targets {
            // The part of a pattern before its first sign says in which folder it stays.
            let fixed = word.text.split(['*', '?', '[']).next().unwrap_or_default();
            let is_clear = !word.home
                && (word.fixed
                    || !word.text.contains(['$', '{', '}', '~', '`', '='])
                        && !word.text.contains(".."));
            let text = if word.fixed {
                &word.text
            } else {
                &fixed[..fixed.rfind('/').map_or(0, |at| at + 1)]
            };
            let places = if is_clear {
                self.places(part, text)
            } else {
                None
            };
            let Some(places) = places else {
                all.push(person());
                continue;
            };
            for place in places {
                all.extend(match self.engine.guard.check(&place, Access::Write) {
                    Ok(found) if found.relative == "." && !is_find && word.fixed => {
                        Some(whole_project())
                    }
                    Ok(_) if self.plans() => Some(Engine::plan_refusal()),
                    Ok(_) => Some(self.engine.judge_path(&place, Access::Write, None))
                        .filter(|decision| decision.verdict == Verdict::Deny && word.fixed),
                    Err(error) if error.code() == Code::PathOutside => {
                        let real = place.canonicalize().unwrap_or(place);
                        let holds_all = self.engine.guard.root().starts_with(&real);
                        Some(if holds_all { whole_project() } else { person() })
                    }
                    Err(error) => Some(refused(&error)),
                });
            }
        }
        strictest(all.into_iter())
    }
}

fn whole_project() -> Decision {
    Decision::deny("core:whole-project", "it would delete the whole project")
}

fn strictest_hit(engine: &Engine, part: &Part) -> Option<(Decision, bool)> {
    let hits = engine
        .rules
        .iter()
        .filter_map(|set| set.judge_command(part));
    hits.map(|hit| (hit.reads_only, by_hit(hit)))
        .map(|(reads_only, decision)| (decision, reads_only))
        .reduce(|best, next| {
            if next.0.verdict > best.0.verdict {
                next
            } else {
                best
            }
        })
}

/// The program of the system and not another one with its name.
fn is_plain(word: &Word) -> bool {
    let name = word.text.as_str();
    let name = name
        .strip_prefix("/usr/bin/")
        .or(name.strip_prefix("/bin/"))
        .unwrap_or(name);
    !name.contains('/') && word.fixed
}

/// A place of the system, or a text like `/api/v1` that is no place on this disk at all.
fn is_harmless_place(text: &str) -> bool {
    let Some(rest) = text.strip_prefix('/') else {
        return false;
    };
    let path = Path::new(text);
    let has_steps = path
        .components()
        .any(|part| matches!(part, std::path::Component::ParentDir));
    if has_steps {
        return false;
    }
    if DEVICES.contains(&text)
        || (SYSTEM.iter().any(|place| path.starts_with(place))
            && !SERVICES.iter().any(|place| path.starts_with(place)))
    {
        return true;
    }
    let first = rest.split('/').find(|name| !name.is_empty());
    first.is_some_and(|first| !Path::new("/").join(first).exists())
}
