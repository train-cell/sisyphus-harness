//! The runs of this computer in short, for a person who looks for one.

use super::HOME_PROJECT;
use super::lost::has_worker;
use crate::clock::utc_input;
use crate::codec::{enum_of, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use harness_protocol::contracts_generated::run_generated::{RunState, TerminalState};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use rusqlite::{Row, ToSql};
use serde::{Deserialize, Serialize};

/// The most runs that one answer has.
pub const MAX_RUNS: u32 = 500;
/// A goal may have 100,000 letters. A list shows its beginning.
const GOAL_LETTERS: usize = 200;

/// Which runs. The newest come first. Every filter is optional; a filter that is not given takes no run out.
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
    /// Only the ones that ended in this way.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<TerminalState>,
    /// Only the ones whose session worked on this git branch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_branch: Option<String>,
    /// Only the ones created at or after this UTC time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<String>,
    /// Only the ones created before this UTC time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<String>,
    /// The `next_cursor` of the page before: the runs that come after the last one of that page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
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
    /// The lease of its worker. It is for the kernel, which knows whether that worker lives, and stands in no answer.
    #[serde(skip)]
    pub lease_epoch: i64,
}

impl RunSummary {
    /// Whether a worker should be at work on it. One that waits, is paused or has ended needs none.
    pub fn has_worker(&self) -> Result<bool> {
        enum_of::<RunState>(&self.state).map(has_worker)
    }
}

/// One page of runs. `next_cursor` is there when more runs come after this page; it goes into the next query.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunPage {
    pub runs: Vec<RunSummary>,
    pub next_cursor: Option<String>,
}

/// The first page of the runs that match, without the cursor of the page before.
pub fn list(ledger: &Ledger, query: &RunQuery, usual: u32) -> Result<Vec<RunSummary>> {
    page(ledger, query, usual).map(|found| found.runs)
}

/// A page of runs, newest first. The order is the order in which the runs were written (their row number), so a cursor
/// is a row number and the page reads its rows from the table without sorting them.
pub fn page(ledger: &Ledger, query: &RunQuery, usual: u32) -> Result<RunPage> {
    let limit = query.limit.unwrap_or(usual).min(MAX_RUNS);
    let bound = Bound::of(query)?;
    let home: &str = HOME_PROJECT;
    let more = i64::from(limit) + 1;
    ledger.read(|connection| {
        let mut statement = connection.prepare_cached(SQL)?;
        let rows = statement.query_map(&bound.named(&home, &more)[..], |row| {
            Ok((row.get::<_, i64>(0)?, summary_of(row)?))
        })?;
        let mut found: Vec<(i64, RunSummary)> = rows.collect::<rusqlite::Result<_>>()?;
        // One row more than the page shows tells whether another page comes.
        let has_more = found.len() > limit as usize;
        found.truncate(limit as usize);
        let next_cursor = if has_more {
            found.last().map(|(row, _)| row.to_string())
        } else {
            None
        };
        Ok(RunPage {
            runs: found.into_iter().map(|(_, run)| run).collect(),
            next_cursor,
        })
    })
}

/// The plan that SQLite makes for the page of runs: one line for each step. The tests read it to see that the page is read
/// from the table in the order of its row numbers, and that no step sorts all the runs.
pub fn plan(ledger: &Ledger, query: &RunQuery, usual: u32) -> Result<Vec<String>> {
    let limit = query.limit.unwrap_or(usual).min(MAX_RUNS);
    let bound = Bound::of(query)?;
    let home: &str = HOME_PROJECT;
    let more = i64::from(limit) + 1;
    ledger.read(|connection| {
        let mut statement = connection.prepare(&format!("EXPLAIN QUERY PLAN {SQL}"))?;
        let lines = statement.query_map(&bound.named(&home, &more)[..], |row| {
            row.get::<_, String>(3)
        })?;
        Ok(lines.collect::<rusqlite::Result<_>>()?)
    })
}

/// The filters in the form that the statement takes. A missing filter is `NULL`, which takes nothing out.
struct Bound {
    project: Option<String>,
    session: Option<String>,
    open: Option<bool>,
    origin: Option<String>,
    outcome: Option<String>,
    branch: Option<String>,
    since: Option<String>,
    until: Option<String>,
    after: Option<i64>,
}

impl Bound {
    fn of(query: &RunQuery) -> Result<Self> {
        let cursor = query
            .cursor
            .as_deref()
            .map(|text| {
                text.parse::<i64>()
                    .ok()
                    .filter(|row| *row > 0)
                    .ok_or_else(|| LedgerError::ContractRule {
                        path: "/cursor".into(),
                        message: "this is not a cursor of a list of runs".into(),
                    })
            })
            .transpose()?;
        Ok(Self {
            project: query.project_id.clone(),
            session: query.session_id.clone(),
            open: query.open,
            origin: query.origin_id.as_ref().map(text_of).transpose()?,
            outcome: query.outcome.as_ref().map(text_of).transpose()?,
            branch: query.git_branch.clone(),
            since: query
                .since
                .as_deref()
                .map(|at| utc_input("/since", at))
                .transpose()?,
            until: query
                .until
                .as_deref()
                .map(|at| utc_input("/until", at))
                .transpose()?,
            after: cursor,
        })
    }

    /// The named values of the statement. `more` is one more than the page shows, and `home` names the project of the home.
    fn named<'a>(
        &'a self,
        home: &'a &'a str,
        more: &'a i64,
    ) -> [(&'static str, &'a dyn ToSql); 11] {
        [
            (":project", &self.project),
            (":session", &self.session),
            (":open", &self.open),
            (":origin", &self.origin),
            (":outcome", &self.outcome),
            (":branch", &self.branch),
            (":since", &self.since),
            (":until", &self.until),
            (":after", &self.after),
            (":home", home),
            (":limit", more),
        ]
    }
}

/// The page. `:limit` is one more than the page shows, so the answer can say whether another page comes.
const SQL: &str = "SELECT runs.rowid, runs.run_id, runs.session_id, runs.parent_run_id,
        coalesce(runs.project_id, :home), json_extract(runs.contract_json, '$.goal'),
        json_extract(runs.contract_json, '$.mode'), coalesce(run_origins.origin_id, 'user'),
        runs.state, runs.state_reason, runs.created_at, runs.updated_at, runs.lease_epoch
    FROM runs LEFT JOIN run_origins ON run_origins.run_id = runs.run_id
    WHERE (:project IS NULL OR coalesce(runs.project_id, :home) = :project)
      AND (:session IS NULL OR runs.session_id = :session)
      AND (:open IS NULL OR (runs.state NOT IN ('succeeded', 'failed', 'cancelled', 'budget_exhausted')) = :open)
      AND (:origin IS NULL OR coalesce(run_origins.origin_id, 'user') = :origin)
      AND (:outcome IS NULL OR runs.state = :outcome)
      AND (:branch IS NULL OR EXISTS (SELECT 1 FROM sessions
            WHERE sessions.session_id = runs.session_id AND sessions.git_branch = :branch))
      AND (:since IS NULL OR runs.created_at >= :since)
      AND (:until IS NULL OR runs.created_at < :until)
      AND runs.rowid < coalesce(:after, 9223372036854775807)
    ORDER BY runs.rowid DESC
    LIMIT :limit";

fn summary_of(row: &Row<'_>) -> rusqlite::Result<RunSummary> {
    let goal: String = row.get(5)?;
    Ok(RunSummary {
        run_id: row.get(1)?,
        session_id: row.get(2)?,
        parent_run_id: row.get(3)?,
        project_id: row.get(4)?,
        goal: goal.chars().take(GOAL_LETTERS).collect(),
        mode: row.get(6)?,
        origin_id: row.get(7)?,
        state: row.get(8)?,
        state_reason: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        lease_epoch: row.get(12)?,
    })
}
