//! The executions of a job: a moment begins or is skipped, a worker takes it over and ends it, and people read the history.

use super::rows::{is_enabled, load_job};
use super::{PausedBy, paused, rule};
use crate::blobs;
use crate::clock::utc_input;
use crate::codec::{canonical, fitting, parse_stored, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use harness_protocol::contracts_generated::cron_generated::CronStatus;
use rusqlite::{Connection, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// So many failures in a row pause a job (plan §13, "Alerts"). A resume begins to count again.
pub const FAILURES_BEFORE_PAUSE: i64 = 5;
/// The most executions that one question about the history gives.
pub const MAX_HISTORY: u32 = 1000;

/// One execution: the claim for one scheduled moment, as the contract `CronExecution` has it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExecutionRecord {
    /// The execution.
    pub exec_id: String,
    /// The job.
    pub job_id: String,
    /// The scheduled UTC instant.
    pub scheduled_utc: String,
    /// The lease epoch of the worker that owns it.
    pub lease_epoch: i64,
    /// The start.
    pub started_utc: String,
    /// The finish, once it has one.
    pub finished_utc: Option<String>,
    /// Its status, a `CronStatus`.
    pub status: String,
    /// Tokens used, if known.
    pub tokens_used: Option<i64>,
    /// The delivery state, when there is one.
    pub delivery_status: Option<String>,
    /// The sanitized summary.
    pub summary: Value,
}

/// A moment of a job, when it begins or is skipped.
#[derive(Debug, Clone, PartialEq)]
pub struct Moment {
    /// The job.
    pub job_id: String,
    /// The moment. For many missed ones that are decided together, the last of them.
    pub scheduled_utc: String,
    /// When the scheduler decided.
    pub at_utc: String,
    /// The plan after it. `None`: nothing more is planned.
    pub next_run_utc: Option<String>,
    /// The request of a person that this run answers, as the job has it in `asked_utc`. The run is then beside the plan, and the plan stays.
    pub answers_utc: Option<String>,
    /// What people are shown about it, for example how many moments it stands for.
    pub summary: Map<String, Value>,
}

/// How an execution ended.
#[derive(Debug, Clone, PartialEq)]
pub struct Ending {
    /// The job.
    pub job_id: String,
    /// The moment.
    pub scheduled_utc: String,
    /// The lease of whoever ends it.
    pub lease_epoch: i64,
    /// Succeeded, failed or cancelled.
    pub status: CronStatus,
    /// The end.
    pub at_utc: String,
    /// The tokens, or `None` when nobody knows.
    pub tokens_used: Option<i64>,
    /// The state of the delivery, when there is one.
    pub delivery_status: Option<String>,
    /// More members of the summary.
    pub summary: Map<String, Value>,
}

/// Decides a moment: see [`open_in`].
pub fn open(ledger: &Ledger, moment: &Moment, status: CronStatus) -> Result<ExecutionRecord> {
    ledger.write(|tx| open_in(ledger, tx, moment, status))
}

/// Begins the execution of a moment.
pub fn begin(ledger: &Ledger, moment: &Moment) -> Result<ExecutionRecord> {
    open(ledger, moment, CronStatus::Running)
}

/// Decides a moment in a transaction: it begins (`running`) or it is skipped (`skipped_*`), and the plan moves behind it. Refused for a
/// paused job, for a moment that was decided before, and while another execution of the job runs.
///
/// A run that begins is also the one that a person asked for, if somebody did. A skipped moment leaves the request in place.
pub fn open_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    moment: &Moment,
    status: CronStatus,
) -> Result<ExecutionRecord> {
    let to = text_of(&status)?;
    let is_running = status == CronStatus::Running;
    if matches!(
        status,
        CronStatus::Succeeded | CronStatus::Failed | CronStatus::Cancelled
    ) {
        return Err(rule(
            "/status",
            "an execution begins before it ends with its lease",
        ));
    }
    let scheduled = utc_input("/scheduled_utc", &moment.scheduled_utc)?;
    let at = utc_input("/at_utc", &moment.at_utc)?;
    let next = moment
        .next_run_utc
        .as_deref()
        .map(|next| utc_input("/next_run_utc", next))
        .transpose()?;
    if moment.answers_utc.is_some() && !is_running {
        return Err(rule("/answers_utc", "only a run answers a request"));
    }
    if moment.answers_utc.is_some() && next.is_some() {
        return Err(rule(
            "/next_run_utc",
            "a run that was asked for leaves the plan as it is",
        ));
    }
    if at < scheduled {
        return Err(rule("/at_utc", "a moment is not decided before it comes"));
    }
    if next.as_ref().is_some_and(|next| *next <= scheduled) {
        return Err(rule("/next_run_utc", "the plan goes on after the moment"));
    }
    let job = load_job(tx, &moment.job_id)?;
    if !job.enabled {
        return Err(paused(&to));
    }
    let is_next = match &moment.answers_utc {
        Some(answered) => job.asked_utc.as_ref() == Some(answered),
        None => job
            .next_run_utc
            .as_ref()
            .is_some_and(|planned| scheduled >= *planned),
    };
    if !is_next {
        return Err(LedgerError::CommandConflict);
    }
    if let Some(open) = running(tx, &moment.job_id)? {
        return Err(LedgerError::InvalidTransition {
            from: format!("running since {}", open.started_utc),
            to,
        });
    }
    let id = ledger.new_id("exec");
    let inserted = tx.execute(
        "INSERT INTO cron_executions (exec_id, job_id, scheduled_utc, lease_epoch, started_utc, finished_utc, status,
             tokens_used, summary_json)
         VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, NULL, ?7)
         ON CONFLICT(job_id, scheduled_utc) DO NOTHING",
        params![
            id,
            moment.job_id,
            scheduled,
            at,
            (!is_running).then_some(&at),
            to,
            canonical(&Value::Object(moment.summary.clone())),
        ],
    )?;
    if inserted == 0 {
        return Err(LedgerError::CommandConflict);
    }
    tx.execute(
        "UPDATE cron_jobs SET next_run_utc = CASE WHEN ?3 THEN next_run_utc ELSE ?2 END,
             asked_utc = CASE WHEN ?4 THEN NULL ELSE asked_utc END
         WHERE job_id = ?1",
        params![
            moment.job_id,
            next,
            moment.answers_utc.is_some(),
            is_running
        ],
    )?;
    kept(tx, &id)
}

/// Moves the plan of a job behind a moment that has its execution already. A clock that was ahead and is set right can bring the plan
/// back to such a moment, with a resume or after a run that somebody asked for. Nobody can begin it again ([`open_in`] refuses it), and
/// without this the job would wait for it for ever.
pub fn pass_decided_in(tx: &Transaction<'_>, moment: &Moment) -> Result<()> {
    let scheduled = utc_input("/scheduled_utc", &moment.scheduled_utc)?;
    let next = moment
        .next_run_utc
        .as_deref()
        .map(|next| utc_input("/next_run_utc", next))
        .transpose()?;
    tx.execute(
        "UPDATE cron_jobs SET next_run_utc = ?3
         WHERE job_id = ?1 AND next_run_utc <= ?2
             AND EXISTS (SELECT 1 FROM cron_executions WHERE job_id = ?1 AND scheduled_utc = ?2)",
        params![moment.job_id, scheduled, next],
    )?;
    Ok(())
}

/// Takes a running execution over from a scheduler that is gone. Whoever had it can no longer end it.
pub fn take_over_in(
    tx: &Transaction<'_>,
    job_id: &str,
    scheduled_utc: &str,
    lease_epoch: i64,
) -> Result<ExecutionRecord> {
    let open = held(tx, job_id, scheduled_utc, lease_epoch, "running")?;
    tx.execute(
        "UPDATE cron_executions SET lease_epoch = lease_epoch + 1 WHERE exec_id = ?1",
        [&open.exec_id],
    )?;
    kept(tx, &open.exec_id)
}

/// Ends an execution.
pub fn end(ledger: &Ledger, ending: &Ending) -> Result<ExecutionRecord> {
    ledger.write(|tx| end_in(tx, ending))
}

/// Ends an execution in a transaction. A failure counts, a success ends the count, and the last allowed failure in a row pauses the
/// job in the same transaction.
pub fn end_in(tx: &Transaction<'_>, ending: &Ending) -> Result<ExecutionRecord> {
    let status = text_of(&ending.status)?;
    let failures = match ending.status {
        CronStatus::Succeeded => "0",
        CronStatus::Failed => "consecutive_failures + 1",
        CronStatus::Cancelled => "consecutive_failures",
        _ => {
            return Err(rule(
                "/status",
                "an execution ends as succeeded, failed or cancelled",
            ));
        }
    };
    let at = utc_input("/at_utc", &ending.at_utc)?;
    let open = held(
        tx,
        &ending.job_id,
        &ending.scheduled_utc,
        ending.lease_epoch,
        &status,
    )?;
    let mut summary = match open.summary {
        Value::Object(summary) => summary,
        _ => Map::new(),
    };
    summary.extend(ending.summary.clone());
    tx.execute(
        "UPDATE cron_executions SET status = ?2, tokens_used = ?3, finished_utc = ?4, delivery_status = ?5, summary_json = ?6
         WHERE exec_id = ?1",
        params![
            open.exec_id,
            status,
            ending.tokens_used,
            at,
            ending.delivery_status,
            canonical(&Value::Object(summary)),
        ],
    )?;
    tx.execute(
        &format!(
            "UPDATE cron_jobs SET last_run_utc = ?2, consecutive_failures = {failures},
                 paused_utc = CASE WHEN {failures} >= ?3 AND enabled = 1 THEN ?4 ELSE paused_utc END,
                 paused_by = CASE WHEN {failures} >= ?3 AND enabled = 1 THEN ?5 ELSE paused_by END,
                 enabled = CASE WHEN {failures} >= ?3 THEN 0 ELSE enabled END
             WHERE job_id = ?1"
        ),
        params![
            ending.job_id,
            open.scheduled_utc,
            FAILURES_BEFORE_PAUSE,
            at,
            text_of(&PausedBy::Failures)?,
        ],
    )?;
    kept(tx, &open.exec_id)
}

/// The running execution of a moment, when the lease is right.
fn held(
    tx: &Transaction<'_>,
    job_id: &str,
    scheduled_utc: &str,
    lease_epoch: i64,
    to: &str,
) -> Result<ExecutionRecord> {
    let scheduled = utc_input("/scheduled_utc", scheduled_utc)?;
    let found = "job_id = ?1 AND scheduled_utc = ?2";
    let open = executions(tx, found, params![job_id, scheduled])?
        .pop()
        .ok_or_else(|| LedgerError::NotFound(format!("an execution of job {job_id}")))?;
    if open.status != "running" {
        return Err(LedgerError::InvalidTransition {
            from: open.status,
            to: to.into(),
        });
    }
    if open.lease_epoch != lease_epoch {
        return Err(LedgerError::StaleLease);
    }
    Ok(open)
}

/// The execution of a job that has not ended. There is at most one.
fn running(connection: &Connection, job_id: &str) -> Result<Option<ExecutionRecord>> {
    let which = page_of(Some(&CronStatus::Running));
    let none: Option<&str> = None;
    Ok(executions(connection, &which, params![job_id, none, none, 1])?.pop())
}

/// An execution as it was just written, checked against its contract, with a reference to the content that its summary names.
fn kept(tx: &Transaction<'_>, exec_id: &str) -> Result<ExecutionRecord> {
    let mut found = executions(tx, "exec_id = ?1", params![exec_id])?;
    let record = found
        .pop()
        .ok_or_else(|| LedgerError::NotFound(format!("execution {exec_id}")))?;
    blobs::refer_in(tx, "evidence", exec_id, [&record.summary])?;
    fitting("CronExecution", record)
}

/// A question about the executions of a job.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryQuery {
    /// The job.
    pub job_id: String,
    /// Only executions with this status.
    pub status: Option<CronStatus>,
    /// Only moments before this one: the last moment of a page asks for the next page.
    pub before_utc: Option<String>,
    /// At most so many.
    pub limit: u32,
}

/// The executions of a job, newest moment first.
pub fn history(ledger: &Ledger, query: &HistoryQuery) -> Result<Vec<ExecutionRecord>> {
    if query.limit == 0 || query.limit > MAX_HISTORY {
        return Err(rule(
            "/limit",
            &format!("a page holds one to {MAX_HISTORY} executions"),
        ));
    }
    let before = query
        .before_utc
        .as_deref()
        .map(|before| utc_input("/before_utc", before))
        .transpose()?;
    let status = query.status.as_ref().map(text_of).transpose()?;
    ledger.read(|connection| {
        // A job that is not there is not a job without a history.
        is_enabled(connection, &query.job_id)?;
        executions(
            connection,
            &page_of(query.status.as_ref()),
            params![query.job_id, status, before, query.limit],
        )
    })
}

/// Which executions a page of the history has: ?1 is the job, ?2 the status, ?3 the moment that they come before, ?4 the limit.
///
/// The history of a job is never pruned, and every start asks what runs. That question has the words of the partial index
/// `idx_cron_exec_running`, so SQLite reads one row for it and not the history.
fn page_of(status: Option<&CronStatus>) -> String {
    let which = match status {
        Some(CronStatus::Running) => "job_id = ?1 AND status = 'running'",
        _ => "job_id = ?1 AND (?2 IS NULL OR status = ?2)",
    };
    format!("{which} AND (?3 IS NULL OR scheduled_utc < ?3) ORDER BY scheduled_utc DESC LIMIT ?4")
}

fn select(which: &str) -> String {
    format!(
        "SELECT exec_id, job_id, scheduled_utc, lease_epoch, started_utc, finished_utc, status, tokens_used,
             delivery_status, summary_json
         FROM cron_executions WHERE {which}"
    )
}

fn executions<P: rusqlite::Params>(
    connection: &Connection,
    which: &str,
    params: P,
) -> Result<Vec<ExecutionRecord>> {
    let mut statement = connection.prepare(&select(which))?;
    let rows = statement.query_map(params, |row| {
        let record = ExecutionRecord {
            exec_id: row.get(0)?,
            job_id: row.get(1)?,
            scheduled_utc: row.get(2)?,
            lease_epoch: row.get(3)?,
            started_utc: row.get(4)?,
            finished_utc: row.get(5)?,
            status: row.get(6)?,
            tokens_used: row.get(7)?,
            delivery_status: row.get(8)?,
            summary: Value::Null,
        };
        Ok((record, row.get::<_, String>(9)?))
    })?;
    rows.map(|row| {
        let (record, summary) = row?;
        let summary = parse_stored(&summary)?;
        Ok(ExecutionRecord { summary, ..record })
    })
    .collect()
}

#[cfg(test)]
#[allow(clippy::unwrap_used)] // A test fails by unwrap.
mod tests {
    use super::{CronStatus, page_of, select};
    use crate::{FixedClock, FixedIds, Ledger};
    use std::sync::Arc;

    /// How SQLite finds the rows of a question, in its own words.
    fn plan(ledger: &Ledger, which: &str) -> String {
        let sql = format!("EXPLAIN QUERY PLAN {}", select(which));
        let read = |connection: &rusqlite::Connection| {
            let mut statement = connection.prepare(&sql)?;
            let mut rows = statement.raw_query();
            let mut steps = Vec::new();
            while let Some(row) = rows.next()? {
                steps.push(row.get::<_, String>(3)?);
            }
            Ok(steps.join("; "))
        };
        ledger.read(read).unwrap()
    }

    /// The history of a job is never pruned: a job of every minute has half a million rows after a year. Whoever starts it or takes it
    /// over asks only for the one that runs.
    #[test]
    fn what_runs_is_found_without_the_history() {
        let home = tempfile::tempdir().unwrap();
        let clock = Arc::new(FixedClock::new(1_798_048_800_000));
        let path = home.path().join("state/ledger.sqlite");
        let ledger = Ledger::open(&path, clock, Arc::new(FixedIds::new())).unwrap();
        let runs = plan(&ledger, &page_of(Some(&CronStatus::Running)));
        assert!(
            runs.contains("USING INDEX idx_cron_exec_running") && !runs.contains("TEMP B-TREE"),
            "{runs}"
        );
        // A page of everything is read from its newest end, and nothing is sorted.
        let page = plan(&ledger, &page_of(None));
        assert!(
            page.contains("(job_id=?)") && !page.contains("TEMP B-TREE"),
            "{page}"
        );
    }
}
