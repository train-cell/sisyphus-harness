//! What the rules about paths say to the sandbox. A rule judges the name that a request has, and a command reaches files that it does
//! not name. So the refusals go into the sandbox as patterns.

use super::{PathRule, RuleSet};
use crate::paths::Access;
use crate::rules::Verdict;

/// Where package managers unpack what others wrote. Nothing in it runs by itself in the project around it.
pub(super) const PACKAGES: [&str; 2] = ["**/node_modules/**", "**/site-packages/**"];

/// A pattern with its exceptions.
pub type Pattern = (String, Vec<String>);

impl RuleSet {
    /// The patterns of the files that nobody may read. `nobody_answers`: what a person would be asked about is closed too.
    #[must_use]
    pub fn unreadable(&self, nobody_answers: bool) -> Vec<Pattern> {
        let is_closed = |rule: &PathRule| {
            let is_question =
                rule.hit.verdict == Verdict::Ask && rule.access.contains(&Access::Read);
            rule.closes(Access::Read) || (nobody_answers && is_question)
        };
        self.patterns(is_closed, |rule| rule.unless.clone())
    }

    /// The patterns of the files that no command changes: what a rule refuses, and what only a person may answer because it runs by
    /// itself later. The second kind is open for a command that a person has said yes to for this reason (`with_yes`).
    ///
    /// A file that nobody may read is here too: under another name it could be read.
    #[must_use]
    pub fn unwritable(&self, with_yes: bool) -> Vec<Pattern> {
        let is_kept = |rule: &PathRule| {
            let is_ring_2b = rule.hit.ring_2b && rule.access.contains(&Access::Write);
            rule.closes(Access::Read) || rule.closes(Access::Write) || (is_ring_2b && !with_yes)
        };
        self.patterns(is_kept, PathRule::may_be_written)
    }

    /// True when a rule of Ring 2B is about writing this path. Another rule can be stricter.
    #[must_use]
    pub fn runs_by_itself(&self, relative: &str) -> bool {
        let mut rules = self.paths.iter().filter(|rule| rule.hit.ring_2b);
        rules.any(|rule| rule.fits(relative, Access::Write))
    }

    fn patterns(
        &self,
        is_meant: impl Fn(&PathRule) -> bool,
        unless: impl Fn(&PathRule) -> Vec<String>,
    ) -> Vec<Pattern> {
        let rules = self.paths.iter().filter(|rule| is_meant(rule));
        rules
            .flat_map(|rule| {
                let unless = unless(rule);
                rule.globs
                    .iter()
                    .map(move |glob| (glob.clone(), unless.clone()))
            })
            .collect()
    }
}

impl PathRule {
    fn closes(&self, access: Access) -> bool {
        self.hit.verdict == Verdict::Deny && self.access.contains(&access)
    }

    /// Where the rule does not hold for writing.
    pub(super) fn may_be_written(&self) -> Vec<String> {
        let packages = PACKAGES.iter().filter(|_| self.packages);
        let packages = packages.map(|place| (*place).to_owned());
        self.unless.iter().cloned().chain(packages).collect()
    }
}
