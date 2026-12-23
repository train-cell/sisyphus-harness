//! Approvals (Appendix B, "Approvals and guards"): a person says yes to one exact action, for a short time, and it works once.
//!
//! This crate owns the record, its seal, the short code and every comparison. A store keeps the rows. It is not trusted with
//! their content: a row that somebody changed is refused. It is trusted not to go back in time, because an older row has a
//! right seal too.

mod action;
mod devices;
mod seal;
mod store;

pub use action::{Action, Decider, Pending, Question};
pub use devices::{Device, DeviceStore, DeviceToken, Devices, Invitation, MemoryDevices};
pub use seal::ApprovalKey;
pub use store::{ApprovalStore, Effect, MemoryApprovals};

use crate::error::{Code, Result, TrustError};
use harness_protocol::canonical::canonical_sha256;
use harness_protocol::contracts_generated::eval_generated::{
    ApprovalDecision, ApprovalDecisionKind, ApprovalRecord, ApprovalStatus, Mac,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, PrincipalKind, Sha256, UtcTime};
use harness_protocol::contracts_generated::run_generated::Surface;
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

/// A yes for next month is no answer to the question of today.
const LONGEST_LIFE: Duration = Duration::from_secs(7 * 24 * 3600);
/// So many wrong codes in this time, and then even the right one waits.
const WRONG_CODES: u32 = 5;
const WAIT_MS: i64 = 15 * 60 * 1000;
/// A record changes at most twice before it is over: it gets its answer, and it is used.
const ROUNDS: u32 = 4;

/// Creates, answers and uses approvals.
#[derive(Debug)]
pub struct Approvals {
    store: Arc<dyn ApprovalStore>,
    key: ApprovalKey,
}

fn refused(code: Code, why: impl Into<String>) -> TrustError {
    TrustError::new(code, why)
}

pub(super) fn utc(now_ms: i64) -> Result<UtcTime> {
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(now_ms) * 1_000_000)
        .ok()
        .and_then(|time| time.format(&Rfc3339).ok())
        .map(UtcTime)
        .ok_or_else(|| refused(Code::InvalidInput, "this time does not exist"))
}

/// A time that cannot be read is long ago, so what it limits is over.
fn milliseconds(time: &UtcTime) -> i64 {
    OffsetDateTime::parse(&time.0, &Rfc3339)
        .ok()
        .and_then(|time| i64::try_from(time.unix_timestamp_nanos().div_euclid(1_000_000)).ok())
        .unwrap_or(i64::MIN)
}

impl Approvals {
    #[must_use]
    pub fn new(store: Arc<dyn ApprovalStore>, key: ApprovalKey) -> Self {
        Self { store, key }
    }

    /// Asks a person (`trust.approval_create`). The question ends by itself after `life`.
    pub fn create(&self, action: &Action, now_ms: i64, life: Duration) -> Result<Question> {
        let life = i64::try_from(life.as_millis())
            .ok()
            .filter(|_| !life.is_zero() && life <= LONGEST_LIFE)
            .ok_or_else(|| {
                refused(
                    Code::InvalidInput,
                    "an approval lasts between a moment and seven days",
                )
            })?;
        let random: [u128; 3] = rand::random();
        let mut record = ApprovalRecord {
            approval_id: Id(format!("apr_{:032x}", random[0])),
            session_id: action.session_id.clone(),
            project_id: action.project_id.clone(),
            run_id: action.run_id.clone(),
            kind: action.kind,
            summary: action.summary.clone(),
            payload: action.payload.clone(),
            payload_sha256: Sha256(canonical_sha256(&Value::Object(action.payload.clone()))),
            principal: action.principal.clone(),
            grant_id: action.grant_id.clone(),
            target: action.target.clone(),
            scopes: action.scopes.clone(),
            policy_version: action.policy_version.clone(),
            nonce: format!("{:032x}{:032x}", random[1], random[2]),
            receipt_mac: Mac("0".repeat(64)),
            expires_at_utc: utc(now_ms.saturating_add(life))?,
            status: ApprovalStatus::Pending,
            resolved_by_surface: None,
            base_revision: action.base_revision.clone(),
            eval_receipt_sha256: action.eval_receipt_sha256.clone(),
            critic_receipt_sha256: action.critic_receipt_sha256.clone(),
            issuer: action.issuer.clone(),
            decision_revision: 0,
            consumed_at_utc: None,
            created_at: utc(now_ms)?,
        };
        let value = serde_json::to_value(&record)
            .map_err(|_| refused(Code::Internal, "the approval cannot be written"))?;
        harness_protocol::validate("ApprovalRecord", &value).map_err(|_| {
            refused(
                Code::InvalidInput,
                "the action does not fit the contract of an approval",
            )
        })?;
        self.key.seal(&mut record)?;
        self.store.insert(&record)?;
        self.question(record)
    }

    fn question(&self, record: ApprovalRecord) -> Result<Question> {
        let short_code = self.key.short_code(&record)?;
        Ok(Question { record, short_code })
    }

    /// One record, when its seal is right.
    fn load(&self, approval_id: &Id) -> Result<ApprovalRecord> {
        let record = self
            .store
            .load(approval_id)?
            .ok_or_else(|| refused(Code::NotFound, "there is no such approval"))?;
        if record.approval_id != *approval_id {
            return Err(refused(
                Code::ApprovalTampered,
                "the store gave another approval than the one that was asked for",
            ));
        }
        self.key.check(&record)?;
        Ok(record)
    }

    /// Every approval that is not over, and the numbers of the rows with a wrong seal. One bad row must not keep people from
    /// all the others, so it is set aside here and named, and nothing below works with it.
    fn open(&self) -> Result<(Vec<ApprovalRecord>, Vec<Id>)> {
        let (mut good, mut tampered) = (Vec::new(), Vec::new());
        for record in self.store.open()? {
            match self.key.check(&record) {
                Ok(()) => good.push(record),
                Err(error) if error.code() == Code::ApprovalTampered => {
                    tampered.push(record.approval_id);
                }
                Err(error) => return Err(error),
            }
        }
        Ok((good, tampered))
    }

    /// The questions that wait for an answer.
    pub fn pending(&self, now_ms: i64) -> Result<Pending> {
        let (records, tampered) = self.open()?;
        let questions = records
            .into_iter()
            .filter(|record| record.status == ApprovalStatus::Pending && !is_over(record, now_ms))
            .map(|record| self.question(record))
            .collect::<Result<_>>()?;
        Ok(Pending {
            questions,
            tampered,
        })
    }

    /// Finds the question that a person means by its short code. Wrong codes are counted for each person.
    pub fn find(&self, principal: &Id, typed: &str, now_ms: i64) -> Result<ApprovalRecord> {
        self.take_try(principal, now_ms)?;
        let questions = self.pending(now_ms)?.questions;
        let theirs = questions
            .into_iter()
            .filter(|question| question.record.principal == *principal);
        let found = named(theirs, typed)?;
        self.store.clear_tries(principal)?;
        Ok(found)
    }

    fn take_try(&self, principal: &Id, now_ms: i64) -> Result<()> {
        if self
            .store
            .take_try(principal, now_ms, WAIT_MS, WRONG_CODES)?
        {
            Ok(())
        } else {
            Err(refused(
                Code::TooManyTries,
                "there were too many wrong codes; wait some minutes",
            ))
        }
    }

    /// The answer of a person (`trust.approval_resolve`). Of several answers at once one counts.
    pub fn decide(
        &self,
        decider: &Decider,
        decision: &ApprovalDecision,
        now_ms: i64,
    ) -> Result<ApprovalRecord> {
        let record = self.load(&decision.approval_id)?;
        let kind = decider.principal.kind;
        let has_grant = match kind {
            PrincipalKind::Owner => decider.grant_id.is_none(),
            PrincipalKind::Device | PrincipalKind::Channel => decider.grant_id.is_some(),
            // A program cannot say yes, not even to itself.
            PrincipalKind::Worker | PrincipalKind::Cron | PrincipalKind::System => false,
        };
        let is_theirs = has_grant
            && decision.decided_by == decider.principal
            && record.principal == decider.principal.id
            && record.grant_id == decider.grant_id;
        let surface = serde_json::to_value(decision.decided_by_surface)
            .ok()
            .filter(|_| !matches!(decision.decided_by_surface, Surface::Cron | Surface::Eval))
            .and_then(|surface| serde_json::from_value(surface).ok());
        let (true, Some(surface)) = (is_theirs, surface) else {
            return Err(refused(
                Code::Denied,
                "this approval is for somebody else to decide",
            ));
        };
        match record.status {
            ApprovalStatus::Pending => {}
            ApprovalStatus::Expired => return Err(expired()),
            ApprovalStatus::Approved | ApprovalStatus::Denied => {
                return Err(refused(
                    Code::CommandConflict,
                    "this approval has its answer already",
                ));
            }
        }
        if is_over(&record, now_ms) {
            self.end(&record, ApprovalStatus::Expired)?;
            return Err(expired());
        }
        if decision.decision_revision != record.decision_revision {
            return Err(refused(
                Code::CommandConflict,
                "the answer is about another state of this approval",
            ));
        }
        match &decision.short_code {
            Some(typed) => {
                self.take_try(&record.principal, now_ms)?;
                if !seal::is_same(
                    &self.key.short_code(&record)?,
                    seal::read_code(typed).as_deref(),
                ) {
                    return Err(refused(
                        Code::Denied,
                        "the code belongs to another question",
                    ));
                }
                self.store.clear_tries(&record.principal)?;
            }
            // In a chat an answer can meet the wrong question.
            None if kind == PrincipalKind::Channel => {
                return Err(refused(
                    Code::Denied,
                    "an answer from a channel needs the code of the question",
                ));
            }
            None => {}
        }
        let mut decided = record.clone();
        decided.status = match decision.decision {
            ApprovalDecisionKind::Approved => ApprovalStatus::Approved,
            ApprovalDecisionKind::Denied => ApprovalStatus::Denied,
        };
        decided.resolved_by_surface = Some(surface);
        self.swap(&record, decided, None)
    }

    /// Uses an approval, right before its action. `now` is the action as it is at this moment, with the base as it is at this
    /// moment. The store writes `effect` in the same step, so there is never a used approval without its effect or two effects.
    pub fn consume(
        &self,
        approval_id: &Id,
        now: &Action,
        effect: Effect,
        now_ms: i64,
    ) -> Result<ApprovalRecord> {
        let record = self.load(approval_id)?;
        match record.status {
            ApprovalStatus::Pending => {
                return Err(refused(Code::ApprovalRequired, "nobody has answered yet"));
            }
            ApprovalStatus::Denied => {
                return Err(refused(
                    Code::Denied,
                    "the answer was no, or it was taken back",
                ));
            }
            ApprovalStatus::Expired => return Err(expired()),
            ApprovalStatus::Approved if record.consumed_at_utc.is_some() => {
                return Err(refused(
                    Code::CommandConflict,
                    "this approval was used already",
                ));
            }
            ApprovalStatus::Approved => {}
        }
        if is_over(&record, now_ms) {
            self.end(&record, ApprovalStatus::Expired)?;
            return Err(expired());
        }
        if let Some(name) = now.drift(&record) {
            return Err(refused(
                Code::ApprovalDrift,
                format!("{name} is not what was approved; ask again"),
            ));
        }
        if now.base_revision != record.base_revision {
            return Err(refused(
                Code::StaleBase,
                "base_revision has moved since the approval; ask again",
            ));
        }
        let mut used = record.clone();
        used.consumed_at_utc = Some(utc(now_ms)?);
        self.swap(&record, used, Some(&effect))
    }

    /// Writes down which questions and answers are over. The answer says how many.
    pub fn expire_due(&self, now_ms: i64) -> Result<usize> {
        self.end_all(ApprovalStatus::Expired, |record| is_over(record, now_ms))
    }

    /// Takes back every open question and every unused yes of a device or a channel that was removed. The answer says how many.
    /// The caller removes the device first, so that it can say nothing new.
    pub fn drop_grant(&self, grant_id: &Id) -> Result<usize> {
        let mut count = 0;
        // A yes that arrives at the same moment is faster than one round. After it nothing but its use can change the record.
        for _ in 0..ROUNDS {
            let is_theirs = |record: &ApprovalRecord| record.grant_id.as_ref() == Some(grant_id);
            count += self.end_all(ApprovalStatus::Denied, is_theirs)?;
            if !self.open()?.0.iter().any(is_theirs) {
                return Ok(count);
            }
        }
        Err(refused(
            Code::CommandConflict,
            "somebody still changes the approvals of this device; remove it again",
        ))
    }

    fn end_all(
        &self,
        status: ApprovalStatus,
        which: impl Fn(&ApprovalRecord) -> bool,
    ) -> Result<usize> {
        let mut count = 0;
        for record in self.open()?.0.iter().filter(|record| which(record)) {
            count += usize::from(self.end(record, status)?);
        }
        Ok(count)
    }

    /// Ends a record without an answer of a person. False when it changed in between.
    fn end(&self, record: &ApprovalRecord, status: ApprovalStatus) -> Result<bool> {
        let mut ended = record.clone();
        ended.status = status;
        match self.swap(record, ended, None) {
            Ok(_) => Ok(true),
            Err(error) if error.code() == Code::CommandConflict => Ok(false),
            Err(error) => Err(error),
        }
    }

    /// The one way to change a record: a new seal, a higher revision, and only when nobody else was faster.
    fn swap(
        &self,
        from: &ApprovalRecord,
        mut to: ApprovalRecord,
        effect: Option<&Effect>,
    ) -> Result<ApprovalRecord> {
        to.decision_revision = from.decision_revision + 1;
        self.key.seal(&mut to)?;
        if self.store.swap(from, &to, effect)? {
            Ok(to)
        } else {
            Err(refused(
                Code::CommandConflict,
                "somebody else changed this approval at the same moment",
            ))
        }
    }
}

/// The one question with this code. All of them are compared, so the time says nothing about how many begin alike.
fn named(questions: impl Iterator<Item = Question>, typed: &str) -> Result<ApprovalRecord> {
    let typed = seal::read_code(typed);
    let mut found =
        questions.filter(|question| seal::is_same(&question.short_code, typed.as_deref()));
    match (found.next(), found.next()) {
        (Some(question), None) => Ok(question.record),
        // A yes must never reach the wrong one of two.
        (Some(_), Some(_)) => Err(refused(
            Code::CommandConflict,
            "two open questions have this code; answer them in the list",
        )),
        (None, _) => Err(refused(Code::NotFound, "no open question has this code")),
    }
}

fn is_over(record: &ApprovalRecord, now_ms: i64) -> bool {
    now_ms >= milliseconds(&record.expires_at_utc)
}

fn expired() -> TrustError {
    refused(
        Code::ApprovalExpired,
        "the time for this approval is over; ask again",
    )
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

    use super::*;
    use harness_protocol::contracts_generated::eval_generated::{ApprovalKind, ApprovalScope};
    use harness_protocol::contracts_generated::rpc_generated::{Principal, SemVer};
    use serde_json::Map;

    /// Two equal codes are a matter of luck, one in four thousand million, so the test makes them equal itself.
    #[test]
    fn a_code_that_two_questions_have_names_neither() {
        let action = Action {
            session_id: Id("s1".to_owned()),
            project_id: Id("p1".to_owned()),
            run_id: None,
            kind: ApprovalKind::ToolExec,
            summary: "Τρέχει make".to_owned(),
            payload: Map::new(),
            principal: Id("owner".to_owned()),
            grant_id: None,
            target: "make".to_owned(),
            scopes: vec![ApprovalScope(".".to_owned())],
            policy_version: SemVer("1.0.0".to_owned()),
            base_revision: None,
            eval_receipt_sha256: None,
            critic_receipt_sha256: None,
            issuer: Principal {
                kind: PrincipalKind::Worker,
                id: Id("w1".to_owned()),
            },
        };
        let key = ApprovalKey::of(&crate::secrets::MemoryStore::default()).unwrap();
        let approvals = Approvals::new(Arc::new(MemoryApprovals::default()), key);
        let ask = |code: &str| Question {
            short_code: code.to_owned(),
            ..approvals
                .create(&action, 0, Duration::from_secs(60))
                .unwrap()
        };
        let questions = [ask("AAAA-0000"), ask("AAAA-0000"), ask("AAAA-0001")];
        let code = |typed: &str| named(questions.iter().cloned(), typed);
        assert_eq!(code("AAAA-0000").unwrap_err().code(), Code::CommandConflict);
        assert_eq!(code("AAAA-0001").unwrap(), questions[2].record);
        assert_eq!(code("AAAA-0002").unwrap_err().code(), Code::NotFound);
    }
}
