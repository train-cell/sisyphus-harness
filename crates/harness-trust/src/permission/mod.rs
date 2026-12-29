//! One question, one decision (plan §6.2): may this run do this, and who may answer when that is not clear.
//!
//! A request holds what will be done and nothing else. There is no place in it for a text from a page, a tool or a file, for a
//! mode, or for a wish of the caller, and a request with such a member is denied.

mod command;
mod engine;
mod harmless;
mod nested;
mod sandbox;
mod saved;
mod target;

pub use engine::Engine;
pub use saved::Saved;
pub use target::host_and_port;

use crate::error::{Code, Result, TrustError};
use crate::rules::{ServerCall, Verdict};
use harness_protocol::contracts_generated::organ_generated::{PermissionGrant, PermissionName};
use harness_protocol::contracts_generated::run_generated::{RunMode, TaskContract, ToolClass};
use saved::Touched;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The ring that an action reaches (plan §6.1). Ordinary work in a project has none.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
pub enum Ring {
    #[serde(rename = "ring_2b")]
    Ring2b,
    #[serde(rename = "ring_3")]
    Ring3,
    #[serde(rename = "ring_0")]
    Ring0,
}

/// Who can answer a question.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Answerer {
    /// The automatic review by another model, or a person.
    Review,
    Person,
}

/// The answer to a request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Decision {
    pub verdict: Verdict,
    /// For a person, in plain words.
    pub reason: String,
    /// The rule that decided. A name with `core:` is a fixed line of this crate.
    pub rule_id: String,
    pub ring: Option<Ring>,
    /// Who can answer. Only a question has it.
    pub answered_by: Option<Answerer>,
    /// The owner has written the rule that asks (`Hit::by_owner`).
    #[serde(skip)]
    pub(crate) by_owner: bool,
    /// The files of the project that the command starts, as they were judged. A yes is a yes to this content.
    #[serde(skip)]
    pub started: Vec<Started>,
    /// What it changes or throws away, for `with_saved`.
    #[serde(skip)]
    touched: Box<Touched>,
    /// What git has of the project. Only a question that a review may answer has it.
    #[serde(skip)]
    saved: Option<Box<Saved>>,
    /// A review has said yes, and no person.
    #[serde(skip)]
    by_review: bool,
}

/// A file of the project that runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Started {
    pub name: String,
    pub sha256: String,
}

impl Decision {
    pub(crate) fn allow(rule_id: &str, reason: &str) -> Self {
        Self {
            verdict: Verdict::Allow,
            reason: reason.to_owned(),
            rule_id: rule_id.to_owned(),
            ring: None,
            answered_by: None,
            by_owner: false,
            started: Vec::new(),
            touched: Box::default(),
            saved: None,
            by_review: false,
        }
    }

    pub(crate) fn ask(rule_id: &str, reason: &str) -> Self {
        Self {
            verdict: Verdict::Ask,
            answered_by: Some(Answerer::Review),
            ..Self::allow(rule_id, reason)
        }
    }

    /// A question for a person only.
    pub(crate) fn ask_person(rule_id: &str, reason: &str, ring: Option<Ring>) -> Self {
        Self {
            ring,
            answered_by: Some(Answerer::Person),
            ..Self::ask(rule_id, reason)
        }
    }

    pub(crate) fn deny(rule_id: &str, reason: &str) -> Self {
        Self {
            verdict: Verdict::Deny,
            ..Self::allow(rule_id, reason)
        }
    }

    /// The stricter of two decisions. This one stays when they are equal.
    pub(crate) fn stricter(self, other: Self) -> Self {
        let weight = |decision: &Self| {
            let Self {
                verdict,
                answered_by,
                ring,
                by_owner,
                ..
            } = *decision;
            (verdict, answered_by, ring, by_owner)
        };
        if weight(&other) > weight(&self) {
            other
        } else {
            self
        }
    }

    /// True when the automatic review may answer. It never may for Ring 3, for Ring 2B, or after a refusal.
    #[must_use]
    pub fn review_may_answer(&self) -> bool {
        self.verdict == Verdict::Ask && self.answered_by == Some(Answerer::Review)
    }

    /// The decision after an answer. An answer from someone who may not give it changes nothing, and nothing changes a
    /// refusal. The answer of a person must come from a checked approval (`approvals`).
    #[must_use]
    pub fn answered(self, by: Answerer, yes: bool) -> Self {
        if self.verdict != Verdict::Ask || self.answered_by > Some(by) {
            return self;
        }
        let verdict = if yes { Verdict::Allow } else { Verdict::Deny };
        Self {
            verdict,
            answered_by: None,
            by_review: by == Answerer::Review,
            ..self
        }
    }

    /// The decision after a hook spoke. A hook can only make it stricter. When it asks about an action of a ring, only a person can
    /// answer, also when a person has said yes to it before.
    #[must_use]
    pub fn narrowed(self, verdict: Verdict, hook: &str, reason: &str) -> Self {
        if verdict <= self.verdict {
            return self;
        }
        let ring = self.ring;
        let by_hook = match verdict {
            Verdict::Deny => Self::deny(hook, reason),
            _ if ring.is_some() => Self::ask_person(hook, reason, ring),
            _ => Self::ask(hook, reason),
        };
        Self { ring, ..by_hook }
    }

    /// The refusal as an error, for a caller that cannot go on without an allowance.
    pub fn into_result(self) -> Result<Self> {
        match self.verdict {
            Verdict::Allow => Ok(self),
            Verdict::Ask => Err(TrustError::new(Code::ApprovalRequired, self.reason)),
            Verdict::Deny if self.ring == Some(Ring::Ring0) => {
                Err(TrustError::new(Code::Ring0, self.reason))
            }
            Verdict::Deny => Err(TrustError::new(Code::Denied, self.reason)),
        }
    }
}

/// A command to judge.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum CommandLine {
    /// A program with its arguments. No shell reads them.
    Argv(Vec<String>),
    /// A text that a shell will run.
    Shell(String),
}

/// What a tool wants to do.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub permission: PermissionName,
    pub tool_class: ToolClass,
    /// For `fs_read` and `fs_write`: every path of the action.
    #[serde(default)]
    pub paths: Vec<String>,
    /// For `process_exec`. A command for a container or another computer has its place as `target`, and it is a program with its words: no
    /// shell reads them.
    #[serde(default)]
    pub command: Option<CommandLine>,
    /// Where the command starts, in the project or in the folder of its place.
    #[serde(default)]
    pub folder: Option<String>,
    /// For everything else: the host, the alias of a provider, the channel, the project of a note, the place of a command. A command of the class
    /// `mcp` can have the name of its server here: then its program gets keys, and the kernel asks and starts it itself.
    #[serde(default)]
    pub target: Option<String>,
    /// For a call of a tool of a server. What stands beside it is how the server is started or reached, and a request for that has no call.
    #[serde(default)]
    pub tool: Option<ServerCall>,
    /// Whether the file of the owner names this server, in this way. Only the kernel can say it, and no request does. A server of a project can
    /// have the same name, and no rule allows its calls.
    #[serde(skip)]
    pub is_of_owner: bool,
}

impl Request {
    /// Reads a request. A name that is not known, a member too many and a member that is missing are refused.
    pub fn parse(value: &Value) -> Result<Self> {
        let unknown = || {
            TrustError::new(
                Code::Denied,
                "the request has a name or a member that is not known",
            )
        };
        let request = Self::deserialize(value).map_err(|_| unknown())?;
        let is_file = matches!(
            request.permission,
            PermissionName::FsRead | PermissionName::FsWrite
        );
        let is_command = request.permission == PermissionName::ProcessExec;
        let is_of_server = request.tool_class == ToolClass::Mcp;
        let has_place = matches!(
            request.permission,
            PermissionName::ContainerRun | PermissionName::RemoteShell
        ) && matches!(request.command, Some(CommandLine::Argv(_)));
        let fits = is_file != request.paths.is_empty()
            && (is_command || has_place) == request.command.is_some()
            && (is_command || has_place || request.folder.is_none())
            && !(request.target.is_some() && (is_file || is_command && !is_of_server))
            && request.tool.as_ref().is_none_or(|call| {
                let is_named = |target: &String| !is_command || *target == call.server;
                let is_reached = request.permission == PermissionName::NetworkConnect;
                is_of_server
                    && (is_command || is_reached)
                    && request.target.as_ref().is_none_or(is_named)
            });
        if fits { Ok(request) } else { Err(unknown()) }
    }
}

/// What the contract of a run gives it. The kernel fills this in from its own records and never from a request.
#[derive(Debug, Clone, PartialEq)]
pub struct RunRights {
    pub mode: RunMode,
    pub tool_classes: Vec<ToolClass>,
    /// What the run may change. Everything else is read-only.
    pub editable_scope: Vec<String>,
    /// The permissions in the manifest of the organ that asks, or nothing for a tool of the harness itself.
    pub organ: Option<Vec<PermissionGrant>>,
}

impl RunRights {
    #[must_use]
    pub fn of(contract: &TaskContract) -> Self {
        Self {
            mode: contract.mode,
            tool_classes: contract.tool_classes.clone(),
            editable_scope: contract
                .editable_scope
                .iter()
                .map(|scope| scope.0.clone())
                .collect(),
            organ: None,
        }
    }

    /// The same run, when an organ asks: only what its manifest names is left.
    #[must_use]
    pub fn for_organ(mut self, grants: Vec<PermissionGrant>) -> Self {
        self.organ = Some(grants);
        self
    }
}
