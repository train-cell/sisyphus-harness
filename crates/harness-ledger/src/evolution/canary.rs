//! Canary: a candidate runs for a share of new sessions, and what they show decides whether it is kept, rolled
//! back or left undecided (plan §10.4). `rollout` writes the row, and `look` compares the sessions.

use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

/// The verdicts that a canary may end with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// Keep it.
    Keep,
    /// Roll it back.
    RollBack,
    /// Not clear yet.
    Undecided,
}

/// The state of a canary.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CanaryRecord {
    /// The candidate.
    pub candidate_id: String,
    /// The share of new sessions, from 0 to 1.
    pub share: f64,
    /// When it started.
    pub started_utc: String,
    /// Sessions on the old version.
    pub sessions_old: i64,
    /// Sessions on the new version.
    pub sessions_new: i64,
    /// The pilot project, if any.
    pub pilot_project_id: Option<String>,
    /// The verdict, if one was given.
    pub verdict: Option<Verdict>,
}

/// Reads the canary of a candidate.
pub fn get(ledger: &Ledger, candidate_id: &str) -> Result<CanaryRecord> {
    ledger.read(|connection| load_on(connection, candidate_id))
}

fn load_on(connection: &rusqlite::Connection, id: &str) -> Result<CanaryRecord> {
    connection
        .query_row(
            "SELECT candidate_id, share, started_utc, sessions_old, sessions_new, pilot_project_id, verdict
             FROM canary_state WHERE candidate_id = ?1",
            [id],
            |row| {
                let verdict: Option<String> = row.get(6)?;
                Ok(CanaryRecord {
                    candidate_id: row.get(0)?,
                    share: row.get(1)?,
                    started_utc: row.get(2)?,
                    sessions_old: row.get(3)?,
                    sessions_new: row.get(4)?,
                    pilot_project_id: row.get(5)?,
                    verdict: verdict.map(|text| match text.as_str() {
                        "keep" => Verdict::Keep,
                        "roll_back" => Verdict::RollBack,
                        _ => Verdict::Undecided,
                    }),
                })
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("canary of {id}")))
}
