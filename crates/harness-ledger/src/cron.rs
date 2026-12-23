//! Cron jobs and their executions. Each scheduled moment (a UTC instant) belongs to one logical run: the
//! claim is a unique row, so a second wake-up for the same moment does nothing. A worker finishes with its
//! lease epoch; a stale worker cannot write the result (plan Appendix A "Cron Jobs & Execution Ledger").

use crate::clock::is_utc_text;
use crate::codec::{canonical, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Where a job came from. A job grown by the harness carries its blueprint digest.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OriginKind {
    /// Made by a person.
    Human,
    /// Grown from a reviewed blueprint.
    GrownBlueprint,
}

/// A job to register.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewJob {
    /// The job, when the caller has an ID.
    pub job_id: Option<String>,
    /// A unique name.
    pub name: String,
    /// The schedule expression.
    pub schedule_expr: String,
    /// The time zone that the expression is read in.
    pub timezone: String,
    /// Where it came from.
    pub origin: OriginKind,
    /// The digest of the blueprint it runs.
    pub blueprint_sha256: String,
    /// Where its result is delivered.
    pub delivery_channel: Option<String>,
    /// Quiet hours, if any.
    pub quiet_hours: Option<Value>,
    /// The first scheduled moment.
    pub next_run_utc: Option<String>,
}

/// A stored job.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JobRecord {
    /// The job.
    pub job_id: String,
    /// The name.
    pub name: String,
    /// Whether it runs.
    pub enabled: bool,
    /// Its failures in a row.
    pub consecutive_failures: i64,
    /// The last scheduled moment that ran.
    pub last_run_utc: Option<String>,
    /// The next scheduled moment.
    pub next_run_utc: Option<String>,
}

/// One execution: the claim for one scheduled moment.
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
    /// Its status.
    pub status: String,
    /// Tokens used, if known.
    pub tokens_used: Option<i64>,
}

/// Registers a job. Names are unique.
pub fn register(ledger: &Ledger, input: &NewJob) -> Result<JobRecord> {
    if let Some(next) = &input.next_run_utc
        && !is_utc_text(next)
    {
        return Err(LedgerError::ContractRule {
            path: "/next_run_utc".into(),
            message: "a scheduled moment is a UTC time".into(),
        });
    }
    let id = input.job_id.clone().unwrap_or_else(|| ledger.new_id("job"));
    ledger.write(|tx| {
        let taken: i64 = tx.query_row(
            "SELECT count(*) FROM cron_jobs WHERE name = ?1 OR job_id = ?2",
            params![input.name, id],
            |row| row.get(0),
        )?;
        if taken > 0 {
            return Err(LedgerError::CommandConflict);
        }
        tx.execute(
            "INSERT INTO cron_jobs (job_id, name, schedule_expr, timezone, origin_kind, blueprint_sha256,
                 delivery_channel, quiet_hours_json, enabled, next_run_utc, consecutive_failures)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, 0)",
            params![
                id,
                input.name,
                input.schedule_expr,
                input.timezone,
                text_of(&input.origin)?,
                input.blueprint_sha256,
                input.delivery_channel,
                input.quiet_hours.as_ref().map(canonical),
                input.next_run_utc
            ],
        )?;
        load_job(tx, &id)
    })
}

/// Pauses or resumes a job.
pub fn set_enabled(ledger: &Ledger, job_id: &str, enabled: bool) -> Result<JobRecord> {
    ledger.write(|tx| {
        let changed = tx.execute(
            "UPDATE cron_jobs SET enabled = ?2 WHERE job_id = ?1",
            params![job_id, i64::from(enabled)],
        )?;
        if changed == 0 {
            return Err(LedgerError::NotFound(format!("job {job_id}")));
        }
        load_job(tx, job_id)
    })
}

/// Claims one scheduled moment for a job. Exactly one caller gets `Some`; every other claim for the same
/// moment gets `None`, so a repeated wake-up never runs the job twice. A disabled job claims nothing.
pub fn claim(
    ledger: &Ledger,
    job_id: &str,
    scheduled_utc: &str,
    started_utc: &str,
) -> Result<Option<ExecutionRecord>> {
    check_moments(scheduled_utc, started_utc)?;
    let id = ledger.new_id("exec");
    ledger.write(|tx| claim_in(tx, &id, job_id, scheduled_utc, started_utc))
}

/// Takes the execution of one scheduled moment in a transaction. `None` when the job is paused or the moment
/// was taken before.
fn claim_in(
    tx: &rusqlite::Transaction<'_>,
    id: &str,
    job_id: &str,
    scheduled_utc: &str,
    started_utc: &str,
) -> Result<Option<ExecutionRecord>> {
    let job = load_job(tx, job_id)?;
    if !job.enabled {
        return Ok(None);
    }
    let inserted = tx.execute(
        "INSERT INTO cron_executions (exec_id, job_id, scheduled_utc, lease_epoch, started_utc, status, tokens_used, summary_json)
         VALUES (?1, ?2, ?3, 0, ?4, 'running', 0, '{}')
         ON CONFLICT(job_id, scheduled_utc) DO NOTHING",
        params![id, job_id, scheduled_utc, started_utc],
    )?;
    if inserted == 0 {
        return Ok(None);
    }
    load_exec(tx, id).map(Some)
}

/// Records one whole execution of a scheduled moment: the claim and the finish in one transaction, so a crash
/// leaves either no execution or a finished one. `None` when the moment was taken or the job is paused.
pub fn record(
    ledger: &Ledger,
    job_id: &str,
    scheduled_utc: &str,
    started_utc: &str,
    finished_utc: &str,
    ok: bool,
    tokens_used: i64,
) -> Result<Option<ExecutionRecord>> {
    check_moments(scheduled_utc, started_utc)?;
    if !is_utc_text(finished_utc) {
        return Err(LedgerError::ContractRule {
            path: "/finished_utc".into(),
            message: "a finish moment is a UTC time".into(),
        });
    }
    let id = ledger.new_id("exec");
    ledger.write(|tx| {
        let Some(started) = claim_in(tx, &id, job_id, scheduled_utc, started_utc)? else {
            return Ok(None);
        };
        finish_in(
            tx,
            &started.exec_id,
            started.lease_epoch,
            ok,
            tokens_used,
            finished_utc,
        )
        .map(Some)
    })
}

fn check_moments(scheduled_utc: &str, started_utc: &str) -> Result<()> {
    if !is_utc_text(scheduled_utc) || !is_utc_text(started_utc) {
        return Err(LedgerError::ContractRule {
            path: "/scheduled_utc".into(),
            message: "a scheduled moment is a UTC time".into(),
        });
    }
    Ok(())
}

/// Finishes an execution. A worker with an old lease epoch is refused.
pub fn finish(
    ledger: &Ledger,
    exec_id: &str,
    lease_epoch: i64,
    ok: bool,
    tokens_used: i64,
    finished_utc: &str,
) -> Result<ExecutionRecord> {
    ledger.write(|tx| finish_in(tx, exec_id, lease_epoch, ok, tokens_used, finished_utc))
}

fn finish_in(
    tx: &rusqlite::Transaction<'_>,
    exec_id: &str,
    lease_epoch: i64,
    ok: bool,
    tokens_used: i64,
    finished_utc: &str,
) -> Result<ExecutionRecord> {
    let current = load_exec(tx, exec_id)?;
    if current.lease_epoch != lease_epoch {
        return Err(LedgerError::StaleLease);
    }
    if current.status != "running" {
        return Err(LedgerError::InvalidTransition {
            from: current.status,
            to: "finished".into(),
        });
    }
    let status = if ok { "succeeded" } else { "failed" };
    tx.execute(
        "UPDATE cron_executions SET status = ?2, tokens_used = ?3, finished_utc = ?4 WHERE exec_id = ?1",
        params![exec_id, status, tokens_used, finished_utc],
    )?;
    tx.execute(
        "UPDATE cron_jobs SET last_run_utc = ?2,
             consecutive_failures = CASE WHEN ?3 THEN 0 ELSE consecutive_failures + 1 END
         WHERE job_id = ?1",
        params![current.job_id, current.scheduled_utc, ok],
    )?;
    load_exec(tx, exec_id)
}

/// The executions of a job, newest scheduled moment first.
pub fn history(ledger: &Ledger, job_id: &str) -> Result<Vec<ExecutionRecord>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT exec_id FROM cron_executions WHERE job_id = ?1 ORDER BY scheduled_utc DESC, exec_id",
        )?;
        let ids: Vec<String> = statement
            .query_map([job_id], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        ids.iter().map(|id| load_exec(connection, id)).collect()
    })
}

/// Reads one job.
pub fn job(ledger: &Ledger, job_id: &str) -> Result<JobRecord> {
    ledger.read(|connection| load_job(connection, job_id))
}

fn load_job(connection: &rusqlite::Connection, id: &str) -> Result<JobRecord> {
    connection
        .query_row(
            "SELECT job_id, name, enabled, consecutive_failures, last_run_utc, next_run_utc
             FROM cron_jobs WHERE job_id = ?1",
            [id],
            |row| {
                Ok(JobRecord {
                    job_id: row.get(0)?,
                    name: row.get(1)?,
                    enabled: row.get::<_, i64>(2)? == 1,
                    consecutive_failures: row.get(3)?,
                    last_run_utc: row.get(4)?,
                    next_run_utc: row.get(5)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("job {id}")))
}

fn load_exec(connection: &rusqlite::Connection, id: &str) -> Result<ExecutionRecord> {
    connection
        .query_row(
            "SELECT exec_id, job_id, scheduled_utc, lease_epoch, status, tokens_used
             FROM cron_executions WHERE exec_id = ?1",
            [id],
            |row| {
                Ok(ExecutionRecord {
                    exec_id: row.get(0)?,
                    job_id: row.get(1)?,
                    scheduled_utc: row.get(2)?,
                    lease_epoch: row.get(3)?,
                    status: row.get(4)?,
                    tokens_used: row.get(5)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("execution {id}")))
}
