//! The order of the lines: the class of the tool, the contract, the manifest of an organ, the mode, the paths, the rules.

use super::target::{class_may, covers_path, host_and_port, scopes};
use super::{Decision, Request, Ring, RunRights};
use crate::error::{Code, Result, TrustError};
use crate::paths::{Access, CheckedPath, PathGuard};
use crate::rules::{Hit, Pattern, RuleSet, ServerCall, Verdict};
use harness_protocol::canonical::canonical_sha256;
use harness_protocol::contracts_generated::organ_generated::{PermissionGrant, PermissionName};
use harness_protocol::contracts_generated::run_generated::RunMode;
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;

pub(super) const UNKNOWN: &str = "core:unknown";
pub(super) const PLAN: &str = "core:plan";
const PLAN_WHY: &str = "this run only plans and changes nothing";
/// The scope of every program and every target, in the row of a scheduled job.
pub(super) const EVERY: &str = "*";

/// Before a change the runtime keeps a file up to this size (`MAX_KEPT_BYTES` in `packages/runtime/src/interaction/files.ts`). No undo brings a larger one back.
const MOST_KEPT: u64 = 16 << 20;

/// Decides for one run in one project.
#[derive(Debug, Clone)]
pub struct Engine {
    /// It holds the folder of the project open, so a copy of the engine shares it.
    pub(super) guard: Arc<PathGuard>,
    pub(super) rules: Vec<RuleSet>,
    pub(super) rights: RunRights,
    /// The permissions in the row of each scheduled job for which the run works. Every row has to cover what is asked.
    pub(super) jobs: Vec<Vec<PermissionGrant>>,
    policy_version: String,
}

impl Engine {
    /// The rules come from the product and from the user. A file inside the project is data and cannot give rights, so
    /// rules from there are refused.
    pub fn new(guard: PathGuard, rules: Vec<RuleSet>, rights: RunRights) -> Result<Self> {
        if rules
            .iter()
            .filter_map(RuleSet::file)
            .any(|file| file.starts_with(guard.root()))
        {
            return Err(TrustError::new(
                Code::RulesInvalid,
                "a rule file inside the project has no say",
            ));
        }
        let texts: Vec<&str> = rules.iter().map(RuleSet::text).collect();
        let digest = canonical_sha256(&serde_json::json!(texts));
        let base = rules.first().map_or("0.0.0", RuleSet::policy_version);
        let base = base.split('-').next().unwrap_or(base);
        let digest: String = digest.chars().take(16).collect();
        Ok(Self {
            guard: Arc::new(guard),
            policy_version: format!("{base}-r{digest}"),
            rules,
            rights,
            jobs: Vec::new(),
        })
    }

    /// The version of the rules with a digest of their text, for approvals: other rules are another policy.
    #[must_use]
    pub fn policy_version(&self) -> &str {
        &self.policy_version
    }

    #[must_use]
    pub fn guard(&self) -> &PathGuard {
        &self.guard
    }

    /// Whom a rule would ask is not there, so a question is a refusal.
    fn nobody_answers(&self) -> bool {
        self.rights.mode == RunMode::SandboxEval
    }

    /// The files that no rule set lets anyone read, for the sandbox: patterns with their exceptions. While an organ works nobody is asked,
    /// so what a rule would ask about is closed for it too.
    #[must_use]
    pub fn unreadable(&self) -> Vec<Pattern> {
        let nobody_answers = self.nobody_answers() || self.rights.organ.is_some();
        let closed = |set: &RuleSet| set.unreadable(nobody_answers);
        self.rules.iter().flat_map(closed).collect()
    }

    /// The files that no command changes, for the sandbox (`RuleSet::unwritable`).
    #[must_use]
    pub fn unwritable(&self, with_yes: bool) -> Vec<Pattern> {
        let sets = self.rules.iter();
        sets.flat_map(|set| set.unwritable(with_yes)).collect()
    }

    /// Decides about a request as it came in. What is not known is denied.
    #[must_use]
    pub fn check_value(&self, request: &Value) -> Decision {
        match Request::parse(request) {
            Ok(request) => self.check(&request),
            Err(error) => Decision::deny(UNKNOWN, error.message()),
        }
    }

    /// The same rules for an organ that works in the run: only what its manifest names is left.
    #[must_use]
    pub fn for_organ(mut self, grants: Vec<PermissionGrant>) -> Self {
        self.rights = self.rights.for_organ(grants);
        self
    }

    /// The same rules for a run of a scheduled job: nobody sat there when it began, so it does at most what the row of the job names. In such
    /// a row a dot is the whole project, and a star is every program and every target.
    #[must_use]
    pub fn for_job(mut self, grants: Vec<PermissionGrant>) -> Self {
        self.jobs.push(grants);
        self
    }

    /// Whether every job above this run names the permission, with scopes that cover what is asked. True for a run of a person.
    pub(super) fn job_has(
        &self,
        permission: PermissionName,
        covers: impl Fn(&[String]) -> bool,
    ) -> bool {
        self.jobs
            .iter()
            .all(|grants| scopes(grants, permission).is_some_and(|scopes| covers(&scopes)))
    }

    /// Decides again after a hook changed the arguments. A refusal of the first form stays.
    #[must_use]
    pub fn check_changed(&self, first: &Decision, changed: &Request) -> Decision {
        if first.verdict == Verdict::Deny {
            return first.clone();
        }
        self.check(changed)
    }

    #[must_use]
    pub fn check(&self, request: &Request) -> Decision {
        let decision = self.judge(request);
        if decision.verdict == Verdict::Ask && self.nobody_answers() {
            return Decision {
                ring: decision.ring,
                ..Decision::deny(
                    &decision.rule_id,
                    "nobody can answer a question in an evaluation",
                )
            };
        }
        decision
    }

    fn judge(&self, request: &Request) -> Decision {
        let way = self.judge_way(request);
        match &request.tool {
            Some(call) if way.verdict != Verdict::Deny => {
                self.judge_call(call, request.is_of_owner, way)
            }
            _ => way,
        }
    }

    /// A call of a tool of a server. `way` is what the rules say about the server itself.
    fn judge_call(&self, call: &ServerCall, is_of_owner: bool, way: Decision) -> Decision {
        let sets = self.rules.iter();
        let Some(hit) = crate::rules::strictest(sets.filter_map(|set| set.judge_tool(call))) else {
            return way;
        };
        if hit.verdict != Verdict::Allow {
            return way.stricter(by_hit(hit));
        }
        // It speaks for the value of a call. It takes no question away that a rule asks about the server, or that only a person answers.
        if !is_of_owner || way.by_owner || !way.review_may_answer() {
            return way;
        }
        match self.rights.mode {
            RunMode::AcceptEdits | RunMode::Worktree => by_hit(hit),
            RunMode::Ask => Decision::ask(
                "core:mode",
                "this run asks before each call that can change something",
            ),
            // A plan changes nothing, and an evaluation reaches nobody.
            RunMode::Plan | RunMode::SandboxEval => way,
        }
    }

    /// What is asked for, without a look at the call of a tool in it.
    fn judge_way(&self, request: &Request) -> Decision {
        let permission = request.permission;
        if !class_may(request.tool_class, permission) {
            return Decision::deny(
                "core:tool-class",
                "a tool of this class has no such permission",
            );
        }
        if !self.rights.tool_classes.contains(&request.tool_class) {
            return Decision::deny(
                "core:contract",
                "the contract of this run does not have this class of tools",
            );
        }
        if !self.job_has(permission, |_| true) {
            return outside_job("the scheduled job of this run does not have this permission");
        }
        let granted = match &self.rights.organ {
            None => None,
            Some(grants) => match scopes(grants, permission) {
                None => {
                    return Decision::deny(
                        "core:manifest",
                        "the manifest of the organ does not name this permission",
                    );
                }
                Some(scopes) => Some(scopes),
            },
        };
        match permission {
            PermissionName::FsRead | PermissionName::FsWrite => {
                let access = if permission == PermissionName::FsRead {
                    Access::Read
                } else {
                    Access::Write
                };
                let all = request
                    .paths
                    .iter()
                    .map(|path| self.judge_path(Path::new(path), access, granted.as_deref()));
                strictest(all)
                    .unwrap_or_else(|| Decision::deny(UNKNOWN, "the request names no path"))
            }
            PermissionName::ProcessExec => match &request.command {
                Some(command) => super::command::judge(self, command, request, granted.as_deref()),
                None => Decision::deny(UNKNOWN, "the request names no command"),
            },
            other => self.judge_target(other, request.target.as_deref(), granted.as_deref()),
        }
    }

    /// One path, for a file tool or a redirection.
    pub(super) fn judge_path(
        &self,
        path: &Path,
        access: Access,
        granted: Option<&[String]>,
    ) -> Decision {
        let found = match self.guard.check(path, access) {
            Ok(found) => found,
            Err(error) => return refused(&error),
        };
        if granted.is_some_and(|scopes| !covers_path(scopes, &found.relative)) {
            return Decision::deny(
                "core:manifest",
                "the manifest of the organ does not name this place",
            );
        }
        let permission = match access {
            Access::Read => PermissionName::FsRead,
            Access::Write => PermissionName::FsWrite,
        };
        if !self.job_has(permission, |scopes| covers_path(scopes, &found.relative)) {
            return outside_job("the scheduled job of this run does not name this place");
        }
        let by_rule = self.path_rule(&found, access);
        if access == Access::Read {
            return by_rule.unwrap_or_else(|| {
                Decision::allow("core:read", "reading in the project is allowed")
            });
        }
        if self.rights.mode == RunMode::Plan {
            return Decision::deny(PLAN, PLAN_WHY);
        }
        if !covers_path(&self.rights.editable_scope, &found.relative) {
            return Decision::deny(
                "core:scope",
                "the contract of this run does not let it change this place",
            );
        }
        by_rule.unwrap_or_else(|| match self.rights.mode {
            // The other modes that ask nobody work in a copy of the project.
            RunMode::AcceptEdits if is_too_large_to_keep(&found.path) => Decision::ask_person(
                "core:not-kept",
                "the file is larger than 16 MiB, so no undo would bring it back",
                None,
            ),
            RunMode::Worktree | RunMode::AcceptEdits | RunMode::SandboxEval => {
                Decision::allow("core:write", "the contract lets this run change this place")
            }
            RunMode::Ask | RunMode::Plan => {
                Decision::ask("core:mode", "this run asks before each change")
            }
        })
    }

    /// What the rules say about a path that the guard has found.
    pub(super) fn path_rule(&self, found: &CheckedPath, access: Access) -> Option<Decision> {
        let sets = self.rules.iter();
        crate::rules::strictest(sets.filter_map(|set| set.judge_path(&found.relative, access)))
            .map(by_hit)
    }

    fn judge_target(
        &self,
        permission: PermissionName,
        target: Option<&str>,
        granted: Option<&[String]>,
    ) -> Decision {
        use PermissionName as P;
        if permission == P::NetworkConnect && target.and_then(host_and_port).is_none() {
            return Decision::deny(UNKNOWN, "the request names no host");
        }
        let needs_target = matches!(
            permission,
            P::SecretUse | P::GatewaySend | P::CronRegister | P::ContainerRun | P::RemoteShell
        );
        if needs_target && target.is_none_or(|target| target.trim().is_empty()) {
            return Decision::deny(UNKNOWN, "the request names no target");
        }
        let is_covered = |scopes: &[String]| {
            target.is_some_and(|target| match permission {
                P::NetworkConnect => scopes
                    .iter()
                    .any(|scope| host_and_port(scope) == host_and_port(target)),
                _ => scopes.iter().any(|scope| scope == target),
            })
        };
        if granted.is_some_and(|scopes| !is_covered(scopes)) {
            return Decision::deny(
                "core:manifest",
                "the manifest of the organ does not name this target",
            );
        }
        let is_of_job =
            |scopes: &[String]| scopes.iter().any(|scope| scope == EVERY) || is_covered(scopes);
        if !self.job_has(permission, is_of_job) {
            return outside_job("the scheduled job of this run does not name this target");
        }
        let changes = matches!(
            permission,
            P::MemoryWrite | P::GatewaySend | P::CronRegister | P::ContainerRun | P::RemoteShell
        );
        if changes && self.rights.mode == RunMode::Plan {
            return Decision::deny(PLAN, PLAN_WHY);
        }
        let person = |ring, reason: &str| Decision::ask_person("core:person", reason, ring);
        match permission {
            P::SecretUse => person(Some(Ring::Ring3), "it uses stored credentials"),
            P::GatewaySend => person(Some(Ring::Ring3), "it sends a message"),
            P::RemoteShell => person(Some(Ring::Ring3), "it reaches another machine"),
            P::CronRegister => person(Some(Ring::Ring2b), "it will run by itself later"),
            P::ContainerRun => person(None, "a container is outside the sandbox"),
            P::ScreenCapture => person(None, "it sees everything on the screen"),
            P::MicrophoneRecord => person(None, "it hears everything in the room"),
            P::NetworkConnect => Decision::ask("core:network", "it reaches another machine"),
            P::BrowserControl => Decision::ask("core:browser", "it controls a browser"),
            P::MemoryWrite if self.rights.mode == RunMode::Ask => {
                Decision::ask("core:mode", "this run asks before each change")
            }
            P::MemoryRead
            | P::MemoryWrite
            | P::SessionRead
            | P::LedgerRead
            | P::UiPanel
            | P::ModelCall => Decision::allow(
                "core:own-data",
                "it stays in the harness, which has its own limits for it",
            ),
            // These have paths or a command and never come here.
            P::FsRead | P::FsWrite | P::ProcessExec => {
                Decision::deny(UNKNOWN, "the request does not fit its permission")
            }
        }
    }

    pub(super) fn plan_refusal() -> Decision {
        Decision::deny(PLAN, PLAN_WHY)
    }
}

fn is_too_large_to_keep(path: &Path) -> bool {
    // One that is not there, or that nobody can look at, has nothing to lose here: the write itself says what is wrong.
    path.metadata()
        .is_ok_and(|found| found.is_file() && found.len() > MOST_KEPT)
}

/// Nobody can answer this one: the owner said yes to the job as its row stands, and only another job has other rights.
pub(super) fn outside_job(reason: &str) -> Decision {
    Decision::deny("core:job", reason)
}

/// The refusal of the guard as a decision.
pub(super) fn refused(error: &TrustError) -> Decision {
    let decision = Decision::deny("core:path", error.message());
    let ring = (error.code() == Code::Ring0).then_some(Ring::Ring0);
    Decision { ring, ..decision }
}

pub(super) fn by_hit(hit: Hit) -> Decision {
    match hit.verdict {
        Verdict::Allow => Decision::allow(&hit.rule_id, &hit.reason),
        Verdict::Ask if hit.ring_2b => {
            Decision::ask_person(&hit.rule_id, &hit.reason, Some(Ring::Ring2b))
        }
        Verdict::Ask => Decision {
            by_owner: hit.by_owner,
            ..Decision::ask(&hit.rule_id, &hit.reason)
        },
        Verdict::Deny => Decision::deny(&hit.rule_id, &hit.reason),
    }
}

pub(super) fn strictest(all: impl Iterator<Item = Decision>) -> Option<Decision> {
    all.reduce(Decision::stricter)
}
