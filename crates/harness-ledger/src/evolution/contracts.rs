//! Change contracts: what a change is expected to fix and risk, its cost and time, and how to undo it. The
//! result is written once, so the prediction can be compared with what happened (plan §10.1 and Appendix A).

use crate::blobs;
use crate::codec::{canonical, parse_stored};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// A contract to write for a candidate.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewContract {
    /// The candidate it belongs to.
    pub candidate_id: String,
    /// The weakness it addresses.
    pub weakness: String,
    /// What it is expected to fix.
    pub expected_fixes: Vec<String>,
    /// What it is expected to risk.
    pub expected_risks: Vec<String>,
    /// The expected change in cost in US dollars.
    pub expected_cost_delta: Option<f64>,
    /// The expected change in time, in seconds.
    pub expected_time_delta: Option<f64>,
    /// How to undo it, as JSON.
    pub undo: Value,
}

/// Writes the contract of a candidate. Only one per candidate.
pub fn write(ledger: &Ledger, input: &NewContract) -> Result<()> {
    ledger.write(|tx| {
        let exists = tx
            .query_row(
                "SELECT candidate_id FROM evolution_candidates WHERE candidate_id = ?1",
                [&input.candidate_id],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(LedgerError::NotFound(format!("candidate {}", input.candidate_id)));
        }
        let taken: i64 = tx.query_row(
            "SELECT count(*) FROM change_contracts WHERE candidate_id = ?1",
            [&input.candidate_id],
            |row| row.get(0),
        )?;
        if taken > 0 {
            return Err(LedgerError::CommandConflict);
        }
        tx.execute(
            "INSERT INTO change_contracts (candidate_id, weakness, expected_fixes_json, expected_risks_json,
                 expected_cost_delta, expected_time_delta, undo_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                input.candidate_id,
                input.weakness,
                canonical(&json!(input.expected_fixes)),
                canonical(&json!(input.expected_risks)),
                input.expected_cost_delta,
                input.expected_time_delta,
                canonical(&input.undo)
            ],
        )?;
        blobs::refer_in(tx, "evidence", &input.candidate_id, [&input.undo])
    })
}

/// Writes the measured result next to the prediction, once.
pub fn record_result(ledger: &Ledger, candidate_id: &str, result: &Value) -> Result<()> {
    ledger.write(|tx| {
        let changed = tx.execute(
            "UPDATE change_contracts SET result_json = ?2 WHERE candidate_id = ?1 AND result_json IS NULL",
            params![candidate_id, canonical(result)],
        )?;
        if changed == 1 {
            return blobs::refer_in(tx, "evidence", candidate_id, [result]);
        }
        let exists: i64 = tx.query_row(
            "SELECT count(*) FROM change_contracts WHERE candidate_id = ?1",
            [candidate_id],
            |row| row.get(0),
        )?;
        if exists == 0 {
            Err(LedgerError::NotFound(format!("contract of {candidate_id}")))
        } else {
            Err(LedgerError::CommandConflict)
        }
    })
}

/// Reads the stored contract of a candidate as JSON, with its result if written.
pub fn read(ledger: &Ledger, candidate_id: &str) -> Result<Value> {
    ledger.read(|connection| {
        let row = connection
            .query_row(
                "SELECT weakness, expected_fixes_json, expected_risks_json, expected_cost_delta, expected_time_delta,
                        undo_json, result_json FROM change_contracts WHERE candidate_id = ?1",
                [candidate_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<f64>>(3)?,
                        row.get::<_, Option<f64>>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, Option<String>>(6)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| LedgerError::NotFound(format!("contract of {candidate_id}")))?;
        Ok(json!({
            "weakness": row.0,
            "expected_fixes": parse_stored(&row.1)?,
            "expected_risks": parse_stored(&row.2)?,
            "expected_cost_delta": row.3,
            "expected_time_delta": row.4,
            "undo": parse_stored(&row.5)?,
            "result": row.6.as_deref().map(parse_stored).transpose()?,
        }))
    })
}
