//! What a command does, step by step, for whoever has to know whether a later command is the same one in other words (`Step::is_like`).

use super::Judge;
use crate::paths::Access;
use crate::permission::harmless::DEVICES;
use crate::rules::command::{Part, Script};
use crate::rules::{Verdict, act, makes};
use crate::text::fold;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};

/// One step of a command, with the places that it names as they are in the project.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Step {
    program: String,
    kind: String,
    names: BTreeSet<String>,
}

impl Step {
    /// Whether both do the same kind of thing to the same thing. A step that names nothing is about everything. A person who has said no is
    /// asked once too often rather than once too seldom, so options do not count.
    #[must_use]
    pub fn is_like(&self, other: &Self) -> bool {
        let is_about_everything = self.names.is_empty() || other.names.is_empty();
        let shares_a_name = !self.names.is_disjoint(&other.names);
        self.kind == other.kind && (is_about_everything || shares_a_name)
            || self.program == other.program && shares_a_name
    }
}

/// `a/./b/../c` is `a/c`, as long as nobody asks a disk.
fn tidy(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|last| *last != "..") => drop(parts.pop()),
            part => parts.push(part),
        }
    }
    parts.join("/")
}

impl Judge<'_> {
    /// The steps that no rule allows by itself, each of them once.
    pub(super) fn steps_of(&self, script: &Script) -> Vec<Step> {
        let mut steps = BTreeSet::new();
        // The parts of a nested command repeat its words, and each place is looked at once.
        let mut known = HashMap::new();
        for part in script.parts.iter().filter(|part| !part.wrapper) {
            let is_allowed = self
                .hit(part)
                .is_some_and(|hit| hit.verdict == Verdict::Allow);
            let written = part.files.iter().filter(|(access, word)| {
                *access == Access::Write && !DEVICES.contains(&word.text.as_str())
            });
            let written: Vec<String> = written.map(|(_, word)| word.text.clone()).collect();
            let own = act(part).filter(|_| !is_allowed);
            let all = own
                .into_iter()
                .chain((!written.is_empty()).then(|| makes(written)));
            for act in all {
                let mut names = BTreeSet::new();
                let words: BTreeSet<String> = act.names.into_iter().collect();
                for word in words {
                    let key = (part.folders.clone(), word);
                    let found = known
                        .entry(key)
                        .or_insert_with_key(|(_, word)| self.names_of(part, word));
                    names.extend(found.iter().cloned());
                }
                steps.insert(Step {
                    program: act.program,
                    kind: act.kind,
                    names,
                });
            }
        }
        steps.into_iter().collect()
    }

    /// The name as it is written and as the disk has it, both from the top of the project.
    fn names_of(&self, part: &Part, name: &str) -> Vec<String> {
        let root = self.engine.guard.root().to_string_lossy();
        let places = self.places(part, name).unwrap_or_default();
        let mut names = Vec::new();
        for place in places {
            let written = tidy(&place.to_string_lossy());
            let below = written.strip_prefix(root.trim_start_matches('/'));
            names.push(fold(below.unwrap_or(&written).trim_start_matches('/')));
            // Without a limit of its own: a yes is bound to these names, so they do not depend on how fast the disk is. The judge has looked at
            // each of them, and a command that has too many is refused.
            let found = self.engine.guard.check(&place, Access::Read);
            names.extend(found.map(|found| fold(found.relative.trim_start_matches("./"))));
        }
        if names.is_empty() {
            names.push(fold(name));
        }
        names
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_steps_are_compared_by_what_they_do_and_to_what() {
        let step = |program: &str, kind: &str, names: &[&str]| Step {
            program: program.to_owned(),
            kind: kind.to_owned(),
            names: names.iter().map(|name| (*name).to_owned()).collect(),
        };
        let script = step("npm", "script", &["build"]);
        for same in [
            step("yarn", "script", &["build", "lint"]),
            step("npm", "npm", &["run", "build"]),
            step("npm", "script", &[]),
        ] {
            assert!(script.is_like(&same) && same.is_like(&script), "{same:?}");
        }
        for other in [
            step("npm", "script", &["lint"]),
            step("make", "make", &["build"]),
            step("npm", "npm", &[]),
        ] {
            assert!(
                !script.is_like(&other) && !other.is_like(&script),
                "{other:?}"
            );
        }
        assert_eq!(tidy("/a//b/./../c/"), "a/c");
        assert_eq!(tidy("../../a/.."), "../..");
    }
}
