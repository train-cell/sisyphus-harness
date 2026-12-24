//! What a command may reach in the sandbox, taken from the same rights that the engine decides with. The rules judge the text
//! of a command; what its programs really change is held here.

use super::target::{covers_path, scopes};
use super::{CommandLine, Decision, Engine, Request, Ring};
use crate::error::{Code, Result, TrustError};
use crate::rules::{FROZEN, Verdict};
use crate::sandbox::SandboxSpec;
use harness_protocol::contracts_generated::organ_generated::PermissionName;
use harness_protocol::contracts_generated::run_generated::RunMode;
use std::path::{Component, Path, PathBuf};

impl Engine {
    /// The sandbox for a command that this engine has judged. `decision` is the last word about it, after a hook and an
    /// answer; without a yes there are no settings. The command is taken from the request, so what was judged is what runs.
    ///
    /// The run can change the places of `editable_scope` and nothing else in the project. In mode `plan` it changes nothing,
    /// and in mode `ask` only a command that somebody was asked about does. A command whose rules all say that it reads changes nothing
    /// in any mode. Build tools write to `results`, which the caller
    /// sets to a folder outside the project.
    ///
    /// What a rule refuses to write and what only a person may answer as Ring 2B stays as it is, whatever the command does. A command that
    /// was a question of Ring 2B itself, and got its yes, may change the second kind.
    ///
    /// When a review has said yes and no person, the plan is tighter: what git does not have stays as it is (`Saved`), and so does whatever is
    /// started later (`FROZEN`).
    pub fn sandbox_spec(&self, request: &Request, decision: Decision) -> Result<SandboxSpec> {
        let own = self.check(request);
        let was_asked = own.verdict == Verdict::Ask;
        // Only a person can have answered this (`Decision::answered`).
        let was_about_ring_2b = was_asked && own.ring == Some(Ring::Ring2b);
        if own.verdict == Verdict::Deny {
            own.into_result()?;
        }
        let decision = decision.into_result()?;
        let argv = match &request.command {
            Some(CommandLine::Argv(argv)) => argv.clone(),
            Some(CommandLine::Shell(text)) => {
                vec!["/bin/sh".to_owned(), "-c".to_owned(), text.clone()]
            }
            None => {
                return Err(TrustError::new(
                    Code::InvalidInput,
                    "the request names no command",
                ));
            }
        };
        let folder = request.folder.as_deref().unwrap_or(".");
        let mut spec = self.reader_spec(argv, folder);
        let may_change = match self.rights.mode {
            RunMode::Plan => false,
            RunMode::Ask => was_asked,
            RunMode::Worktree | RunMode::AcceptEdits | RunMode::SandboxEval => {
                was_asked || !self.only_reads(request)
            }
        };
        if may_change {
            spec.writable = self.places(&self.rights.editable_scope, PermissionName::FsWrite);
        }
        spec.protected = self.guard.read_only_places();
        spec.unwritable = self.unwritable(was_about_ring_2b);
        if decision.by_review {
            let saved = decision.saved.ok_or_else(|| {
                let why = "a review has said yes, and nobody has asked git what would be lost";
                TrustError::new(Code::ApprovalRequired, why)
            })?;
            spec.unsaved = saved.unsaved().to_vec();
            spec.frozen = FROZEN.to_vec();
        }
        Ok(spec)
    }

    /// The sandbox for a program that this run did not choose and that only answers questions about its project: the code program of the
    /// harness, or a language server that the owner has set up. It reads what the run may read, in any mode, and changes nothing.
    #[must_use]
    pub fn reader_spec(&self, argv: Vec<String>, folder: &str) -> SandboxSpec {
        let mut spec = SandboxSpec::new(argv, &self.guard.root().join(folder));
        let everything = [".".to_owned()];
        spec.project = self.places(&everything, PermissionName::FsRead);
        spec.hidden = self.guard.hidden_places();
        spec.unreadable = self.unreadable();
        spec
    }

    /// True when a run that only plans could use this command too: every part of it is allowed as one that reads, and no redirection
    /// writes a file.
    fn only_reads(&self, request: &Request) -> bool {
        let mut planning = self.clone();
        planning.rights.mode = RunMode::Plan;
        planning.check(request).verdict == Verdict::Allow
    }

    /// The real places behind the names of a scope, as far as the manifest of an organ has them too. A name counts only when
    /// the engine would find a file under it: a link, another spelling or a name outside the project opens nothing.
    fn places(&self, names: &[String], permission: PermissionName) -> Vec<PathBuf> {
        let narrower = self
            .rights
            .organ
            .as_ref()
            .map(|grants| scopes(grants, permission).unwrap_or_default());
        let mut found: Vec<PathBuf> = match narrower {
            None => names
                .iter()
                .filter_map(|name| real_place(self.guard.root(), name))
                .collect(),
            // Of two places where one holds the other, the smaller one is in both.
            Some(granted) => {
                let within = |inner: &[String], outer: &[String]| -> Vec<PathBuf> {
                    let is_in = |name: &&String| covers_path(outer, name.trim_end_matches('/'));
                    inner
                        .iter()
                        .filter(is_in)
                        .filter_map(|name| real_place(self.guard.root(), name))
                        .collect()
                };
                let mut both = within(names, &granted);
                both.extend(within(&granted, names));
                both
            }
        };
        found.sort();
        found.dedup();
        found
    }
}

/// The real path of a place in the project. Its last name may be missing, and then it can be made.
fn real_place(root: &Path, name: &str) -> Option<PathBuf> {
    if name == "." {
        return Some(root.to_path_buf());
    }
    let relative = Path::new(name);
    if name.is_empty()
        || !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return None;
    }
    let path = root.join(relative);
    let real = if path.symlink_metadata().is_ok() {
        path.canonicalize().ok()?
    } else {
        path.parent()?.canonicalize().ok()?.join(path.file_name()?)
    };
    let found = real.strip_prefix(root).ok()?.to_str()?;
    covers_path(&[name.to_owned()], found).then_some(real)
}
