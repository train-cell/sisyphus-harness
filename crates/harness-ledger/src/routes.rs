//! Route decisions: which provider or model a step used, why, and what a shadow rule would have chosen
//! (plan §8.2 and Appendix A "Route decisions"). A decision is written once per run and step.

use crate::codec::{canonical, digest, parse_stored, to_json};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// A decision to record.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewDecision {
    /// The run.
    pub run_id: String,
    /// The step within the run.
    pub step: i64,
    /// The class of task.
    pub task_class: String,
    /// The routes that were eligible, as names.
    pub eligible: Vec<String>,
    /// The route that was chosen. It must be one of the eligible routes.
    pub selected: String,
    /// Why it was chosen.
    pub reason: String,
    /// What a candidate rule would have chosen, when it runs in shadow mode.
    pub shadow_choice: Option<String>,
    /// The estimate, before the call.
    pub estimate: Option<Value>,
    /// The actual figures, written after the call.
    pub actual: Option<Value>,
}

/// A stored decision.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DecisionRecord {
    /// The run.
    pub run_id: String,
    /// The step.
    pub step: i64,
    /// The task class.
    pub task_class: String,
    /// The eligible routes.
    pub eligible: Vec<String>,
    /// The chosen route.
    pub selected: String,
    /// The reason.
    pub reason: String,
    /// The shadow choice.
    pub shadow_choice: Option<String>,
    /// The estimate.
    pub estimate: Option<Value>,
    /// The actual figures.
    pub actual: Option<Value>,
}

/// Records a decision. The same step with the same content returns the stored one; other content conflicts.
/// The chosen route must be one that was eligible, so an explicit or local-only choice cannot be widened.
pub fn record(ledger: &Ledger, input: &NewDecision) -> Result<(DecisionRecord, bool)> {
    if !input.eligible.contains(&input.selected) {
        return Err(LedgerError::ContractRule {
            path: "/selected".into(),
            message: "the chosen route was not eligible".into(),
        });
    }
    let content = digest(&to_json(input)?);
    ledger.write(|tx| {
        let existing: Option<(String, i64)> = tx
            .query_row(
                "SELECT run_id, step FROM route_decisions WHERE run_id = ?1 AND step = ?2",
                params![input.run_id, input.step],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((run, step)) = existing {
            let stored = load(tx, &run, step)?;
            return if digest(&to_json(&as_input(&stored))?) == content {
                Ok((stored, true))
            } else {
                Err(LedgerError::CommandConflict)
            };
        }
        tx.execute(
            "INSERT INTO route_decisions (run_id, step, task_class, eligible_json, selected, reason, shadow_choice,
                 estimate_json, actual_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                input.run_id,
                input.step,
                input.task_class,
                canonical(&json!(input.eligible)),
                input.selected,
                input.reason,
                input.shadow_choice,
                input.estimate.as_ref().map(canonical),
                input.actual.as_ref().map(canonical)
            ],
        )?;
        Ok((load(tx, &input.run_id, input.step)?, false))
    })
}

/// Writes the actual figures of a decision, once.
pub fn set_actual(
    ledger: &Ledger,
    run_id: &str,
    step: i64,
    actual: &Value,
) -> Result<DecisionRecord> {
    ledger.write(|tx| {
        let current = load(tx, run_id, step)?;
        if current.actual.is_some() {
            return Err(LedgerError::CommandConflict);
        }
        tx.execute(
            "UPDATE route_decisions SET actual_json = ?3 WHERE run_id = ?1 AND step = ?2",
            params![run_id, step, canonical(actual)],
        )?;
        load(tx, run_id, step)
    })
}

/// The decisions of a run, in step order.
pub fn list(ledger: &Ledger, run_id: &str) -> Result<Vec<DecisionRecord>> {
    ledger.read(|connection| {
        let mut statement = connection
            .prepare("SELECT step FROM route_decisions WHERE run_id = ?1 ORDER BY step")?;
        let steps: Vec<i64> = statement
            .query_map([run_id], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        steps
            .iter()
            .map(|step| load(connection, run_id, *step))
            .collect()
    })
}

fn as_input(stored: &DecisionRecord) -> NewDecision {
    NewDecision {
        run_id: stored.run_id.clone(),
        step: stored.step,
        task_class: stored.task_class.clone(),
        eligible: stored.eligible.clone(),
        selected: stored.selected.clone(),
        reason: stored.reason.clone(),
        shadow_choice: stored.shadow_choice.clone(),
        estimate: stored.estimate.clone(),
        actual: stored.actual.clone(),
    }
}

fn load(connection: &rusqlite::Connection, run_id: &str, step: i64) -> Result<DecisionRecord> {
    let row = connection.query_row(
        "SELECT task_class, eligible_json, selected, reason, shadow_choice, estimate_json, actual_json
         FROM route_decisions WHERE run_id = ?1 AND step = ?2",
        params![run_id, step],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<String>>(6)?,
            ))
        },
    )?;
    Ok(DecisionRecord {
        run_id: run_id.to_owned(),
        step,
        task_class: row.0,
        eligible: serde_json::from_value(parse_stored(&row.1)?)
            .map_err(|e| LedgerError::Corrupt(e.to_string()))?,
        selected: row.2,
        reason: row.3,
        shadow_choice: row.4,
        estimate: row.5.as_deref().map(parse_stored).transpose()?,
        actual: row.6.as_deref().map(parse_stored).transpose()?,
    })
}
