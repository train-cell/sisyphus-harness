//! Trials: every experiment on a part of the harness (plan §10.6). The row is written before the trial begins, in the
//! transaction that asks the limits, so two schedulers cannot both take the last one.

use crate::codec::{check_id, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::runs::{self, is_terminal};
use rusqlite::{Transaction, params};
use serde::{Deserialize, Serialize};

/// A trial that somebody wants to begin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewTrial {
    /// The case: failures with one cause.
    pub cluster_id: String,
    pub artifact_id: String,
    /// `evolution` for a change, `growth` for a new part.
    pub part: String,
    /// The run that asks for it.
    pub run_id: String,
}

/// A trial that has begun.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrialRecord {
    pub trial_id: String,
    pub cluster_id: String,
    pub artifact_id: String,
    pub begun_at_ms: i64,
}

/// What was tried before.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct History {
    /// Trials of the same case, ever, however its name is written.
    pub of_cluster: i64,
    /// The last trial of the same artifact.
    pub last_of_artifact_ms: Option<i64>,
    /// Trials of any kind since the day began.
    pub since_day_start: i64,
}

/// Begins a trial when `rule` allows it.
pub fn begin_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    new: &NewTrial,
    day_start_ms: i64,
    rule: impl FnOnce(&History) -> Result<()>,
) -> Result<TrialRecord> {
    check_id("/trial/cluster_id", &new.cluster_id)?;
    // Nobody works for a run that has ended, so nothing begins in its name.
    let asking = runs::load(tx, &new.run_id)?;
    if is_terminal(asking.state) {
        return Err(LedgerError::InvalidTransition {
            from: text_of(&asking.state)?,
            to: "trial".into(),
        });
    }
    let history = History {
        of_cluster: tx.query_row(
            "SELECT count(*) FROM trials WHERE cluster_id = ?1 COLLATE NOCASE",
            [&new.cluster_id],
            |row| row.get(0),
        )?,
        last_of_artifact_ms: tx.query_row(
            "SELECT max(begun_at_ms) FROM trials WHERE artifact_id = ?1",
            [&new.artifact_id],
            |row| row.get(0),
        )?,
        since_day_start: tx.query_row(
            "SELECT count(*) FROM trials WHERE begun_at_ms >= ?1",
            [day_start_ms],
            |row| row.get(0),
        )?,
    };
    rule(&history)?;
    let record = TrialRecord {
        trial_id: ledger.new_id("trial"),
        cluster_id: new.cluster_id.clone(),
        artifact_id: new.artifact_id.clone(),
        begun_at_ms: ledger.now_ms(),
    };
    tx.execute(
        "INSERT INTO trials (trial_id, cluster_id, artifact_id, part, run_id, begun_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            record.trial_id,
            record.cluster_id,
            record.artifact_id,
            new.part,
            new.run_id,
            record.begun_at_ms
        ],
    )?;
    Ok(record)
}
