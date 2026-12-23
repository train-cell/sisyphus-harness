//! Where the rows of approvals are kept.

use super::Sealed;
use crate::error::{Code, Result, TrustError};
use harness_protocol::contracts_generated::eval_generated::ApprovalStatus;
use harness_protocol::contracts_generated::rpc_generated::Id;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

/// What must happen when an approval is used, as a row that the store writes in the same transaction. Whoever carries it out
/// reads it from there, so a crash in between loses nothing and repeats nothing.
#[derive(Debug, Clone, PartialEq)]
pub struct Effect {
    /// Makes the action itself safe to repeat.
    pub command_id: Id,
    pub kind: String,
    pub value: Value,
}

/// What a store has found.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Rows {
    pub records: Vec<Sealed>,
    /// Rows that are no approval any more. One of them does not keep people from the others.
    pub tampered: Vec<Id>,
}

/// A place for approvals. Every method is one transaction.
pub trait ApprovalStore: Send + Sync + std::fmt::Debug {
    /// Adds a new record. `ERR_COMMAND_CONFLICT` when its number or its nonce was there before, also in a record that is over.
    fn insert(&self, record: &Sealed) -> Result<()>;
    fn load(&self, approval_id: &Id) -> Result<Option<Sealed>>;
    /// Every record that is pending, or approved and not used.
    fn open(&self) -> Result<Rows>;
    /// Every record of a run, also those that are over.
    fn of_run(&self, run_id: &Id) -> Result<Rows>;
    /// Puts `to` in the place of `from` when the stored row still has the revision and the seal of `from`, and writes `effect`
    /// in the same transaction. False when it does not, and then nothing is written.
    fn swap(&self, from: &Sealed, to: &Sealed, effect: Option<&Effect>) -> Result<bool>;
    /// Counts one try for somebody. False, and nothing is counted, when there were `limit` tries after `now_ms - window_ms`.
    fn take_try(&self, principal: &Id, now_ms: i64, window_ms: i64, limit: u32) -> Result<bool>;
    fn clear_tries(&self, principal: &Id) -> Result<()>;
}

#[derive(Debug, Default)]
struct Kept {
    records: BTreeMap<String, Sealed>,
    effects: Vec<Effect>,
    tries: BTreeMap<String, Vec<i64>>,
}

/// Keeps approvals for the life of the program, for tests. It shows how a store has to behave.
#[derive(Debug, Default)]
pub struct MemoryApprovals(Mutex<Kept>);

impl MemoryApprovals {
    fn rows(&self) -> MutexGuard<'_, Kept> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn that(&self, which: impl Fn(&Sealed) -> bool) -> Result<Rows> {
        let rows = self.rows();
        let records = rows.records.values().filter(|record| which(record));
        Ok(Rows {
            records: records.cloned().collect(),
            tampered: Vec::new(),
        })
    }

    /// What was written together with used approvals.
    #[must_use]
    pub fn effects(&self) -> Vec<Effect> {
        self.rows().effects.clone()
    }
}

impl ApprovalStore for MemoryApprovals {
    fn insert(&self, record: &Sealed) -> Result<()> {
        let mut rows = self.rows();
        let is_taken = rows
            .records
            .values()
            .any(|old| old.approval_id == record.approval_id || old.nonce == record.nonce);
        if is_taken {
            return Err(TrustError::new(
                Code::CommandConflict,
                "this approval is there already",
            ));
        }
        rows.records
            .insert(record.approval_id.0.clone(), record.clone());
        Ok(())
    }

    fn load(&self, approval_id: &Id) -> Result<Option<Sealed>> {
        Ok(self.rows().records.get(&approval_id.0).cloned())
    }

    fn open(&self) -> Result<Rows> {
        self.that(|record| {
            record.status == ApprovalStatus::Pending
                || (record.status == ApprovalStatus::Approved && record.consumed_at_utc.is_none())
        })
    }

    fn of_run(&self, run_id: &Id) -> Result<Rows> {
        self.that(|record| record.run_id.as_ref() == Some(run_id))
    }

    fn swap(&self, from: &Sealed, to: &Sealed, effect: Option<&Effect>) -> Result<bool> {
        let mut rows = self.rows();
        let is_same = rows.records.get(&from.approval_id.0).is_some_and(|now| {
            now.decision_revision == from.decision_revision && now.receipt_mac == from.receipt_mac
        });
        if is_same {
            rows.records.insert(to.approval_id.0.clone(), to.clone());
            rows.effects.extend(effect.cloned());
        }
        Ok(is_same)
    }

    fn take_try(&self, principal: &Id, now_ms: i64, window_ms: i64, limit: u32) -> Result<bool> {
        let mut rows = self.rows();
        let tries = rows.tries.entry(principal.0.clone()).or_default();
        tries.retain(|at| *at > now_ms.saturating_sub(window_ms));
        let is_left = tries.len() < limit as usize;
        if is_left {
            tries.push(now_ms);
        }
        Ok(is_left)
    }

    fn clear_tries(&self, principal: &Id) -> Result<()> {
        self.rows().tries.remove(&principal.0);
        Ok(())
    }
}
