//! Effects: work outside the ledger, such as a file write or a remote merge (plan Appendix A and H1).
//! `prepared` → `dispatched` → `confirmed` or `unknown` → `reconciled`. A timeout is never proof of failure.

use crate::blobs;
use crate::codec::{enum_of, text_of};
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
        let id = insert_prepared(ledger, tx, run_id, effect, &now)?;
        get_in(tx, &id)
    })
}

/// Inserts an effect in state `prepared`. The caller holds the transaction and has checked the run.
pub(crate) fn insert_prepared(
    ledger: &Ledger,
    transaction: &Transaction<'_>,
    run_id: &str,
    effect: &NewEffect,
    now: &str,
) -> Result<String> {
    let id = ledger.new_id("effect");
    check_contract(&id, run_id, effect)?;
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

/// Checks a new effect against the contract `EffectRef`. The receipt of the run lists its open effects as this type, so
/// an effect that does not fit would stand in the way of every end of the run.
fn check_contract(id: &str, run_id: &str, effect: &NewEffect) -> Result<()> {
    let mut value = serde_json::json!({
        "effect_id": id, "run_id": run_id, "kind": effect.kind, "target": effect.target, "state": "prepared",
    });
    let optional = [
        ("approval_id", &effect.approval_id),
        ("expected_before_sha256", &effect.before_sha256),
        ("expected_after_sha256", &effect.after_sha256),
    ];
    for (name, text) in optional {
        if let Some(text) = text {
            value[name] = serde_json::json!(text);
        }
    }
    harness_protocol::validate("EffectRef", &value).map_err(LedgerError::from)
}

/// Marks a prepared effect as dispatched. This is written before the external call starts.
pub fn dispatch(ledger: &Ledger, effect_id: &str, lease_epoch: i64) -> Result<EffectRecord> {
    move_state(ledger, effect_id, lease_epoch, EffectState::Dispatched)
}

/// Marks a dispatched effect as confirmed.
pub fn confirm(ledger: &Ledger, effect_id: &str, lease_epoch: i64) -> Result<EffectRecord> {
    move_state(ledger, effect_id, lease_epoch, EffectState::Confirmed)
}

/// Marks an effect whose outcome is not known, for example after a timeout or a crash. Its run waits for
/// reconciliation.
pub fn mark_unknown(ledger: &Ledger, effect_id: &str, lease_epoch: i64) -> Result<EffectRecord> {
    let now = ledger.now();
    ledger.write_with(Space::Reserve, |tx| {
        let record = get_in(tx, effect_id)?;
        check_lease(tx, &record.run_id, lease_epoch)?;
        if !allowed(record.state, EffectState::Unknown) {
            return Err(transition_error(record.state, EffectState::Unknown)?);
        }
        set_state(tx, effect_id, EffectState::Unknown, &now)?;
        let run = runs::load(tx, &record.run_id)?;
        if !is_terminal(run.state) && run.state != RunState::Reconciling {
            tx.execute(
                "UPDATE runs SET state = 'reconciling', state_reason = 'effect_unknown', updated_at = ?2 WHERE run_id = ?1",
                params![record.run_id, now],
            )?;
            runs::insert_state_event(tx, &record.run_id, None, &now)?;
        }
        get_in(tx, effect_id)
    })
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
    let record = get_in(tx, effect_id)?;
    if run_id.is_some_and(|run| run != record.run_id) {
        return Err(LedgerError::NotFound(
            "no effect of this run has this ID".into(),
        ));
    }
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

fn move_state(
    ledger: &Ledger,
    effect_id: &str,
    lease_epoch: i64,
    to: EffectState,
) -> Result<EffectRecord> {
    let now = ledger.now();
    // A dispatch begins something new. A confirmation is the outcome of what was dispatched.
    let space = if to == EffectState::Confirmed {
        Space::Reserve
    } else {
        Space::Normal
    };
    ledger.write_with(space, |tx| {
        let record = get_in(tx, effect_id)?;
        if to == EffectState::Dispatched {
            check_open_run(tx, &record.run_id, lease_epoch)?;
        } else {
            check_lease(tx, &record.run_id, lease_epoch)?;
        }
        if !allowed(record.state, to) {
            return Err(transition_error(record.state, to)?);
        }
        set_state(tx, effect_id, to, &now)?;
        get_in(tx, effect_id)
    })
}

fn set_state(tx: &Transaction<'_>, effect_id: &str, to: EffectState, now: &str) -> Result<()> {
    tx.execute(
        "UPDATE effects SET state = ?2, updated_at = ?3 WHERE effect_id = ?1",
        params![effect_id, text_of(&to)?, now],
    )?;
    Ok(())
}

/// The run must exist, be open and be held with the lease the caller has.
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
        .ok_or_else(|| LedgerError::NotFound(format!("effect {effect_id}")))?;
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
