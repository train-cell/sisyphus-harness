//! A run whose worker is lost: another worker takes it over, or it ends (decision 0002, "A lost worker").
//!
//! The ledger cannot see a process, so the caller says whether the worker of a lease is lost. The caller is asked
//! inside the transaction, about the record that the transaction then changes: no other lease can come in between.

use super::finish::{end_by_kernel, open_effects};
use super::{Answer, CommandKey, RunRecord, commands, events, is_terminal, load};
use crate::codec::{canonical, text_of, to_json};
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use harness_protocol::contracts_generated::run_generated::RunState;
use rusqlite::{Transaction, params};

/// The state reason of a run that a new worker has taken over.
pub const WORKER_LOST: &str = "worker_lost";
/// The state reason of a run that ended because its worker died with the lease.
pub const CRASHED: &str = "crashed";
/// The state reason of a run that somebody closed after its effects were reconciled.
pub const CLOSED_BY_RECONCILE: &str = "closed_by_reconcile";

/// What the caller knows about the worker of a lease.
#[derive(Debug)]
pub enum Worker {
    Alive,
    /// It is lost, but the commands of these effects still run. They write until they have ended, so nobody can say yet what became of
    /// them: they stay open, and with them the places of the run are taken. Whoever runs them settles them then, or gives them up
    /// ([`crate::effects::give_up`]).
    Lost(Vec<String>),
}

impl From<bool> for Worker {
    /// True: it is lost, and nothing of it runs.
    fn from(is_lost: bool) -> Self {
        if is_lost {
            Self::Lost(Vec::new())
        } else {
            Self::Alive
        }
    }
}

impl Worker {
    /// The effects of commands that still run, or the refusal of a run whose worker lives.
    pub(super) fn running(self) -> Result<Vec<String>> {
        match self {
            Self::Alive => Err(LedgerError::WorkerAlive),
            Self::Lost(running) => Ok(running),
        }
    }
}

/// True for the states in which a worker holds the run. A run that waits or is paused goes on with `resume`. A run that
/// reconciles has a worker that looks at its effects, and that one can be lost as well.
pub const fn has_worker(state: RunState) -> bool {
    matches!(
        state,
        RunState::Accepted
            | RunState::Queued
            | RunState::Running
            | RunState::Verifying
            | RunState::Reconciling
    )
}

/// Gives the run of a lost worker to another worker: a new lease epoch, so the old worker can write nothing more. What
/// the lost worker had prepared or dispatched may have happened, so it becomes `unknown` once nothing of it runs any more, and the run then
/// waits for reconciliation. Without such an effect the run stays in its state. A repeat of the command gives the first answer.
pub fn take_over<W: Into<Worker>>(
    ledger: &Ledger,
    key: &CommandKey,
    run_id: &str,
    worker: impl FnOnce(&RunRecord) -> W,
) -> Result<Answer<RunRecord>> {
    let digest = super::request_digest(&serde_json::json!({"kind": "take_over", "run_id": run_id}));
    ledger.write(|tx| {
        if let Some(stored) = commands::lookup(tx, key, "run.take_over", &digest)? {
            return Ok(stored);
        }
        let record = load(tx, run_id)?;
        if !has_worker(record.state) {
            return Err(LedgerError::InvalidTransition {
                from: text_of(&record.state)?,
                to: "taken over".into(),
            });
        }
        let running = worker(&record).into().running()?;
        let now = ledger.now();
        abandon_effects(tx, run_id, &running, &now)?;
        let state = if open_effects(tx, run_id)? > 0 {
            RunState::Reconciling
        } else {
            record.state
        };
        tx.execute(
            "UPDATE runs SET state = ?2, state_reason = ?3, lease_epoch = lease_epoch + 1, updated_at = ?4
             WHERE run_id = ?1",
            params![run_id, text_of(&state)?, WORKER_LOST, now],
        )?;
        crate::budget::abandon_reservations(tx, Some(run_id))?;
        events::insert_state_event(tx, run_id, Some(&key.command_id), &now)?;
        let updated = load(tx, run_id)?;
        commands::store(tx, key, "run.take_over", &digest, &updated, &now)?;
        Ok(commands::fresh(updated))
    })
}

/// Ends a run that nobody works on, as `failed`. A run whose worker is lost ends as `crashed`, and what that worker had
/// prepared or dispatched stands in the receipt, as `unknown` or, while it still runs, as it was. A run that reconciles ends as `closed_by_reconcile`
/// once none of its effects is open. The receipt says that nothing was checked and that the use is unknown.
pub fn close<W: Into<Worker>>(
    ledger: &Ledger,
    key: &CommandKey,
    run_id: &str,
    worker: impl FnOnce(&RunRecord) -> W,
) -> Result<Answer<RunRecord>> {
    let digest = super::request_digest(&serde_json::json!({"kind": "close", "run_id": run_id}));
    // The reserve is kept for this: a run that has begun can always end with its receipt.
    ledger.write_with(Space::Reserve, |tx| {
        if let Some(stored) = commands::lookup(tx, key, "run.close", &digest)? {
            return Ok(stored);
        }
        let record = load(tx, run_id)?;
        let now = ledger.now();
        if !has_worker(record.state) {
            return Err(LedgerError::InvalidTransition {
                from: text_of(&record.state)?,
                to: if is_terminal(record.state) {
                    "failed".into()
                } else {
                    "closed; cancel or resume it".into()
                },
            });
        }
        let running = worker(&record).into().running()?;
        let reason = if record.state == RunState::Reconciling {
            if open_effects(tx, run_id)? > 0 {
                return Err(LedgerError::ReconcileRequired(format!(
                    "run {run_id} still has effects that are not reconciled"
                )));
            }
            CLOSED_BY_RECONCILE
        } else {
            abandon_effects(tx, run_id, &running, &now)?;
            CRASHED
        };
        // A new epoch as well: a worker that comes back after all learns that it has lost the run.
        tx.execute(
            "UPDATE runs SET lease_epoch = lease_epoch + 1 WHERE run_id = ?1",
            [run_id],
        )?;
        crate::budget::abandon_reservations(tx, Some(run_id))?;
        end_by_kernel(tx, run_id, RunState::Failed, reason, &now)?;
        let ended = load(tx, run_id)?;
        commands::store(tx, key, "run.close", &digest, &ended, &now)?;
        Ok(commands::fresh(ended))
    })
}

/// Marks what the lost worker of an ended run left open as `unknown`, so that somebody can look at it, and its charges as uncertain. The
/// run keeps its end and gets no event after its last one. Its lease ends, as in every other case of a lost worker. True when something was open.
pub fn abandon_ended(
    ledger: &Ledger,
    run_id: &str,
    lost: impl FnOnce(&RunRecord) -> bool,
) -> Result<bool> {
    // It works on low disk, as the cancel before it did.
    ledger.write_with(Space::Reserve, |tx| {
        let record = load(tx, run_id)?;
        // A charge as well: the worker can be lost while it waits for a model.
        let is_open = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM effects WHERE run_id = ?1 AND state IN ('prepared', 'dispatched'))
                 OR EXISTS (SELECT 1 FROM budget_entries WHERE run_id = ?1 AND kind = 'reserved')",
            [run_id],
            |row| row.get(0),
        )?;
        if !(is_terminal(record.state) && is_open && lost(&record)) {
            return Ok(false);
        }
        abandon_effects(tx, run_id, &[], &ledger.now())?;
        tx.execute(
            "UPDATE runs SET lease_epoch = lease_epoch + 1 WHERE run_id = ?1",
            [run_id],
        )?;
        crate::budget::abandon_reservations(tx, Some(run_id))?;
        Ok(true)
    })
}

/// Marks what a lost worker had prepared or dispatched as `unknown`, as the start after a crash does. What still runs is left as it is.
pub(super) fn abandon_effects(
    tx: &Transaction<'_>,
    run_id: &str,
    running: &[String],
    now: &str,
) -> Result<()> {
    tx.execute(
        "UPDATE effects SET state = 'unknown', updated_at = ?2
         WHERE run_id = ?1 AND state IN ('prepared', 'dispatched')
           AND effect_id NOT IN (SELECT value FROM json_each(?3))",
        params![run_id, now, canonical(&to_json(&running)?)],
    )?;
    Ok(())
}
