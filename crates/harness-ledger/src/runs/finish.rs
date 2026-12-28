//! Moves that end a run or change its state on purpose: transition, finish and cancel.
//!
//! A run ends with a receipt that is written once. `succeeded` needs every required check passed, no open
//! effect and no pending approval (decision 0002, "States").

use super::EventDraft;
use super::{Answer, CommandKey, RunRecord, allowed, commands, is_terminal, load};
use crate::codec::{enum_of, text_of, to_json};
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use crate::used::Used;
use harness_protocol::contracts_generated::run_generated::RunEventType;
use harness_protocol::contracts_generated::run_generated::{ResultReceipt, RunState};
use harness_protocol::decode::decode;
use rusqlite::{Connection, Transaction, params};

/// A change to a state that does not end the run: waiting, pausing, reconciling or running again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransitionRun {
    /// The run.
    pub run_id: String,
    /// The lease epoch the caller holds. An older epoch is refused.
    pub lease_epoch: i64,
    /// The new state. It must not be terminal; use `finish` or `cancel` for those.
    pub to: RunState,
    /// Why the run moves, as a state reason. It is optional.
    pub reason: Option<String>,
}

/// The end of a run: the receipt that says how it ended.
#[derive(Debug, Clone)]
pub struct FinishRun {
    /// Who ends the run, and the ID of the command.
    pub key: CommandKey,
    /// The lease epoch the caller holds.
    pub lease_epoch: i64,
    /// The receipt. Its terminal state is the new state of the run.
    pub receipt: ResultReceipt,
}

/// A request to cancel a run that has not ended.
#[derive(Debug, Clone)]
pub struct CancelRun {
    /// Who cancels the run, and the ID of the command.
    pub key: CommandKey,
    /// The run.
    pub run_id: String,
    /// Why the run is cancelled, as a state reason such as `user_cancelled`.
    pub reason: String,
    /// What the person wrote about the cancel, at most 500 characters. It is kept in the run's event, not in
    /// the state reason.
    pub note: Option<String>,
}

/// The most characters of a cancel note.
pub const MAX_NOTE_CHARS: usize = 500;

/// Moves a run to a state that does not end it.
pub fn transition(ledger: &Ledger, request: &TransitionRun) -> Result<RunRecord> {
    if is_terminal(request.to) {
        return Err(LedgerError::ContractRule {
            path: "/to".into(),
            message: "a terminal state is set with a receipt, by finish or cancel".into(),
        });
    }
    if let Some(reason) = &request.reason {
        validate_reason(reason)?;
    }
    let now = ledger.now();
    ledger.write(|tx| {
        let record = load(tx, &request.run_id)?;
        check_epoch(&record, request.lease_epoch)?;
        if !allowed(record.state, request.to) {
            return Err(invalid(record.state, request.to)?);
        }
        check_reconciled(tx, &record, request.to)?;
        tx.execute(
            "UPDATE runs SET state = ?2, state_reason = ?3, updated_at = ?4 WHERE run_id = ?1",
            params![request.run_id, text_of(&request.to)?, request.reason, now],
        )?;
        super::events::insert_state_event(tx, &request.run_id, None, &now)?;
        load(tx, &request.run_id)
    })
}

/// Ends a run with its receipt. The same command again returns the first answer.
pub fn finish(ledger: &Ledger, request: &FinishRun) -> Result<Answer<RunRecord>> {
    finish_with(ledger, request, None)
}

/// `finish`, and what the run used, when its worker says it. Both stand in one transaction.
pub fn finish_with(
    ledger: &Ledger,
    request: &FinishRun,
    used: Option<&Used>,
) -> Result<Answer<RunRecord>> {
    if let Some(used) = used {
        used.check()?;
    }
    let run_id = request.receipt.run_id.0.clone();
    let receipt_value = to_json(&request.receipt)?;
    decode::<ResultReceipt>(&receipt_value)?;
    let mut asked = serde_json::json!({
        "kind": "finish",
        "lease_epoch": request.lease_epoch,
        "receipt": receipt_value,
    });
    if let Some(used) = used {
        asked["used"] = to_json(used)?;
    }
    let digest = super::request_digest(&asked);
    let now = ledger.now();
    let now_ms = ledger.now_ms();
    // The reserve is kept for this: a run that has begun can always end with its receipt.
    ledger.write_with(Space::Reserve, |tx| {
        if let Some(stored) = commands::lookup(tx, &request.key, "run.finish", &digest)? {
            return Ok(stored);
        }
        let mut record = load(tx, &run_id)?;
        check_epoch(&record, request.lease_epoch)?;
        // It comes before the terminal event, so that a follower that stops at the terminal event has it.
        if let Some(used) = used {
            let draft = EventDraft {
                event_type: RunEventType::Status,
                payload: serde_json::json!({"phase": "used", "used": to_json(used)?}),
                handle: None,
                correlation_id: None,
            };
            super::insert_event(tx, &record, &draft, None, &now)?;
            record = load(tx, &run_id)?;
            if super::is_real_work(&super::origins_in(tx, &run_id)?) {
                crate::used::count_in(tx, &run_id, used, now_ms)?;
            }
        }
        let to: RunState = enum_of(&text_of(&request.receipt.terminal_state)?)?;
        end_run(tx, &record, to, &request.receipt, &now)?;
        super::below::end_below(tx, &run_id, &now)?;
        check_account(tx, &record, &request.receipt)?;
        let ended = load(tx, &run_id)?;
        commands::store(tx, &request.key, "run.finish", &digest, &ended, &now)?;
        Ok(commands::fresh(ended))
    })
}

/// Cancels a run that has not ended. The ledger writes the receipt: nothing was checked, and the open
/// effects are listed so that somebody can reconcile them.
pub fn cancel(ledger: &Ledger, request: &CancelRun) -> Result<Answer<RunRecord>> {
    validate_reason(&request.reason)?;
    if request
        .note
        .as_deref()
        .is_some_and(|note| note.chars().count() > MAX_NOTE_CHARS)
    {
        return Err(LedgerError::ContractRule {
            path: "/reason".into(),
            message: "a cancel note is at most 500 characters".into(),
        });
    }
    let digest = super::request_digest(&serde_json::json!({
        "kind": "cancel",
        "run_id": request.run_id,
        "reason": request.reason,
        "note": request.note,
    }));
    let now = ledger.now();
    // The reserve is kept for this: a run that has begun can always end with its receipt.
    ledger.write_with(Space::Reserve, |tx| {
        if let Some(stored) = commands::lookup(tx, &request.key, "run.cancel", &digest)? {
            return Ok(stored);
        }
        let record = load(tx, &request.run_id)?;
        // The note comes before the terminal event, so that a follower that stops at the terminal event has it.
        if let Some(note) = &request.note {
            let draft = EventDraft {
                event_type: RunEventType::Status,
                payload: serde_json::json!({"cancel_note": note}),
                handle: None,
                correlation_id: None,
            };
            super::insert_event(tx, &record, &draft, None, &now)?;
        }
        end_by_kernel(
            tx,
            &request.run_id,
            RunState::Cancelled,
            &request.reason,
            &now,
        )?;
        let ended = load(tx, &request.run_id)?;
        commands::store(tx, &request.key, "run.cancel", &digest, &ended, &now)?;
        Ok(commands::fresh(ended))
    })
}

/// Ends a run with a receipt that the kernel writes itself, and what still works below it.
pub(crate) fn end_by_kernel(
    tx: &Transaction<'_>,
    run_id: &str,
    to: RunState,
    reason: &str,
    now: &str,
) -> Result<()> {
    end_alone(tx, run_id, to, reason, now)?;
    super::below::end_below(tx, run_id, now)
}

/// Ends this run and no other one, with a receipt of the kernel: nothing was checked, the use is unknown, and the open
/// effects are listed so that somebody can reconcile them.
pub(super) fn end_alone(
    tx: &Transaction<'_>,
    run_id: &str,
    to: RunState,
    reason: &str,
    now: &str,
) -> Result<()> {
    let record = load(tx, run_id)?;
    let receipt: ResultReceipt = decode(&serde_json::json!({
        "run_id": run_id,
        "terminal_state": text_of(&to)?,
        "state_reason": reason,
        "checks": [],
        "evidence": [],
        "base_revision": record.base_revision,
        "approvals": used_approvals(tx, run_id)?,
        "outstanding_effects": open_effect_refs(tx, run_id)?,
        "started_utc": record.created_at,
        "finished_utc": now,
        "usage": {
            "input_uncached_tokens": null,
            "input_cached_tokens": null,
            "output_tokens": null,
            "cost_usd": null
        },
        "corrections": [],
        "rollback_available": false
    }))?;
    end_run(tx, &record, to, &receipt, now)
}

/// Writes the receipt and the terminal state of a run, once. The rules of the receipt are checked first.
fn end_run(
    tx: &Transaction<'_>,
    record: &RunRecord,
    to: RunState,
    receipt: &ResultReceipt,
    now: &str,
) -> Result<()> {
    if is_terminal(record.state) || !allowed(record.state, to) {
        return Err(invalid(record.state, to)?);
    }
    if record.receipt.is_some() {
        return Err(invalid(record.state, to)?);
    }
    let reason = receipt.state_reason.as_ref().map(|reason| reason.0.clone());
    if to != RunState::Succeeded {
        if reason.is_none() {
            return Err(LedgerError::ContractRule {
                path: "/state_reason".into(),
                message: "a receipt that is not succeeded needs a state reason".into(),
            });
        }
    } else {
        check_success(tx, record, receipt, now)?;
    }
    let text = crate::codec::canonical(&to_json(receipt)?);
    let changed = tx.execute(
        "UPDATE runs SET state = ?2, state_reason = ?3, receipt_json = ?4, updated_at = ?5
         WHERE run_id = ?1 AND receipt_json IS NULL",
        params![record.run_id, text_of(&to)?, reason, text, now],
    )?;
    if changed != 1 {
        return Err(invalid(record.state, to)?);
    }
    crate::blobs::refer_in(tx, "run", &record.run_id, [&to_json(receipt)?])?;
    // The terminal event is written in the same transaction as the state: `done` for a run that succeeded, `error`
    // for every other end. Its payload says the terminal state and, when there is one, the state reason.
    let kind = if to == RunState::Succeeded {
        RunEventType::Done
    } else {
        RunEventType::Error
    };
    let mut payload = serde_json::json!({ "terminal_state": text_of(&to)? });
    if let Some(reason) = &reason {
        payload["state_reason"] = serde_json::json!(reason);
    }
    let draft = EventDraft {
        event_type: kind,
        payload,
        handle: None,
        correlation_id: None,
    };
    super::insert_event(tx, record, &draft, None, now)?;
    Ok(())
}

/// What the receipt of a worker says about the run must be what the ledger knows: the open effects with their states, the
/// approvals that were used, and the base. A person decides from the receipt what is still to be looked at.
fn check_account(tx: &Transaction<'_>, record: &RunRecord, receipt: &ResultReceipt) -> Result<()> {
    let differs = |path: &str, message: &str| {
        Err(LedgerError::ContractRule {
            path: path.into(),
            message: message.into(),
        })
    };
    let told = to_json(&receipt.outstanding_effects)?;
    let mut told = told.as_array().cloned().unwrap_or_default();
    told.sort_by_key(|effect| effect["effect_id"].as_str().map(str::to_owned));
    if told != open_effect_refs(tx, &record.run_id)? {
        return differs(
            "/outstanding_effects",
            "the receipt must list the open effects of the run as the ledger has them",
        );
    }
    let mut approvals: Vec<String> = receipt.approvals.iter().map(|id| id.0.clone()).collect();
    approvals.sort();
    let mut used = used_approvals(tx, &record.run_id)?;
    used.sort();
    if approvals != used {
        return differs(
            "/approvals",
            "the receipt must list the approvals that the run used",
        );
    }
    if to_json(&receipt.base_revision)? != to_json(&record.base_revision)? {
        return differs(
            "/base_revision",
            "the receipt must name the base from which the run started",
        );
    }
    Ok(())
}

/// The rules of success: every required check passed, no other one failed, no effect open and no approval pending. What a run below did counts too, because
/// it is a part of the task that is called done here.
fn check_success(
    tx: &Transaction<'_>,
    record: &RunRecord,
    receipt: &ResultReceipt,
    now: &str,
) -> Result<()> {
    for check in &record.contract.acceptance_checks {
        let ended = |wanted: &str| {
            receipt.checks.iter().any(|result| {
                result.check_id == check.check_id
                    && text_of(&result.outcome).is_ok_and(|text| text == wanted)
            })
        };
        // One that is not required may be left out. When it was made and is red, that counts.
        if ended("failed") || check.required && !ended("passed") {
            return Err(LedgerError::ContractRule {
                path: "/checks".into(),
                message: format!("check {} did not pass", check.check_id.0),
            });
        }
    }
    let with_open_effect = if open_effects(tx, &record.run_id)? > 0 {
        Some(record.run_id.clone())
    } else {
        super::below::with_open_effect(tx, &record.run_id)?
    };
    if let Some(run_id) = with_open_effect {
        return Err(LedgerError::ReconcileRequired(format!(
            "run {run_id} has effects that are not confirmed or reconciled"
        )));
    }
    // An approval whose time has passed waits for nobody, also before anything has marked it as expired.
    let pending: i64 = tx.query_row(
        "SELECT count(*) FROM pending_approvals WHERE run_id = ?1 AND status = 'pending' AND expires_at_utc > ?2",
        [&record.run_id, now],
        |row| row.get(0),
    )?;
    if pending > 0 {
        return Err(LedgerError::ApprovalRequired(format!(
            "run {} has {pending} approval(s) pending",
            record.run_id
        )));
    }
    Ok(())
}

/// A run leaves reconciliation only when none of its effects is open. Otherwise its worker could go on, and do again
/// what may have happened already.
pub(crate) fn check_reconciled(
    tx: &Transaction<'_>,
    record: &RunRecord,
    to: RunState,
) -> Result<()> {
    if record.state == RunState::Reconciling
        && to != RunState::Reconciling
        && open_effects(tx, &record.run_id)? > 0
    {
        return Err(LedgerError::ReconcileRequired(format!(
            "run {} still has effects that are not reconciled",
            record.run_id
        )));
    }
    Ok(())
}

/// Effects that are still prepared, dispatched or unknown.
pub(crate) fn open_effects(connection: &Connection, run_id: &str) -> Result<i64> {
    Ok(connection.query_row(
        "SELECT count(*) FROM effects WHERE run_id = ?1 AND state IN ('prepared', 'dispatched', 'unknown')",
        [run_id],
        |row| row.get(0),
    )?)
}

/// The approvals that the run used, for its receipt.
fn used_approvals(connection: &Connection, run_id: &str) -> Result<Vec<String>> {
    let mut statement = connection.prepare(
        "SELECT approval_id FROM pending_approvals WHERE run_id = ?1 AND consumed_at_utc IS NOT NULL
         ORDER BY consumed_at_utc, approval_id",
    )?;
    Ok(statement
        .query_map([run_id], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

/// The open effects as they appear in a receipt.
fn open_effect_refs(connection: &Connection, run_id: &str) -> Result<Vec<serde_json::Value>> {
    let mut statement = connection.prepare(
        "SELECT effect_id, kind, target, state, approval_id, expected_before_sha256, expected_after_sha256
         FROM effects WHERE run_id = ?1 AND state IN ('prepared', 'dispatched', 'unknown') ORDER BY effect_id",
    )?;
    let rows = statement.query_map([run_id], |row| {
        let mut effect = serde_json::Map::new();
        effect.insert("effect_id".into(), row.get::<_, String>(0)?.into());
        effect.insert("run_id".into(), run_id.into());
        effect.insert("kind".into(), row.get::<_, String>(1)?.into());
        effect.insert("target".into(), row.get::<_, String>(2)?.into());
        effect.insert("state".into(), row.get::<_, String>(3)?.into());
        // Optional fields are left out when they are empty, never written as null.
        let optional = [
            (4, "approval_id"),
            (5, "expected_before_sha256"),
            (6, "expected_after_sha256"),
        ];
        for (index, name) in optional {
            if let Some(value) = row.get::<_, Option<String>>(index)? {
                effect.insert(name.into(), value.into());
            }
        }
        Ok(serde_json::Value::Object(effect))
    })?;
    let mut found = Vec::new();
    for row in rows {
        found.push(row?);
    }
    Ok(found)
}

fn check_epoch(record: &RunRecord, epoch: i64) -> Result<()> {
    if record.lease_epoch == epoch {
        Ok(())
    } else {
        Err(LedgerError::StaleLease)
    }
}

pub(crate) fn validate_reason(reason: &str) -> Result<()> {
    decode::<harness_protocol::contracts_generated::run_generated::StateReason>(
        &serde_json::Value::String(reason.to_owned()),
    )
    .map(|_| ())
    .map_err(LedgerError::from)
}

fn invalid(from: RunState, to: RunState) -> Result<LedgerError> {
    Ok(LedgerError::InvalidTransition {
        from: text_of(&from)?,
        to: text_of(&to)?,
    })
}
