//! Approvals (Appendix B, "Approvals and guards"): a person says yes to one exact action, for a short time, and it works once.
//!
//! This crate owns the record, its seal, the short code and every comparison. A store keeps the rows. It is not trusted with
//! their content: a row that somebody changed is refused. It is trusted not to go back in time, because an older row has a
//! right seal too.
//!
//! One person has several surfaces. A device that the owner has marked acts for the owner: it may answer a question to the owner
//! that was asked while it had the mark, as long as it has the mark and is paired. The list of these devices is a part of what
//! is sealed, so nobody joins it later, and an answer says who gave it.

mod action;
mod devices;
mod seal;
mod store;

pub use action::{Action, Answers, Bound, CHANGE, Decider, JOB, Pending, Question, Review, Sealed};
pub use devices::{Device, DeviceStore, DeviceToken, Devices, Invitation, MemoryDevices, PROGRAM};
pub use seal::ApprovalKey;
pub use store::{ApprovalStore, Effect, MemoryApprovals, Rows};

use crate::error::{Code, Result, TrustError};
use crate::permission::Answerer;
use harness_protocol::canonical::canonical_sha256;
use harness_protocol::contracts_generated::eval_generated::{
    ApprovalDecision, ApprovalDecisionKind, ApprovalKind, ApprovalRecord, ApprovalStatus, Mac,
};
use harness_protocol::contracts_generated::rpc_generated::{
    Id, Principal, PrincipalKind, Sha256, UtcTime,
};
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
/// How the automatic review signs. No person and no device has a name of this kind.
const REVIEWER: &str = "auto-review";
/// A record changes at most twice before it is over: it gets its answer, and it is used.
const ROUNDS: u32 = 4;

/// An answer that may be given: everything that `decide` asks has been asked, and nothing is written yet.
#[derive(Debug)]
pub struct Answered {
    from: Sealed,
    to: Sealed,
}

impl Answered {
    /// The question as it stands.
    #[must_use]
    pub const fn question(&self) -> &Sealed {
        &self.from
    }

    #[must_use]
    pub fn is_yes(&self) -> bool {
        self.to.status == ApprovalStatus::Approved
    }
}

/// Creates, answers and uses approvals.
#[derive(Debug)]
pub struct Approvals {
    store: Arc<dyn ApprovalStore>,
    devices: Arc<dyn DeviceStore>,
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
    pub fn new(
        store: Arc<dyn ApprovalStore>,
        devices: Arc<dyn DeviceStore>,
        key: ApprovalKey,
    ) -> Self {
        Self {
            store,
            devices,
            key,
        }
    }

    /// The paired devices that act for the owner at this moment, in order.
    pub fn owner_devices(&self) -> Result<Vec<Id>> {
        let mut found = Vec::new();
        for device in self.devices.marked()? {
            if self.key.is_marked(&device)? {
                found.push(device.device_id);
            }
        }
        found.sort_by(|one, other| one.0.cmp(&other.0));
        Ok(found)
    }

    /// The mark of a device that acts for the owner. Only the owner may ask for it, over a connection of the owner.
    pub(super) fn mark(&self, device: &Device) -> Result<String> {
        self.key.mark(device)
    }

    /// The mark of the owner's yes to a change of the harness. Only for a yes that came over a connection of the owner, or that a device of
    /// theirs gives to a question that names it (D67).
    pub fn mark_change(&self, yes: &Value) -> Result<String> {
        self.key.mark_change(yes)
    }

    /// True when this program has marked exactly this yes. One that somebody wrote into the ledger is none.
    pub fn is_marked_change(&self, yes: &Value, mark: &str) -> Result<bool> {
        self.key.is_marked_change(yes, mark)
    }

    /// Whether this device may answer this question of the owner now: it was in the list when the question was asked, and it still
    /// acts for the owner. A question to one device has an empty list.
    fn acts_for_owner(&self, sealed: &Sealed, device_id: &Id) -> Result<bool> {
        Ok(sealed.owner_devices().contains(device_id) && self.owner_devices()?.contains(device_id))
    }

    /// Asks a person (`trust.approval_create`). The question ends by itself after `life`.
    pub fn create(&self, action: &Action, now_ms: i64, life: Duration) -> Result<Question> {
        let record = pending(action, now_ms, life)?;
        let is_for_owner = action.grant_id.is_none();
        let owner_devices = if is_for_owner && !action.is_for_the_owner_alone() {
            self.owner_devices()?
        } else {
            Vec::new()
        };
        let bound = Bound {
            owner_devices,
            ..Bound::default()
        };
        self.question(self.keep(record, bound)?)
    }

    /// The yes of the automatic review to one command (`trust.review_allow`, plan §6.2). Nobody is asked, so there is no question that
    /// waits: the record is made with its answer. It works once and for exactly this action, like the yes of a person, and it says that a
    /// program gave it. The caller has asked the rules whether a review may answer. What has a ring or leaves this computer is refused
    /// here once more.
    pub fn by_review(
        &self,
        action: &Action,
        review: Review,
        now_ms: i64,
        life: Duration,
    ) -> Result<Sealed> {
        if action.ring.is_some()
            || action.kind != ApprovalKind::ToolExec
            || action.grant_id.is_some()
        {
            return Err(refused(
                Code::Denied,
                "a review answers only for ordinary work in the project",
            ));
        }
        let mut record = pending(action, now_ms, life)?;
        record.status = ApprovalStatus::Approved;
        let bound = Bound {
            owner_devices: Vec::new(),
            answered_by: Some(Principal {
                kind: PrincipalKind::System,
                id: Id(REVIEWER.into()),
            }),
            review: Some(review),
        };
        self.keep(record, bound)
    }

    fn keep(&self, record: ApprovalRecord, bound: Bound) -> Result<Sealed> {
        let mut sealed = Sealed {
            record,
            bound: Some(bound),
        };
        self.key.seal(&mut sealed)?;
        self.store.insert(&sealed)?;
        Ok(sealed)
    }

    fn question(&self, record: Sealed) -> Result<Question> {
        let short_code = self.key.short_code(&record)?;
        Ok(Question { record, short_code })
    }

    /// One record, when its seal is right.
    fn load(&self, approval_id: &Id) -> Result<Sealed> {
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
    fn open(&self) -> Result<Rows> {
        self.checked(self.store.open()?)
    }

    fn checked(&self, rows: Rows) -> Result<Rows> {
        let mut checked = Rows {
            tampered: rows.tampered,
            ..Rows::default()
        };
        for record in rows.records {
            match self.key.check(&record) {
                Ok(()) => checked.records.push(record),
                Err(error) if error.code() == Code::ApprovalTampered => {
                    checked.tampered.push(record.record.approval_id);
                }
                Err(error) => return Err(error),
            }
        }
        Ok(checked)
    }

    /// The answers that people gave in a run, and who gave them.
    pub fn answers(&self, run_id: &Id) -> Result<Answers> {
        let rows = self.checked(self.store.of_run(run_id)?)?;
        let is_answer = |record: &Sealed| {
            (record.resolved_by_surface.is_some() || record.review().is_some())
                && record.run_id.as_ref() == Some(run_id)
        };
        Ok(Answers {
            given: rows.records.into_iter().filter(is_answer).collect(),
            tampered: rows.tampered,
        })
    }

    /// The questions that wait for an answer.
    pub fn pending(&self, now_ms: i64) -> Result<Pending> {
        let Rows { records, tampered } = self.open()?;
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

    /// Prepares the question to a person about an action that may have a yes already (`trust.approval_create`). What a review has said about this
    /// command is void from now on, in every state of its files: only the answer of the person counts. The unused yes of a person to exactly
    /// this action is that answer, and it comes back. Their yes to another state stays what it was, a yes to that state alone.
    pub fn before_asking(&self, action: &Action, now_ms: i64) -> Result<Option<Question>> {
        let is_the_answer = |record: &Sealed| {
            let asked = Action {
                principal: record.principal.clone(),
                grant_id: record.grant_id.clone(),
                ..action.clone()
            };
            !is_over(record, now_ms)
                && asked.drift(record).is_none()
                && asked.base_revision == record.base_revision
        };
        let mut answer = None;
        for record in self.open()?.records {
            if record.status != ApprovalStatus::Approved || !action.is_same_command(&record) {
                continue;
            }
            if record.answerer() == Answerer::Review {
                self.end(&record, ApprovalStatus::Expired)?;
            } else if answer.is_none() && is_the_answer(&record) {
                answer = Some(record);
            }
        }
        answer.map(|record| self.question(record)).transpose()
    }

    /// Whether this one says yes, as far as its record tells. Whether it says so to the action of now is for `consume`.
    pub fn is_yes(&self, approval_id: &Id) -> Result<bool> {
        Ok(self.load(approval_id)?.status == ApprovalStatus::Approved)
    }

    /// Whether a person has said no to anything in this run. When somebody has changed an answer of the run nobody knows, and that counts as a no.
    pub fn has_no(&self, run_id: &Id) -> Result<bool> {
        let Answers { given, tampered } = self.answers(run_id)?;
        let is_no = |record: &Sealed| record.status == ApprovalStatus::Denied;
        Ok(!tampered.is_empty() || given.iter().any(is_no))
    }

    /// Finds the question that a person means by its short code. Wrong codes are counted for each person.
    pub fn find(&self, principal: &Id, typed: &str, now_ms: i64) -> Result<Sealed> {
        self.take_try(principal, now_ms)?;
        let mut theirs = Vec::new();
        for question in self.pending(now_ms)?.questions {
            if question.record.principal == *principal
                || self.acts_for_owner(&question.record, principal)?
            {
                theirs.push(question);
            }
        }
        let found = named(theirs.into_iter(), typed)?;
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
    ) -> Result<Sealed> {
        let Answered { from, to } = self.check_answer(decider, decision, now_ms)?;
        if from.acts_with_its_answer() {
            return Err(refused(
                Code::Internal,
                "the answer to this question is written together with what it does",
            ));
        }
        self.swap(&from, to, None)
    }

    /// The answer of a person to a change of the harness. The store writes `effect` in the same step, so there is no answer without what it
    /// does to the change. A yes is used at once, and only when the change is what the question says: `now` is the change as it is at this
    /// moment. A no needs none.
    pub fn decide_change(
        &self,
        answered: Answered,
        now: Option<&Action>,
        effect: &Effect,
        now_ms: i64,
    ) -> Result<Sealed> {
        if !answered.from.is_about_a_change() {
            return Err(refused(
                Code::Internal,
                "this question is not about a change of the harness",
            ));
        }
        self.decide_and_act(answered, now, effect, now_ms)
    }

    /// The same for a job that a run has proposed: the yes registers it.
    pub fn decide_job(
        &self,
        answered: Answered,
        now: Option<&Action>,
        effect: &Effect,
        now_ms: i64,
    ) -> Result<Sealed> {
        if !answered.from.is_about_a_job() {
            return Err(refused(
                Code::Internal,
                "this question is not about a proposed job",
            ));
        }
        self.decide_and_act(answered, now, effect, now_ms)
    }

    fn decide_and_act(
        &self,
        answered: Answered,
        now: Option<&Action>,
        effect: &Effect,
        now_ms: i64,
    ) -> Result<Sealed> {
        let is_yes = answered.is_yes();
        let Answered { from, mut to } = answered;
        if is_yes {
            let now =
                now.ok_or_else(|| refused(Code::Internal, "a yes needs the change as it is now"))?;
            now.check_same(&from)?;
            to.record.consumed_at_utc = Some(utc(now_ms)?);
        }
        self.swap(&from, to, Some(effect))
    }

    /// Ends a question that asks about something that is not so any more. False when it has its end already.
    pub fn close(&self, approval_id: &Id) -> Result<bool> {
        let record = self.load(approval_id)?;
        if record.status != ApprovalStatus::Pending {
            return Ok(false);
        }
        self.end(&record, ApprovalStatus::Expired)
    }

    /// One question or answer as it is kept, when its seal is right.
    pub fn look(&self, approval_id: &Id) -> Result<Sealed> {
        self.load(approval_id)
    }

    /// Whether this one may give this answer now, and what is written when it is given.
    pub fn check_answer(
        &self,
        decider: &Decider,
        decision: &ApprovalDecision,
        now_ms: i64,
    ) -> Result<Answered> {
        let record = self.load(&decision.approval_id)?;
        let kind = decider.principal.kind;
        let has_grant = match kind {
            PrincipalKind::Owner => decider.grant_id.is_none(),
            PrincipalKind::Device | PrincipalKind::Channel => decider.grant_id.is_some(),
            // A program cannot say yes, not even to itself.
            PrincipalKind::Worker | PrincipalKind::Cron | PrincipalKind::System => false,
        };
        let own = &decider.principal.id;
        let is_asked = record.principal == *own && record.grant_id == decider.grant_id;
        let is_theirs = has_grant
            && decision.decided_by == decider.principal
            && (is_asked
                || (kind == PrincipalKind::Device
                    && decider.grant_id.as_ref() == Some(own)
                    && self.acts_for_owner(&record, own)?));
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
                // Wrong codes of a device do not keep the owner from answering.
                self.take_try(own, now_ms)?;
                if !seal::is_same(
                    &self.key.short_code(&record)?,
                    seal::read_code(typed).as_deref(),
                ) {
                    return Err(refused(
                        Code::Denied,
                        "the code belongs to another question",
                    ));
                }
                self.store.clear_tries(own)?;
            }
            // In a chat an answer can meet the wrong question. A yes to a change of the harness needs the code from every device, whichever way
            // it came here (plan §13 function 3): the code stands on the card, and whoever has only the token of the device has not read it.
            None if kind == PrincipalKind::Channel
                || (kind == PrincipalKind::Device
                    && decision.decision == ApprovalDecisionKind::Approved
                    && record.is_about_a_change()) =>
            {
                return Err(refused(
                    Code::Denied,
                    "an answer from afar needs the code of the question",
                ));
            }
            None => {}
        }
        let mut decided = record.clone();
        decided.record.status = match decision.decision {
            ApprovalDecisionKind::Approved => ApprovalStatus::Approved,
            ApprovalDecisionKind::Denied => ApprovalStatus::Denied,
        };
        decided.record.resolved_by_surface = Some(surface);
        decided.bound.get_or_insert_default().answered_by = Some(decider.principal.clone());
        Ok(Answered {
            from: record,
            to: decided,
        })
    }

    /// Uses an approval, right before its action. `now` is the action as it is at this moment, with the base as it is at this
    /// moment. The store writes `effect` in the same step, so there is never a used approval without its effect or two effects.
    pub fn consume(
        &self,
        approval_id: &Id,
        now: &Action,
        effect: Effect,
        now_ms: i64,
    ) -> Result<Sealed> {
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
        now.check_same(&record)?;
        // A review never had a word to say about this, whatever it was asked before.
        if record.review().is_some() && now.ring.is_some() {
            return Err(refused(Code::Denied, "only a person says yes to this"));
        }
        // The yes of a device is worth as much as the device is now, and it never was one for what only the owner answers.
        if let Some(device_id) = record.device_for_owner()
            && (now.is_for_the_owner_alone() || !self.acts_for_owner(&record, device_id)?)
        {
            return Err(refused(
                Code::Denied,
                "the device that said yes does not act for the owner here; ask again",
            ));
        }
        let mut used = record.clone();
        used.record.consumed_at_utc = Some(utc(now_ms)?);
        self.swap(&record, used, Some(&effect))
    }

    /// Writes down which questions and answers are over. The answer says how many.
    pub fn expire_due(&self, now_ms: i64) -> Result<usize> {
        self.end_all(ApprovalStatus::Expired, |record| is_over(record, now_ms))
    }

    /// Ends the open questions of a run whose program is gone, because nobody would hear the answer. That is no answer of a person, and a yes that
    /// they have given stays.
    pub fn close_questions(&self, run_id: &Id) -> Result<usize> {
        self.end_all(ApprovalStatus::Expired, |record| {
            record.status == ApprovalStatus::Pending && record.run_id.as_ref() == Some(run_id)
        })
    }

    /// Takes back every open question and every unused yes of a device or a channel that was removed. The answer says how many.
    /// The caller removes the device first, so that it can say nothing new. A question to the owner stays open, for the owner.
    pub fn drop_grant(&self, grant_id: &Id) -> Result<usize> {
        self.drop_all(|record| {
            record.grant_id.as_ref() == Some(grant_id)
                || record.device_for_owner() == Some(grant_id)
        })
    }

    /// Takes back every unused yes that a device gave in the place of the owner. What it was asked itself stays.
    pub(super) fn drop_owner_device(&self, device_id: &Id) -> Result<usize> {
        self.drop_all(|record| record.device_for_owner() == Some(device_id))
    }

    fn drop_all(&self, is_theirs: impl Fn(&Sealed) -> bool) -> Result<usize> {
        let mut count = 0;
        // A yes that arrives at the same moment is faster than one round. After it nothing but its use can change the record.
        for _ in 0..ROUNDS {
            count += self.end_all(ApprovalStatus::Denied, &is_theirs)?;
            if !self.open()?.records.iter().any(&is_theirs) {
                return Ok(count);
            }
        }
        Err(refused(
            Code::CommandConflict,
            "somebody still changes the approvals of this device; remove it again",
        ))
    }

    fn end_all(&self, status: ApprovalStatus, which: impl Fn(&Sealed) -> bool) -> Result<usize> {
        let mut count = 0;
        for record in self.open()?.records.iter().filter(|record| which(record)) {
            count += usize::from(self.end(record, status)?);
        }
        Ok(count)
    }

    /// Ends a record without an answer of a person. False when it changed in between.
    fn end(&self, record: &Sealed, status: ApprovalStatus) -> Result<bool> {
        let mut ended = record.clone();
        ended.record.status = status;
        match self.swap(record, ended, None) {
            Ok(_) => Ok(true),
            Err(error) if error.code() == Code::CommandConflict => Ok(false),
            Err(error) => Err(error),
        }
    }

    /// The one way to change a record: a new seal, a higher revision, and only when nobody else was faster.
    fn swap(&self, from: &Sealed, mut to: Sealed, effect: Option<&Effect>) -> Result<Sealed> {
        to.record.decision_revision = from.decision_revision + 1;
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

/// The record of a question that nobody has answered.
fn pending(action: &Action, now_ms: i64, life: Duration) -> Result<ApprovalRecord> {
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
    let record = ApprovalRecord {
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
    Ok(record)
}

/// The one question with this code. All of them are compared, so the time says nothing about how many begin alike.
fn named(questions: impl Iterator<Item = Question>, typed: &str) -> Result<Sealed> {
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
            ring: None,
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
        let approvals = Approvals::new(
            Arc::new(MemoryApprovals::default()),
            Arc::new(MemoryDevices::default()),
            key,
        );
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
