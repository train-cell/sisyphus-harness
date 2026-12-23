//! The files that the words of a command name.

use super::{Judge, Use};
use crate::error::Code;
use crate::paths::{Access, CheckedPath};
use crate::permission::engine::{refused, strictest};
use crate::permission::harmless::is_harmless_place;
use crate::permission::{Decision, Engine, Ring};
use crate::rules::Verdict;
use crate::rules::command::Part;

/// A program reads `-rnfx` as three options and the value of the last. So many options before a value are looked for.
const MAX_JOINED: usize = 6;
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

impl Judge<'_> {
    /// The places that the arguments name.
    pub(super) fn arguments(&self, part: &Part, name: &str) -> Option<Decision> {
        let found = self.arguments_as(part, name, true)?;
        if found.ring != Some(Ring::Ring2b) {
            return Some(found);
        }
        // It names a file that only a person may change. Reading it is something else.
        if self.only_reads(part) {
            return self.arguments_as(part, name, false);
        }
        Some(if self.plans() {
            Engine::plan_refusal()
        } else {
            found
        })
    }

    fn arguments_as(&self, part: &Part, name: &str, changes: bool) -> Option<Decision> {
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
            all.extend(self.named(part, text, changes));
            // `--file=x`, `-fx` and `-rnfx`
            if let Some((_, value)) = text.split_once('=') {
                all.extend(self.named(part, value, changes));
            }
            if let Some(value) = text.strip_prefix('-').filter(|rest| !rest.starts_with('-')) {
                let starts = value.char_indices().skip(1).take(MAX_JOINED);
                all.extend(starts.filter_map(|(at, _)| self.named(part, &value[at..], changes)));
            }
            if name == "git" {
                all.extend(self.in_history(part, text));
            }
        }
        strictest(all.into_iter())
    }

    /// The files that git shows from another time: `HEAD:a/b`, `:0:a/b`, and `:/a` or `:(top)a` for one from the top. Such a name counts
    /// from the top of the project, and with `./` from the folder, so both are asked about.
    fn in_history(&self, part: &Part, text: &str) -> Option<Decision> {
        let root = self.engine.guard.root().to_string_lossy();
        let all = text
            .match_indices(':')
            .take(MAX_JOINED)
            .flat_map(|(at, _)| {
                let rest = &text[at + 1..];
                // `:!a` leaves a file out.
                if rest.starts_with(['!', '^']) {
                    return [None, None];
                }
                let magic = rest.strip_prefix('(').and_then(|rest| rest.split_once(')'));
                let file = magic.map_or(rest, |(_, file)| file).trim_start_matches('/');
                if file.is_empty() {
                    return [None, None];
                }
                [
                    self.named(part, file, false),
                    self.named(part, &format!("{root}/{file}"), false),
                ]
            });
        strictest(all.flatten())
    }

    /// What is to say about a word that may be a path. Nothing when it is a harmless place or no path at all. A file that needs a person
    /// before it changes is a question when the command may change it (`changes`): the sandbox opens it only after that yes.
    pub(super) fn named(&self, part: &Part, text: &str, changes: bool) -> Option<Decision> {
        let is_no_file = text.is_empty() || text.contains("://");
        if is_no_file || is_harmless_place(text, self.engine.guard.root()) {
            return None;
        }
        self.once(Use::Name(changes), part, text, || {
            self.look_at(part, text, changes)
        })
    }

    /// The question of Ring 2B about a file, or about a folder that holds only such files.
    fn runs_by_itself(&self, found: &CheckedPath) -> Option<Decision> {
        // Few names are such ones, and a command can have thousands. So the rules that say it are asked before all others.
        let is_one = |path: &CheckedPath| {
            let mut sets = self.engine.rules.iter();
            sets.any(|set| set.runs_by_itself(&path.relative))
        };
        let mut path = found.clone();
        if !is_one(&path) {
            path.relative.push_str("/x");
            if !is_one(&path) || !path.path.is_dir() {
                return None;
            }
        }
        let decision = self.engine.path_rule(&path, Access::Write)?;
        (decision.ring == Some(Ring::Ring2b)).then_some(decision)
    }

    fn look_at(&self, part: &Part, text: &str, changes: bool) -> Option<Decision> {
        let places = self.places(part, text)?;
        let all =
            places
                .iter()
                .filter_map(|place| match self.engine.guard.check(place, Access::Read) {
                    Ok(found) => {
                        let by_rule = self.engine.path_rule(&found, Access::Read);
                        let by_rule = by_rule.filter(|decision| decision.verdict != Verdict::Allow);
                        let by_ring = changes.then(|| self.runs_by_itself(&found)).flatten();
                        strictest(by_rule.into_iter().chain(by_ring))
                    }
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
}
