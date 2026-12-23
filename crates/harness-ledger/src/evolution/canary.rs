//! Canary: a candidate runs for a share of new sessions, and the counts decide whether it is kept, rolled
//! back or left undecided (plan §10.4). A canary can start only while its candidate is in the canary state.

use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, params};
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

/// Starts a canary for a candidate that is in the canary state.
pub fn start(
    ledger: &Ledger,
    candidate_id: &str,
    share: f64,
    pilot_project_id: Option<&str>,
) -> Result<CanaryRecord> {
    if !(0.0..=1.0).contains(&share) {
        return Err(LedgerError::ContractRule {
            path: "/share".into(),
            message: "a canary share is from 0 to 1".into(),
        });
    }
    let now = ledger.now();
    ledger.write(|tx| {
        let status: Option<String> = tx
            .query_row(
                "SELECT status FROM evolution_candidates WHERE candidate_id = ?1",
                [candidate_id],
                |row| row.get(0),
            )
            .optional()?;
        match status.as_deref() {
            None => return Err(LedgerError::NotFound(format!("candidate {candidate_id}"))),
            Some("canary") => {}
            Some(other) => {
                return Err(LedgerError::InvalidTransition {
                    from: other.into(),
                    to: "canary".into(),
                });
            }
        }
        tx.execute(
            "INSERT INTO canary_state (candidate_id, share, started_utc, pilot_project_id) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(candidate_id) DO NOTHING",
            params![candidate_id, share, now, pilot_project_id],
        )?;
        load(tx, candidate_id)
    })
}

/// Counts one new session on either version.
pub fn count_session(
    ledger: &Ledger,
    candidate_id: &str,
    new_version: bool,
) -> Result<CanaryRecord> {
    // The column is one of two constant names; the candidate id is a parameter.
    let column: &'static str = if new_version {
        "sessions_new"
    } else {
        "sessions_old"
    };
    ledger.write(|tx| {
        let changed = tx.execute(
            &format!("UPDATE canary_state SET {column} = {column} + 1 WHERE candidate_id = ?1"),
            [candidate_id],
        )?;
        if changed == 0 {
            return Err(LedgerError::NotFound(format!("canary of {candidate_id}")));
        }
        load(tx, candidate_id)
    })
}

/// Records the verdict. A verdict is written once.
pub fn set_verdict(ledger: &Ledger, candidate_id: &str, verdict: Verdict) -> Result<CanaryRecord> {
    let text = match verdict {
        Verdict::Keep => "keep",
        Verdict::RollBack => "roll_back",
        Verdict::Undecided => "undecided",
    };
    ledger.write(|tx| {
        let current = load(tx, candidate_id)?;
        if current.verdict.is_some() {
            return Err(LedgerError::CommandConflict);
        }
        tx.execute(
            "UPDATE canary_state SET verdict = ?2 WHERE candidate_id = ?1",
            params![candidate_id, text],
        )?;
        load(tx, candidate_id)
    })
}

/// Reads the canary of a candidate.
pub fn get(ledger: &Ledger, candidate_id: &str) -> Result<CanaryRecord> {
    ledger.read(|connection| load_on(connection, candidate_id))
}

fn load(tx: &rusqlite::Transaction<'_>, id: &str) -> Result<CanaryRecord> {
    load_on(tx, id)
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
