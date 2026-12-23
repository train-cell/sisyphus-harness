//! What a person is asked, and who answers.

use harness_protocol::canonical::canonical_sha256;
use harness_protocol::contracts_generated::eval_generated::{
    ApprovalKind, ApprovalRecord, ApprovalScope,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, Principal, SemVer, Sha256};
use serde_json::{Map, Value};

/// The exact action, with everything that an approval binds. The caller fills it in from its own records twice: when it asks,
/// and again right before the action.
#[derive(Debug, Clone, PartialEq)]
pub struct Action {
    pub session_id: Id,
    pub project_id: Id,
    pub run_id: Option<Id>,
    pub kind: ApprovalKind,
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

/// A question for a person, with the code that names it.
#[derive(Debug, Clone, PartialEq)]
pub struct Question {
    pub record: ApprovalRecord,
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

impl Action {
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
