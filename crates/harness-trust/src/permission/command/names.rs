//! The files that the words of a command name.

use super::{Judge, Touch, Use};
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

/// Whether `grep` reads the word after this one as its value, for sure or perhaps: `-e`, `-rne` and `--regexp`.
fn takes_value(option: &str) -> bool {
    let is_long = option.starts_with("--");
    let has_letter = option.ends_with(['e', 'f', 'm', 'A', 'B', 'C', 'd', 'D']);
    option.starts_with('-') && !option.contains('=') && (is_long || has_letter)
}

impl Judge<'_> {
    /// The places that the arguments name.
    pub(super) fn arguments(&self, part: &Part, name: &str) -> Option<Decision> {
        let found = self.arguments_as(part, name, self.touch(part))?;
        // A run that only plans asks nobody about a file that only a person changes.
        let is_question = found.verdict == Verdict::Ask && found.ring.is_some();
        Some(if is_question && self.plans() {
            Engine::plan_refusal()
        } else {
            found
        })
    }

    fn arguments_as(&self, part: &Part, name: &str, touch: Touch) -> Option<Decision> {
        let patterns = PATTERNS
            .iter()
            .find(|(program, _)| *program == name)
            .map_or(&[][..], |(_, options)| options);
        let mut before = "";
        // Whether the word before is an option itself: in `-e --include .env` and behind `--` it is a word of `grep`, and `.env` is a file.
        let (mut is_option, mut ended) = (true, false);
        // A program of the project is a file too. Whether it may start is not decided here.
        let own = part.words.first().filter(|word| word.text.contains('/'));
        let own = own.and_then(|word| self.named(part, &word.text, touch));
        let own = own.filter(|found| found.verdict == Verdict::Ask && found.ring.is_some());
        let mut all: Vec<Decision> = own.into_iter().collect();
        for word in &part.words[1..] {
            let text = word.text.as_str();
            let option = text.split('=').next().unwrap_or(text);
            // The shell can write many names in the place of one word, and only the first of them belongs to the option.
            let is_value = patterns.contains(&before) && is_option && word.fixed;
            let is_pattern = is_value || (text.contains('=') && patterns.contains(&option));
            is_option = name == "find" || !(ended || takes_value(before));
            ended |= text == "--";
            before = text;
            if is_pattern {
                continue;
            }
            if word.home {
                all.push(self.outside("it names a place outside the project"));
            }
            // What a pattern says of its place is judged like a name: `/etc/*.conf` is outside, and `a/*.pem` is a key.
            let is_said = word.fixed || !text.contains(['$', '`']);
            if !is_said || word.home {
                continue;
            }
            all.extend(self.named(part, text, touch));
            if !word.fixed && touch == Touch::Reads {
                all.extend(self.meant(part, text));
            }
            // `--file=x`, `-fx` and `-rnfx`
            if let Some((_, value)) = text.split_once('=') {
                all.extend(self.named(part, value, touch));
            }
            if let Some(value) = text.strip_prefix('-').filter(|rest| !rest.starts_with('-')) {
                let starts = value.char_indices().skip(1).take(MAX_JOINED);
                all.extend(starts.filter_map(|(at, _)| self.named(part, &value[at..], touch)));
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
                    self.named(part, file, Touch::Reads),
                    self.named(part, &format!("{root}/{file}"), Touch::Reads),
                ]
            });
        strictest(all.flatten())
    }

    /// What is to say about a word that may be a path. Nothing when it is a harmless place or no path at all. A file that needs a person
    /// before it changes is a question when the command may change it (`touch`): the sandbox opens it only after that yes.
    pub(super) fn named(&self, part: &Part, text: &str, touch: Touch) -> Option<Decision> {
        // `docs://a` is a file when there is a folder `docs:`.
        let is_address = text.split_once("://").is_some_and(|(first, _)| {
            let places = self.places(part, &format!("{first}:"));
            let mut places = places.into_iter().flatten();
            !places.any(|place| place.symlink_metadata().is_ok())
        });
        if text.is_empty() || is_address || is_harmless_place(text, self.engine.guard.root()) {
            return None;
        }
        self.once(Use::Name(touch), part, text, || {
            self.look_at(part, text, touch)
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

    /// The question about a file that only a person changes, or about a folder that holds one. The top of a project is not meant: a command
    /// that names it works on the files in it, and the sandbox keeps these closed.
    fn is_ring_0(&self, found: &CheckedPath) -> Option<Decision> {
        if !self.reviewed || found.relative == "." {
            return None;
        }
        let error = self.engine.guard.check(&found.path, Access::Write).err()?;
        let why = "it names a file that only a person changes (Ring 0)";
        (error.code() == Code::Ring0)
            .then(|| Decision::ask_person("core:ring-0", why, Some(Ring::Ring0)))
    }

    pub(super) fn look_at(&self, part: &Part, text: &str, touch: Touch) -> Option<Decision> {
        let places = self.places(part, text)?;
        let all =
            places
                .iter()
                .filter_map(|place| match self.engine.guard.check(place, Access::Read) {
                    Ok(found) => {
                        let by_rule = self.engine.path_rule(&found, Access::Read);
                        let by_rule = by_rule.filter(|decision| decision.verdict != Verdict::Allow);
                        let by_ring = (touch != Touch::Reads)
                            .then(|| self.runs_by_itself(&found))
                            .flatten();
                        let by_ring_0 = (touch == Touch::Changes)
                            .then(|| self.is_ring_0(&found))
                            .flatten();
                        strictest(by_rule.into_iter().chain(by_ring).chain(by_ring_0))
                    }
                    Err(error) => match error.code() {
                        Code::PathProtected | Code::Ring0 | Code::PathHardLink => {
                            Some(refused(&error))
                        }
                        Code::PathOutside => {
                            Some(self.outside("it names a place outside the project"))
                        }
                        // It is no name of a file here, so the program cannot open it. One that is there all the same has a name that nobody
                        // can read here, with the end of a line in it for example.
                        _ => place.symlink_metadata().is_ok().then(|| {
                            self.person(
                                "a file that it means has signs in its name that are no letters",
                            )
                        }),
                    },
                });
        strictest(all)
    }
}
