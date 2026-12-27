//! A command: every program in it, the files of its redirections, the places that its arguments name, and what it deletes.

use super::engine::{EVERY, by_hit, outside_job, refused, strictest};
use super::harmless::DEVICES;
use super::{CommandLine, Decision, Engine, Request, Ring};
use crate::error::Code;
use crate::paths::Access;
use crate::rules::command::{Folders, Part, Script, Word, program, read_argv, read_shell};
use crate::rules::{
    DELETERS, Hit, LOST, Verdict, hidden_ring3, ring3_reason, strictest as strictest_rule,
    unreadable,
};
use harness_protocol::contracts_generated::organ_generated::PermissionName;
use harness_protocol::contracts_generated::run_generated::{RunMode, ToolClass};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

mod looks;
mod names;
mod patterns;
mod programs;

/// So many places on the disk are looked at for one command, with so many names on the way to them, and for so long. A project
/// on a slow disk, or one whose files have many names, can need long for one place.
const MAX_LOOKS: usize = 8192;
const MAX_STEPS: usize = 8 * MAX_LOOKS;
const MAX_TIME: Duration = Duration::from_secs(10);

/// Programs that print or compare their words and open none of them.
const TALKERS: [&str; 6] = ["echo", "printf", "true", "false", "sleep", "cd"];
pub(super) fn judge(
    engine: &Engine,
    line: &CommandLine,
    request: &Request,
    granted: Option<&[String]>,
) -> Decision {
    let folder = request.folder.as_deref();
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
    let effects = looks::Effects::default();
    let judge = Judge {
        engine,
        start,
        granted,
        reviewed: request.tool_class != ToolClass::Mcp,
        effects: &effects,
        depth: 0,
        known: RefCell::default(),
        looked: Cell::new(0),
        steps: Cell::new(0),
        began: Instant::now(),
    };
    let text = match line {
        CommandLine::Argv(argv) => argv.join(" "),
        CommandLine::Shell(text) => text.clone(),
    };
    let decision = judge.whole(&text, &script);
    Decision {
        touched: Box::new(effects.touched.take()),
        started: effects.started(),
        ..decision
    }
}

struct Judge<'a> {
    engine: &'a Engine,
    /// The folder that the command starts in.
    start: PathBuf,
    granted: Option<&'a [String]>,
    /// Whether a review can ever answer. The program of an MCP server runs outside of the sandbox, and a person is asked about each start of it.
    reviewed: bool,
    effects: &'a looks::Effects,
    /// How many scripts have started this one.
    depth: usize,
    /// What was found out about a name already. The parts of a nested command repeat its words up to 25 times.
    known: RefCell<HashMap<(Use, Folders, String), Option<Decision>>>,
    /// How many places on the disk were looked at.
    looked: Cell<usize>,
    /// How many names were on the way to them.
    steps: Cell<usize>,
    began: Instant,
}

/// Why the judge looks at a place.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Use {
    Folder,
    Name(Touch),
    /// What the signs of a pattern in it can mean.
    Pattern,
    Write,
    /// The places of `find` are searched, those of `rm` go away themselves. The name can be the clear beginning of a pattern.
    Delete {
        is_find: bool,
        is_whole: bool,
    },
}

/// What a command can do to a file that it names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Touch {
    Reads,
    /// A rule allows the command. The sandbox keeps the files of Ring 0 closed for it, as for every one.
    Runs,
    /// Nobody knows, so it is asked whether only a person may change the file.
    Changes,
}

impl Judge<'_> {
    /// The decision about a whole command, or about a script that it starts.
    fn whole(&self, text: &str, script: &Script) -> Decision {
        let parts = script.parts.iter().map(|part| self.part(part));
        let decision = strictest(parts.chain(self.doubts(script)))
            .unwrap_or_else(|| Decision::ask("core:unclear", "there is no command in it"));
        if !decision.review_may_answer() {
            return decision;
        }
        if let Some(why) = hidden_ring3(&script.parts) {
            return Decision::ask_person("core:ring-3", why, Some(Ring::Ring3));
        }
        if !self.reviewed {
            return decision;
        }
        if decision.by_owner {
            return Decision::ask_person(&decision.rule_id, &decision.reason, None);
        }
        if self.depth == 0
            && let Some(why) = unreadable(text)
        {
            return self.person(why);
        }
        self.for_a_person(script).unwrap_or(decision)
    }

    /// Looks at a name once. A command that names more places than the limit is refused, because what was not looked at could be
    /// a protected place.
    fn once(
        &self,
        why: Use,
        part: &Part,
        text: &str,
        look: impl FnOnce() -> Option<Decision>,
    ) -> Option<Decision> {
        if self.is_over() {
            return Some(too_much());
        }
        let key = (why, part.folders.clone(), text.to_owned());
        if let Some(known) = self.known.borrow().get(&key) {
            return known.clone();
        }
        let steps = |name: &str| 1 + name.matches('/').count();
        let (places, on_the_way) = match &part.folders {
            Folders::Known(names) => (names.len(), names.iter().map(|name| steps(name)).sum()),
            Folders::Unknown => (1, 0),
        };
        self.looked.set(self.looked.get() + places);
        self.steps
            .set(self.steps.get() + on_the_way + places * steps(text));
        if self.is_over() {
            return Some(too_much());
        }
        let found = look();
        self.known.borrow_mut().insert(key, found.clone());
        found
    }

    /// Whether the work for this command has reached its limit. Then nothing more is looked at.
    fn is_over(&self) -> bool {
        self.looked.get() > MAX_LOOKS
            || self.steps.get() > MAX_STEPS
            || self.began.elapsed() > MAX_TIME
    }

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

    /// A place that is not of the project. The sandbox closes most of them, and which of them a run may see is not for a model to say.
    fn outside(&self, reason: &str) -> Decision {
        if self.plans() || !self.reviewed {
            return self.question("core:outside", reason);
        }
        Decision::ask_person("core:outside", reason, None)
    }

    /// What no review answers, although it is of no ring.
    fn person(&self, reason: &str) -> Decision {
        if self.plans() {
            return Engine::plan_refusal();
        }
        Decision::ask_person("core:person", reason, None)
    }

    /// What could not be read may be anything, also Ring 3. So it is for a person, and the reason says how it can be read.
    fn doubts(&self, script: &Script) -> Option<Decision> {
        let why = script.doubts.first()?;
        Some(self.unclear(&format!(
            "{why}; write it as plain commands, one for each step, so that the rules can read it"
        )))
    }

    /// What is not clear is for a person, because a review judges only what is.
    fn unclear(&self, reason: &str) -> Decision {
        if self.plans() {
            return Engine::plan_refusal();
        }
        Decision::ask_person("core:unclear", reason, None)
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

    /// The strictest rule about this command.
    fn hit(&self, part: &Part) -> Option<Hit> {
        let sets = self.engine.rules.iter();
        strictest_rule(sets.filter_map(|set| set.judge_command(part)))
    }

    fn touch(&self, part: &Part) -> Touch {
        match self.hit(part) {
            Some(hit) if hit.verdict == Verdict::Allow && hit.reads_only => Touch::Reads,
            Some(hit) if hit.verdict == Verdict::Allow => Touch::Runs,
            _ => Touch::Changes,
        }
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
        let is_named = |names: &[String]| {
            names
                .iter()
                .any(|name| name == EVERY || *name == first.text)
        };
        if !self.engine.job_has(PermissionName::ProcessExec, is_named) {
            return outside_job("the scheduled job of this run does not name this program");
        }
        let hit = self.hit(part);
        let reads_only = hit.as_ref().is_some_and(|hit| hit.reads_only);
        let decision = hit.map(by_hit);
        if let Some(decision) = decision
            .as_ref()
            .filter(|decision| decision.verdict == Verdict::Deny)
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
        match decision {
            Some(decision) if decision.verdict == Verdict::Allow && !reads_only => {
                match self.engine.rights.mode {
                    RunMode::Plan => Engine::plan_refusal(),
                    RunMode::Ask => Decision::ask(
                        "core:mode",
                        "this run asks before each command that can change something",
                    ),
                    _ => decision,
                }
            }
            Some(decision) if decision.verdict == Verdict::Ask && self.plans() => {
                Engine::plan_refusal()
            }
            Some(decision) => decision,
            None if part.wrapper && is_plain(first) => {
                Decision::allow("core:wrapper", "it only starts another command")
            }
            None => self.question("core:no-rule", "no rule allows this command"),
        }
    }

    /// The folder that it runs in, after the `cd` before it.
    fn folder(&self, part: &Part) -> Option<Decision> {
        self.once(Use::Folder, part, "", || {
            let is_inside = match &part.folders {
                Folders::Unknown => false,
                Folders::Known(names) => names.iter().all(|name| {
                    self.engine
                        .guard
                        .check(&self.start.join(name), Access::Read)
                        .is_ok()
                }),
            };
            (!is_inside).then(|| self.outside("it does not run in the project"))
        })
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
                self.named(part, &word.text, Touch::Reads)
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
        let look = || {
            let judge = |place: &PathBuf| self.engine.judge_path(place, Access::Write, None);
            strictest(places.iter().map(judge))
        };
        self.once(Use::Write, part, &word.text, look)
            .unwrap_or_else(|| self.unknown_place())
    }

    /// Neither the rules nor a model can say which file only the shell knows. It can be one of the person, or one that starts by itself.
    fn unknown_place(&self) -> Decision {
        self.unclear("it is not clear which file it uses")
    }

    /// Deleting outside the project is Ring 3, and deleting the project itself is refused (plan §6.1).
    fn deletion(&self, part: &Part, name: &str) -> Option<Decision> {
        let is_find = name == "find" && part.words.iter().any(|word| word.text == "-delete");
        if !is_find && !DELETERS.contains(&name) {
            return None;
        }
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
        if is_find {
            all.push(self.person(LOST));
        }
        if part.more_words {
            all.push(self.loss());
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
            let why = Use::Delete {
                is_find,
                is_whole: word.fixed,
            };
            all.extend(if is_clear {
                self.once(why, part, text, || {
                    self.target(part, text, is_find, word.fixed)
                })
            } else {
                Some(self.loss())
            });
        }
        strictest(all.into_iter())
    }

    /// What nobody can bring back is for a person.
    fn loss(&self) -> Decision {
        if self.plans() {
            return Engine::plan_refusal();
        }
        Decision::ask_person(
            "core:ring-3",
            "it deletes something outside the project, or it is not clear what",
            Some(Ring::Ring3),
        )
    }

    /// One name that is deleted.
    fn target(&self, part: &Part, text: &str, is_find: bool, is_whole: bool) -> Option<Decision> {
        let Some(places) = self.places(part, text) else {
            return Some(self.loss());
        };
        let judge = |place: PathBuf| match self.engine.guard.check(&place, Access::Write) {
            Ok(found) if found.relative == "." && !is_find && is_whole => Some(whole_project()),
            Ok(_) if self.plans() => Some(Engine::plan_refusal()),
            Ok(_) => Some(self.engine.judge_path(&place, Access::Write, None))
                .filter(|decision| decision.verdict == Verdict::Deny && is_whole),
            Err(error) if error.code() == Code::PathOutside => {
                let real = place.canonicalize().unwrap_or(place);
                let holds_all = self.engine.guard.root().starts_with(&real);
                Some(if holds_all {
                    whole_project()
                } else {
                    self.loss()
                })
            }
            Err(error) => Some(refused(&error)),
        };
        strictest(places.into_iter().filter_map(judge))
    }
}

/// What was not looked at could be a protected place.
fn too_much() -> Decision {
    Decision::deny(
        "core:unclear",
        "it names more places than can be checked; split it into several commands",
    )
}

fn whole_project() -> Decision {
    Decision::deny("core:whole-project", "it would delete the whole project")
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
