//! What a person is asked, and who answers.

use crate::error::{Code, Result, TrustError};
use crate::permission::{Answerer, Ring};
use harness_protocol::canonical::canonical_sha256;
use harness_protocol::contracts_generated::eval_generated::{
    ApprovalKind, ApprovalRecord, ApprovalScope,
};
use harness_protocol::contracts_generated::rpc_generated::{
    Id, Principal, PrincipalKind, SemVer, Sha256,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::ops::Deref;

/// The scope of a question about a change of the harness itself (decision D67). Its kind is `worktree_merge`: something that was made and
/// judged apart becomes the version that is used.
pub const CHANGE: &str = "harness_change";
/// The scope of a question about a job that a run proposes (plan H9).
pub const JOB: &str = "cron_proposal";

/// The exact action, with everything that an approval binds. The caller fills it in from its own records twice: when it asks,
/// and again right before the action.
#[derive(Debug, Clone, PartialEq)]
pub struct Action {
    pub session_id: Id,
    pub project_id: Id,
    pub run_id: Option<Id>,
    pub kind: ApprovalKind,
    /// The ring that it reaches, as the rules say at this moment (`Decision::ring`).
    pub ring: Option<Ring>,
    /// For the person, in plain words. It comes from the kernel, not from the model that wants the action.
    pub summary: String,
    pub payload: Map<String, Value>,
    /// Who may answer.
    pub principal: Id,
    /// The pairing of a device or a channel, when the answer comes from one.
    pub grant_id: Option<Id>,
    pub target: String,
    pub scopes: Vec<ApprovalScope>,
    pub policy_version: SemVer,
    pub base_revision: Option<String>,
    pub eval_receipt_sha256: Option<Sha256>,
    pub critic_receipt_sha256: Option<Sha256>,
    /// Who asks.
    pub issuer: Principal,
}

/// Who answers, as the connection has proved it. What a message says about its sender does not count.
#[derive(Debug, Clone, PartialEq)]
pub struct Decider {
    pub principal: Principal,
    pub grant_id: Option<Id>,
}

/// The automatic review that said yes instead of a person (plan §6.2): the model that read the action, and its reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Review {
    pub model: String,
    pub reason: String,
}

/// What an approval binds beside the members of its contract. The seal covers it like the rest.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Bound {
    /// The paired devices that act for the owner, as they were when the question was asked, in order. Nobody can join them later.
    pub owner_devices: Vec<Id>,
    /// Who gave the answer.
    pub answered_by: Option<Principal>,
    /// The review that gave it, when no person did. A record from before there were any has the same seal without this member.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review: Option<Review>,
}

/// An approval as it is kept. It reads like its record.
#[derive(Debug, Clone, PartialEq)]
pub struct Sealed {
    pub record: ApprovalRecord,
    /// A record with the first seal has nothing here. Only the owner, or the device that it names, answers it.
    pub bound: Option<Bound>,
}

impl Sealed {
    /// The devices that could answer instead of the owner when this was asked.
    #[must_use]
    pub fn owner_devices(&self) -> &[Id] {
        self.bound
            .as_ref()
            .map_or(&[], |bound| bound.owner_devices.as_slice())
    }

    /// Who gave the answer. Nobody, as long as nobody did, or when the first seal is on it.
    #[must_use]
    pub fn answered_by(&self) -> Option<&Principal> {
        self.bound
            .as_ref()
            .and_then(|bound| bound.answered_by.as_ref())
    }

    /// Whether it asks about a change of the harness. Its answer is written only together with that change.
    #[must_use]
    pub fn is_about_a_change(&self) -> bool {
        self.scopes.iter().any(|scope| scope.0 == CHANGE)
    }

    /// Whether its answer does something by itself, in the same step: a change of the harness comes into use, or a job is registered.
    #[must_use]
    pub fn acts_with_its_answer(&self) -> bool {
        self.is_about_a_change() || self.is_about_a_job()
    }

    #[must_use]
    pub fn is_about_a_job(&self) -> bool {
        self.scopes.iter().any(|scope| scope.0 == JOB)
    }

    /// The automatic review that said yes, when no person was asked.
    #[must_use]
    pub fn review(&self) -> Option<&Review> {
        self.bound.as_ref().and_then(|bound| bound.review.as_ref())
    }

    /// Who said yes, as `Decision::answered` counts it. Whatever a review touched is never worth the word of a person.
    #[must_use]
    pub fn answerer(&self) -> Answerer {
        let by_program = self
            .answered_by()
            .is_some_and(|by| by.kind == PrincipalKind::System);
        if by_program || self.review().is_some() {
            Answerer::Review
        } else {
            Answerer::Person
        }
    }

    /// The device that answered a question to the owner.
    pub(super) fn device_for_owner(&self) -> Option<&Id> {
        self.answered_by()
            .filter(|by| by.kind == PrincipalKind::Device && self.grant_id.is_none())
            .map(|by| &by.id)
    }
}

impl Deref for Sealed {
    type Target = ApprovalRecord;

    fn deref(&self) -> &ApprovalRecord {
        &self.record
    }
}

/// A question for a person, with the code that names it.
#[derive(Debug, Clone, PartialEq)]
pub struct Question {
    pub record: Sealed,
    /// For example `A9F3-C21B`. It says which question is meant and gives no right.
    pub short_code: String,
}

/// The questions that wait for an answer.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Pending {
    pub questions: Vec<Question>,
    /// Open rows that somebody changed outside of this program, or that another key has sealed. They are worth nothing.
    /// Whoever shows the list has to say that they are there.
    pub tampered: Vec<Id>,
}

/// The answers to the questions of one run.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Answers {
    pub given: Vec<Sealed>,
    /// Rows that somebody changed.
    pub tampered: Vec<Id>,
}

impl Action {
    /// True when no device answers in the place of the owner, whatever the owner has allowed it: Ring 3, Ring 0, and everything
    /// that leaves this computer.
    pub(super) fn is_for_the_owner_alone(&self) -> bool {
        self.ring >= Some(Ring::Ring3) || self.kind == ApprovalKind::ExternalAction
    }

    /// The same command in the same folder of the same run, whatever stands in its files and however long it may take, or a question about the same
    /// files. An action with neither is never the same.
    pub(super) fn is_same_command(&self, record: &ApprovalRecord) -> bool {
        let words = |payload: &Map<String, Value>| {
            let request = payload.get("request")?;
            Some((
                request
                    .get("command")
                    .or_else(|| request.get("paths"))?
                    .clone(),
                request.get("folder").cloned(),
            ))
        };
        let own = words(&self.payload);
        own.is_some() && self.run_id == record.run_id && own == words(&record.payload)
    }

    /// Whether a question asks about exactly this, with the same base.
    #[must_use]
    pub fn is_what_was_asked(&self, record: &ApprovalRecord) -> bool {
        self.check_same(record).is_ok()
    }

    /// Refuses when this action is not the one that the person was asked about, or when its base has moved.
    pub(super) fn check_same(&self, record: &ApprovalRecord) -> Result<()> {
        if let Some(name) = self.drift(record) {
            return Err(TrustError::new(
                Code::ApprovalDrift,
                format!("{name} is not what was approved; ask again"),
            ));
        }
        if self.base_revision != record.base_revision {
            return Err(TrustError::new(
                Code::StaleBase,
                "base_revision has moved since the approval; ask again",
            ));
        }
        Ok(())
    }

    /// The first thing that is not as it was when the person said yes.
    pub(super) fn drift(&self, record: &ApprovalRecord) -> Option<&'static str> {
        let same_payload =
            canonical_sha256(&Value::Object(self.payload.clone())) == record.payload_sha256.0;
        [
            ("session_id", self.session_id == record.session_id),
            ("project_id", self.project_id == record.project_id),
            ("run_id", self.run_id == record.run_id),
            ("kind", self.kind == record.kind),
            ("summary", self.summary == record.summary),
            ("payload", same_payload),
            ("principal", self.principal == record.principal),
            ("grant_id", self.grant_id == record.grant_id),
            ("target", self.target == record.target),
            ("scopes", self.scopes == record.scopes),
            (
                "policy_version",
                self.policy_version == record.policy_version,
            ),
            (
                "eval_receipt_sha256",
                self.eval_receipt_sha256 == record.eval_receipt_sha256,
            ),
            (
                "critic_receipt_sha256",
                self.critic_receipt_sha256 == record.critic_receipt_sha256,
            ),
            ("issuer", self.issuer == record.issuer),
        ]
        .into_iter()
        .find_map(|(name, is_same)| (!is_same).then_some(name))
    }
}
