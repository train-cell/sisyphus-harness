//! The runs of this computer in short, for a person who looks for one.

use super::HOME_PROJECT;
use crate::codec::text_of;
use crate::error::Result;
use crate::ledger::Ledger;
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use rusqlite::{Row, params};
use serde::{Deserialize, Serialize};

/// The most runs that one answer has.
pub const MAX_RUNS: u32 = 500;
/// A goal may have 100,000 letters. A list shows its beginning.
const GOAL_LETTERS: usize = 200;

/// Which runs. The newest come first.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RunQuery {
    /// Only the ones of this project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    /// Only the ones of this session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// `true` for runs that have not ended, `false` for runs that have.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open: Option<bool>,
    /// Only the ones that came from here, for example from a person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin_id: Option<OriginId>,
    /// How many at most. The kernel gives 50 when nobody says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

/// One run without its contract and its receipt.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunSummary {
    pub run_id: String,
    pub session_id: String,
    pub parent_run_id: Option<String>,
    pub project_id: String,
    /// The beginning of the goal.
    pub goal: String,
    pub mode: String,
    /// Who wanted it: `user`, or a job or a trial of the harness itself.
    pub origin_id: String,
    pub state: String,
    pub state_reason: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

pub fn list(ledger: &Ledger, query: &RunQuery, usual: u32) -> Result<Vec<RunSummary>> {
    let limit = query.limit.unwrap_or(usual).min(MAX_RUNS);
    let origin = query.origin_id.as_ref().map(text_of).transpose()?;
    ledger.read(|connection| {
        // The first version of the ledger wrote down no origin, and only a person could begin a run then.
        let mut statement = connection.prepare_cached(
            "SELECT run_id, session_id, parent_run_id, coalesce(project_id, ?5), json_extract(contract_json, '$.goal'),
                    json_extract(contract_json, '$.mode'), coalesce(origin_id, 'user'), state, state_reason, created_at, updated_at
             FROM runs LEFT JOIN run_origins USING (run_id)
             WHERE (?1 IS NULL OR coalesce(project_id, ?5) = ?1) AND (?2 IS NULL OR session_id = ?2)
               AND (?3 IS NULL OR (state NOT IN ('succeeded', 'failed', 'cancelled', 'budget_exhausted')) = ?3)
               AND (?6 IS NULL OR coalesce(origin_id, 'user') = ?6)
             ORDER BY created_at DESC, runs.rowid DESC LIMIT ?4",
        )?;
        let given = params![
            query.project_id,
            query.session_id,
            query.open,
            limit,
            HOME_PROJECT,
            origin
        ];
        let found = statement.query_map(given, summary_of)?;
        Ok(found.collect::<rusqlite::Result<_>>()?)
    })
}

fn summary_of(row: &Row<'_>) -> rusqlite::Result<RunSummary> {
    let goal: String = row.get(4)?;
    Ok(RunSummary {
        run_id: row.get(0)?,
        session_id: row.get(1)?,
        parent_run_id: row.get(2)?,
        project_id: row.get(3)?,
        goal: goal.chars().take(GOAL_LETTERS).collect(),
        mode: row.get(5)?,
        origin_id: row.get(6)?,
        state: row.get(7)?,
        state_reason: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}
