//! Cron jobs and their executions. Each scheduled moment (a UTC instant) belongs to one logical run: the
//! claim is a unique row, so a second wake-up for the same moment does nothing. A worker finishes with its
//! lease epoch; a stale worker cannot write the result (plan Appendix A "Cron Jobs & Execution Ledger").
//!
//! The records are the contract types `CronJob` and `CronExecution`. A job's `enabled` is its state: a pause or a
//! resume may name the state it saw as `expected`, and a different state now is `ERR_STALE_BASE` (decision 0002).

use crate::clock::is_utc_text;
use crate::codec::{canonical, parse_stored, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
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

/// What a job does with the moments it missed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MissedRunPolicy {
    /// Skip every missed moment.
    Skip,
    /// Run once for all the missed moments.
    RunOnce,
    /// Run every missed moment.
    RunAll,
}

/// A job to register. `job_id` is the caller's ID, or the ledger's when the request has none.
#[derive(Debug, Clone, PartialEq)]
pub struct NewJob {
    /// The job, when the caller has an ID.
    pub job_id: Option<String>,
    /// A unique name.
    pub name: String,
    /// The `CronTrigger`, already checked by the caller.
    pub trigger: Value,
    /// The time zone that the trigger is read in.
    pub timezone: String,
    /// Where it came from.
    pub origin_kind: OriginKind,
    /// The digest of the blueprint it runs.
    pub blueprint_sha256: String,
    /// Where its result is delivered.
    pub delivery_channel: Option<String>,
    /// The `QuietHours`, if any.
    pub quiet_hours: Option<Value>,
    /// What it does with missed moments.
    pub missed_run_policy: MissedRunPolicy,
    /// The `PermissionGrant`s it may use.
    pub permissions: Value,
    /// The first scheduled moment.
    pub next_run_utc: Option<String>,
}

/// A stored job, as the contract `CronJob` has it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JobRecord {
    /// The job.
    pub job_id: String,
    /// The name.
    pub name: String,
    /// The trigger.
    pub trigger: Value,
    /// The time zone.
    pub timezone: String,
    /// Where it came from.
    pub origin_kind: OriginKind,
    /// The digest of its blueprint.
    pub blueprint_sha256: String,
    /// Where its result is delivered.
    pub delivery_channel: Option<String>,
    /// Its quiet hours.
    pub quiet_hours: Option<Value>,
    /// What it does with missed moments.
    pub missed_run_policy: MissedRunPolicy,
    /// The permissions it may use.
    pub permissions: Value,
    /// Whether it runs.
    pub enabled: bool,
    /// The last scheduled moment that ran.
    pub last_run_utc: Option<String>,
    /// The next scheduled moment.
    pub next_run_utc: Option<String>,
    /// Its failures in a row.
    pub consecutive_failures: i64,
}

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

/// Registers a job. Names are unique.
pub fn register(ledger: &Ledger, input: &NewJob) -> Result<JobRecord> {
    ledger.write(|tx| register_in(ledger, tx, input))
}

/// The change of `register`, inside a transaction that the caller holds (decision 0002, "Repeats").
pub fn register_in(ledger: &Ledger, tx: &Transaction<'_>, input: &NewJob) -> Result<JobRecord> {
    if let Some(next) = &input.next_run_utc
        && !is_utc_text(next)
    {
        return Err(LedgerError::ContractRule {
            path: "/next_run_utc".into(),
            message: "a scheduled moment is a UTC time".into(),
        });
    }
    let id = input.job_id.clone().unwrap_or_else(|| ledger.new_id("job"));
    let taken: i64 = tx.query_row(
        "SELECT count(*) FROM cron_jobs WHERE name = ?1 OR job_id = ?2",
        params![input.name, id],
        |row| row.get(0),
    )?;
    if taken > 0 {
        return Err(LedgerError::CommandConflict);
    }
    tx.execute(
        "INSERT INTO cron_jobs (job_id, name, trigger_json, timezone, origin_kind, blueprint_sha256,
             delivery_channel, quiet_hours_json, missed_run_policy, permissions_json, enabled, next_run_utc,
             consecutive_failures)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?11, 0)",
        params![
            id,
            input.name,
            canonical(&input.trigger),
            input.timezone,
            text_of(&input.origin_kind)?,
            input.blueprint_sha256,
            input.delivery_channel,
            input.quiet_hours.as_ref().map(canonical),
            text_of(&input.missed_run_policy)?,
            canonical(&input.permissions),
            input.next_run_utc,
        ],
    )?;
    load_job(tx, &id)
}

/// Pauses or resumes a job. `expected` is the state the caller saw: a different state now is `ERR_STALE_BASE`.
pub fn set_enabled(
    ledger: &Ledger,
    job_id: &str,
    enabled: bool,
    expected: Option<bool>,
) -> Result<JobRecord> {
    ledger.write(|tx| set_enabled_in(tx, job_id, enabled, expected))
}

/// The change of `set_enabled`, inside a transaction that the caller holds.
pub fn set_enabled_in(
    tx: &Transaction<'_>,
    job_id: &str,
    enabled: bool,
    expected: Option<bool>,
) -> Result<JobRecord> {
    let current = load_job(tx, job_id)?;
    if expected.is_some_and(|expected| expected != current.enabled) {
        return Err(LedgerError::StaleBase);
    }
    tx.execute(
        "UPDATE cron_jobs SET enabled = ?2 WHERE job_id = ?1",
        params![job_id, i64::from(enabled)],
    )?;
    load_job(tx, job_id)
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
    tx: &Transaction<'_>,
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
    ledger.write(|tx| {
        record_in(
            ledger,
            tx,
            job_id,
            scheduled_utc,
            started_utc,
            finished_utc,
            ok,
            tokens_used,
        )
    })
}

/// The change of `record`, inside a transaction that the caller holds.
#[allow(clippy::too_many_arguments)]
pub fn record_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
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
    tx: &Transaction<'_>,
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

/// The columns of a job, in the order that `job_from_row` reads them.
pub(crate) const JOB_COLUMNS: &str = "job_id, name, trigger_json, timezone, origin_kind, blueprint_sha256,
     delivery_channel, quiet_hours_json, missed_run_policy, permissions_json, enabled, last_run_utc, next_run_utc,
     consecutive_failures";

/// A job from a row that selects `JOB_COLUMNS`.
pub(crate) fn job_from_row(row: &rusqlite::Row<'_>) -> Result<JobRecord> {
    let quiet: Option<String> = row.get(7)?;
    let origin: String = row.get(4)?;
    let policy: String = row.get(8)?;
    let trigger: String = row.get(2)?;
    let permissions: String = row.get(9)?;
    Ok(JobRecord {
        job_id: row.get(0)?,
        name: row.get(1)?,
        trigger: parse_stored(&trigger)?,
        timezone: row.get(3)?,
        origin_kind: serde_json::from_value(Value::String(origin))
            .map_err(|_| LedgerError::Corrupt("a job has an unknown origin".into()))?,
        blueprint_sha256: row.get(5)?,
        delivery_channel: row.get(6)?,
        quiet_hours: quiet.as_deref().map(parse_stored).transpose()?,
        missed_run_policy: serde_json::from_value(Value::String(policy))
            .map_err(|_| LedgerError::Corrupt("a job has an unknown missed-run policy".into()))?,
        permissions: parse_stored(&permissions)?,
        enabled: row.get::<_, i64>(10)? == 1,
        last_run_utc: row.get(11)?,
        next_run_utc: row.get(12)?,
        consecutive_failures: row.get(13)?,
    })
}

pub(crate) fn load_job(connection: &Connection, id: &str) -> Result<JobRecord> {
    connection
        .query_row(
            &format!("SELECT {JOB_COLUMNS} FROM cron_jobs WHERE job_id = ?1"),
            [id],
            |row| Ok(job_from_row(row)),
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("job {id}")))?
}

fn load_exec(connection: &Connection, id: &str) -> Result<ExecutionRecord> {
    connection
        .query_row(
            "SELECT exec_id, job_id, scheduled_utc, lease_epoch, started_utc, finished_utc, status, tokens_used,
                 delivery_status, summary_json
             FROM cron_executions WHERE exec_id = ?1",
            [id],
            |row| {
                let summary: String = row.get(9)?;
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, Option<i64>>(7)?,
                    row.get::<_, Option<String>>(8)?,
                    summary,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("execution {id}")))
        .and_then(|row| {
            Ok(ExecutionRecord {
                exec_id: row.0,
                job_id: row.1,
                scheduled_utc: row.2,
                lease_epoch: row.3,
                started_utc: row.4,
                finished_utc: row.5,
                status: row.6,
                tokens_used: row.7,
                delivery_status: row.8,
                summary: parse_stored(&row.9)?,
            })
        })
}
