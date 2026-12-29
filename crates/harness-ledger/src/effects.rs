//! Effects: work outside the ledger, such as a file write or a remote merge (plan Appendix A and H1).
//! `prepared` → `dispatched` → `confirmed` or `unknown` → `reconciled`. A timeout is never proof of failure.
//! What was certainly never begun is `reconciled` at once, because there is nothing to look at.

use crate::blobs;
use crate::codec::{check_contract, enum_of, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use crate::runs::{self, RunRecord, is_terminal};
use harness_protocol::contracts_generated::run_generated::{EffectState, RunState};
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

/// An effect that a run prepares: what it changes and the digests that it expects before and after.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewEffect {
    /// Kind of effect, for example `file_write`.
    pub kind: String,
    /// What it changes.
    pub target: String,
    /// Expected digest before the change, when known.
    pub before_sha256: Option<String>,
    /// Expected digest after the change, when known.
    pub after_sha256: Option<String>,
    /// The approval that allows it. Only `approvals::consume` sets this.
    pub approval_id: Option<String>,
}

/// One stored effect.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EffectRecord {
    /// The effect.
    pub effect_id: String,
    /// The run that prepared it.
    pub run_id: String,
    /// The approval that allowed it, if any.
    pub approval_id: Option<String>,
    /// Kind of effect.
    pub kind: String,
    /// What it changes.
    pub target: String,
    /// Expected digest before the change.
    pub before_sha256: Option<String>,
    /// Expected digest after the change.
    pub after_sha256: Option<String>,
    /// Current state.
    pub state: EffectState,
    /// When it last changed.
    pub updated_at: String,
}

/// True when the effect table allows the change.
#[must_use]
pub fn allowed(from: EffectState, to: EffectState) -> bool {
    use EffectState::{Confirmed, Dispatched, Prepared, Reconciled, Unknown};
    matches!(
        (from, to),
        (Prepared, Dispatched | Unknown)
            | (Dispatched, Confirmed | Unknown)
            | (Unknown, Reconciled)
    )
}

/// Records an effect of a run that is open, with the lease the caller holds.
pub fn prepare(
    ledger: &Ledger,
    run_id: &str,
    lease_epoch: i64,
    effect: &NewEffect,
) -> Result<EffectRecord> {
    if effect.approval_id.is_some() {
        return Err(LedgerError::ContractRule {
            path: "/approval_id".into(),
            message: "an effect with an approval is prepared by consuming the approval".into(),
        });
    }
    let now = ledger.now();
    ledger.write(|tx| {
        check_open_run(tx, run_id, lease_epoch)?;
        check_may_act(runs::load(tx, run_id)?.state)?;
        let id = insert_prepared(ledger, tx, run_id, effect, &now)?;
        get_in(tx, &id)
    })
}

/// The most effects of one run that may be open at the same time. The receipt of a run lists them all and holds 10,000,
/// so a run with more could never end.
pub const MAX_OPEN_EFFECTS: i64 = 1_000;

/// Inserts an effect in state `prepared`. The caller holds the transaction and has checked the run.
pub(crate) fn insert_prepared(
    ledger: &Ledger,
    transaction: &Transaction<'_>,
    run_id: &str,
    effect: &NewEffect,
    now: &str,
) -> Result<String> {
    runs::check_waits(transaction, run_id)?;
    if runs::open_effects(transaction, run_id)? >= MAX_OPEN_EFFECTS {
        return Err(LedgerError::ContractRule {
            path: "/effects".into(),
            message: "the run has as many open effects as it may have".into(),
        });
    }
    let id = ledger.new_id("effect");
    // The receipt of the run lists its open effects as this type, so an effect that does not fit would stand in the way
    // of every end of the run.
    check_contract(
        "EffectRef",
        &serde_json::json!({
            "effect_id": id, "run_id": run_id, "kind": effect.kind, "target": effect.target, "state": "prepared",
            "approval_id": effect.approval_id, "expected_before_sha256": effect.before_sha256,
            "expected_after_sha256": effect.after_sha256,
        }),
    )?;
    transaction.execute(
        "INSERT INTO effects (effect_id, run_id, approval_id, kind, target, expected_before_sha256,
                              expected_after_sha256, state, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'prepared', ?8)",
        params![
            id,
            run_id,
            effect.approval_id,
            effect.kind,
            effect.target,
            effect.before_sha256,
            effect.after_sha256,
            now
        ],
    )?;
    let digests = [&effect.before_sha256, &effect.after_sha256];
    let digests = digests.into_iter().flatten().map(String::as_str);
    blobs::refer(transaction, "run", run_id, digests)?;
    Ok(id)
}

/// What is known about an effect after it was dispatched.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    /// It happened.
    Confirmed,
    /// Nobody knows whether it happened, for example after a timeout. A timeout is never proof of failure.
    Unknown,
    /// It certainly did not happen: whoever would have done it never began. A failure after the beginning is `Unknown`.
    NotApplied,
}

/// Marks a prepared effect as dispatched. This is written before the external call starts.
pub fn dispatch(ledger: &Ledger, effect_id: &str, lease_epoch: i64) -> Result<EffectRecord> {
    ledger.write(|tx| dispatch_in(ledger, tx, None, effect_id, lease_epoch))
}

/// `dispatch` in a transaction of the caller, for the command path (decision 0002). With a run, the effect must belong
/// to it; otherwise it is `NotFound`, and nothing changes. A run that waits or reconciles dispatches nothing.
pub fn dispatch_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    run_id: Option<&str>,
    effect_id: &str,
    lease_epoch: i64,
) -> Result<EffectRecord> {
    let record = of_run(tx, run_id, effect_id)?;
    check_open_run(tx, &record.run_id, lease_epoch)?;
    if !allowed(record.state, EffectState::Dispatched) {
        return Err(transition_error(record.state, EffectState::Dispatched)?);
    }
    check_may_act(runs::load(tx, &record.run_id)?.state)?;
    set_state(tx, effect_id, EffectState::Dispatched, &ledger.now())?;
    get_in(tx, effect_id)
}

/// Marks a dispatched effect as confirmed.
pub fn confirm(ledger: &Ledger, effect_id: &str, lease_epoch: i64) -> Result<EffectRecord> {
    ledger.write_with(Space::Reserve, |tx| {
        settle_in(ledger, tx, None, effect_id, lease_epoch, Outcome::Confirmed)
    })
}

/// Marks an effect whose outcome is not known, for example after a timeout or a crash. Its run waits for
/// reconciliation.
pub fn mark_unknown(ledger: &Ledger, effect_id: &str, lease_epoch: i64) -> Result<EffectRecord> {
    ledger.write_with(Space::Reserve, |tx| {
        settle_in(ledger, tx, None, effect_id, lease_epoch, Outcome::Unknown)
    })
}

/// Marks an effect as `unknown` when its command has ended after the lease of its run. The lease of whoever ran it says nothing any more, but
/// that it runs no longer is known, and the places of its run are taken until then. What the ledger knows already stays.
pub fn give_up(ledger: &Ledger, effect_id: &str) -> Result<()> {
    ledger.write_with(Space::Reserve, |tx| {
        let record = get_in(tx, effect_id)?;
        if matches!(
            record.state,
            EffectState::Prepared | EffectState::Dispatched
        ) {
            let run = runs::load(tx, &record.run_id)?;
            set_unknown(tx, &run, effect_id, &ledger.now())?;
        }
        Ok(())
    })
}

/// Records the outcome of an effect in a transaction of the caller. With a run, the effect must belong to it. The run
/// may have ended in between: what happened is recorded all the same.
pub fn settle_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    run_id: Option<&str>,
    effect_id: &str,
    lease_epoch: i64,
    outcome: Outcome,
) -> Result<EffectRecord> {
    let now = ledger.now();
    let record = of_run(tx, run_id, effect_id)?;
    let run = check_lease(tx, &record.run_id, lease_epoch)?;
    // The step that is asked about. One that was never begun takes the way of an unknown one that somebody has looked at, both steps at once.
    let to = match outcome {
        Outcome::Confirmed => EffectState::Confirmed,
        Outcome::Unknown | Outcome::NotApplied => EffectState::Unknown,
    };
    if !allowed(record.state, to) {
        return Err(transition_error(record.state, to)?);
    }
    match outcome {
        Outcome::Confirmed => set_state(tx, effect_id, to, &now)?,
        Outcome::Unknown => set_unknown(tx, &run, effect_id, &now)?,
        // There is nothing left to look at, so the run goes on.
        Outcome::NotApplied => set_state(tx, effect_id, EffectState::Reconciled, &now)?,
    }
    get_in(tx, effect_id)
}

/// Nobody knows what became of this effect. Its run waits until somebody has looked, when it has not ended.
fn set_unknown(
    tx: &Transaction<'_>,
    run: &runs::RunRecord,
    effect_id: &str,
    now: &str,
) -> Result<()> {
    set_state(tx, effect_id, EffectState::Unknown, now)?;
    if !is_terminal(run.state) && run.state != RunState::Reconciling {
        tx.execute(
            "UPDATE runs SET state = 'reconciling', state_reason = 'effect_unknown', updated_at = ?2 WHERE run_id = ?1",
            params![run.run_id, now],
        )?;
        runs::insert_state_event(tx, &run.run_id, None, now)?;
    }
    Ok(())
}

/// The effect with this ID. With a run, the effect must belong to it: the effect of another run is as unknown to the
/// caller as one that does not exist.
fn of_run(tx: &Transaction<'_>, run_id: Option<&str>, effect_id: &str) -> Result<EffectRecord> {
    let record = get_in(tx, effect_id)?;
    if run_id.is_some_and(|run| run != record.run_id) {
        return Err(not_found(effect_id));
    }
    Ok(record)
}

/// The one answer for an effect that is not there and for one that the caller may not know of.
fn not_found(effect_id: &str) -> LedgerError {
    LedgerError::NotFound(format!("effect {effect_id}"))
}

/// A run that waits for a person, is paused or reconciles changes nothing outside: what it waits for comes first.
pub(crate) fn check_may_act(state: RunState) -> Result<()> {
    match state {
        RunState::Reconciling => Err(LedgerError::ReconcileRequired(
            "the run changes nothing more until its open effects are reconciled".into(),
        )),
        RunState::WaitingInput | RunState::WaitingApproval | RunState::Paused => {
            Err(LedgerError::InvalidTransition {
                from: text_of(&state)?,
                to: "effect".into(),
            })
        }
        _ => Ok(()),
    }
}

/// Reconciles an unknown effect after somebody has looked at the outside world.
pub fn reconcile(ledger: &Ledger, effect_id: &str) -> Result<EffectRecord> {
    ledger.write_with(Space::Reserve, |tx| {
        reconcile_in(ledger, tx, None, effect_id)
    })
}

/// Reconciles an effect in a transaction of its own, for the command path (decision 0002). With a run, the effect
/// must belong to it; otherwise it is `NotFound`, and nothing changes.
pub fn reconcile_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    run_id: Option<&str>,
    effect_id: &str,
) -> Result<EffectRecord> {
    let now = ledger.now();
    let record = of_run(tx, run_id, effect_id)?;
    if !allowed(record.state, EffectState::Reconciled) {
        return Err(transition_error(record.state, EffectState::Reconciled)?);
    }
    set_state(tx, effect_id, EffectState::Reconciled, &now)?;
    get_in(tx, effect_id)
}

/// Reads one effect.
pub fn get(ledger: &Ledger, effect_id: &str) -> Result<EffectRecord> {
    ledger.read(|connection| get_row(connection, effect_id))
}

/// All effects of a run, oldest first.
pub fn list_for_run(ledger: &Ledger, run_id: &str) -> Result<Vec<EffectRecord>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT effect_id FROM effects WHERE run_id = ?1 ORDER BY updated_at, effect_id",
        )?;
        let ids: Vec<String> = statement
            .query_map([run_id], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        ids.iter().map(|id| get_row(connection, id)).collect()
    })
}

pub(crate) fn set_state(
    tx: &Transaction<'_>,
    effect_id: &str,
    to: EffectState,
    now: &str,
) -> Result<()> {
    tx.execute(
        "UPDATE effects SET state = ?2, updated_at = ?3 WHERE effect_id = ?1",
        params![effect_id, text_of(&to)?, now],
    )?;
    Ok(())
}

/// What may still be written about an effect: its outcome, by the worker that holds the lease of the run. The run may
/// have ended in between: a cancel does not undo what was dispatched, so what happened is recorded all the same.
fn check_lease(tx: &Transaction<'_>, run_id: &str, lease_epoch: i64) -> Result<RunRecord> {
    let run = runs::load(tx, run_id)?;
    if run.lease_epoch != lease_epoch {
        return Err(LedgerError::StaleLease);
    }
    Ok(run)
}

/// What a new effect needs, and one that is about to be dispatched: the lease of a run that has not ended.
pub(crate) fn check_open_run(tx: &Transaction<'_>, run_id: &str, lease_epoch: i64) -> Result<()> {
    let run = check_lease(tx, run_id, lease_epoch)?;
    if is_terminal(run.state) {
        return Err(LedgerError::InvalidTransition {
            from: text_of(&run.state)?,
            to: "effect".into(),
        });
    }
    Ok(())
}

fn transition_error(from: EffectState, to: EffectState) -> Result<LedgerError> {
    Ok(LedgerError::InvalidTransition {
        from: text_of(&from)?,
        to: text_of(&to)?,
    })
}

/// Reads one effect inside a transaction. Use `get` outside one.
pub(crate) fn get_in(transaction: &Transaction<'_>, effect_id: &str) -> Result<EffectRecord> {
    get_row(transaction, effect_id)
}

fn get_row(connection: &rusqlite::Connection, effect_id: &str) -> Result<EffectRecord> {
    let row = connection
        .query_row(
            "SELECT run_id, approval_id, kind, target, expected_before_sha256, expected_after_sha256, state, updated_at
             FROM effects WHERE effect_id = ?1",
            [effect_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, String>(7)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| not_found(effect_id))?;
    Ok(EffectRecord {
        effect_id: effect_id.to_owned(),
        run_id: row.0,
        approval_id: row.1,
        kind: row.2,
        target: row.3,
        before_sha256: row.4,
        after_sha256: row.5,
        state: enum_of(&row.6)?,
        updated_at: row.7,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_effect_table_allows_only_the_documented_path() {
        use EffectState::{Confirmed, Dispatched, Prepared, Reconciled, Unknown};
        assert!(allowed(Prepared, Dispatched));
        assert!(allowed(Dispatched, Unknown));
        assert!(allowed(Unknown, Reconciled));
        assert!(!allowed(Confirmed, Unknown), "a confirmed effect is final");
        assert!(
            !allowed(Prepared, Confirmed),
            "confirmation needs a dispatch first"
        );
        assert!(
            !allowed(Unknown, Dispatched),
            "an unknown effect is not sent again"
        );
    }
}
