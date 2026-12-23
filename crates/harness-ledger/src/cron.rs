//! Cron jobs and their executions. Each planned moment (a UTC instant) belongs to one logical run: whoever begins it writes a
//! unique row and moves the plan of the job behind it, in one transaction, so a second wake-up or a second scheduler finds
//! the moment decided. A worker ends its execution with its lease; one that lost it cannot (plan Appendix A "Cron Jobs &
//! Execution Ledger").
//!
//! `next_run_utc` is the plan. The scheduler works the moments out, because the time zones are there, and the ledger only sees that
//! time does not go back: a moment before the plan was decided earlier. A clock that is set back therefore repeats nothing.
//!
//! The records are the contract types `CronJob` and `CronExecution`. A job's `enabled` is its state: a pause or a
//! resume may name the state it saw as `expected`, and a different state now is `ERR_STALE_BASE` (decision 0002).

use crate::blobs;
use crate::clock::{utc_input, utc_text};
use crate::codec::{canonical, fitting, parse_stored, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use harness_protocol::contracts_generated::cron_generated::CronStatus;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// So many failures in a row pause a job (plan §13, "Alerts"). A resume begins to count again.
pub const FAILURES_BEFORE_PAUSE: i64 = 5;
/// The most executions that one question about the history gives.
pub const MAX_HISTORY: u32 = 1000;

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
    let next_run_utc = input
        .next_run_utc
        .as_deref()
        .map(|next| utc_input("/next_run_utc", next))
        .transpose()?;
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
            next_run_utc,
        ],
    )?;
    let blueprint = [input.blueprint_sha256.as_str()];
    blobs::refer(tx, "artifact", &id, blueprint)?;
    fitting("CronJob", load_job(tx, &id)?)
}

/// Pauses or resumes a job. `expected` is the state the caller saw: a different state now is `ERR_STALE_BASE`.
pub fn set_enabled(
    ledger: &Ledger,
    job_id: &str,
    enabled: bool,
    expected: Option<bool>,
) -> Result<JobRecord> {
    ledger.write(|tx| {
        if enabled {
            resume_in(tx, job_id, expected, None)
        } else {
            pause_in(tx, job_id, expected)
        }
    })
}

fn expect_state(job: &JobRecord, expected: Option<bool>) -> Result<()> {
    if expected.is_some_and(|expected| expected != job.enabled) {
        return Err(LedgerError::StaleBase);
    }
    Ok(())
}

/// The job begins nothing until it is resumed. What runs goes on.
pub fn pause_in(tx: &Transaction<'_>, job_id: &str, expected: Option<bool>) -> Result<JobRecord> {
    expect_state(&load_job(tx, job_id)?, expected)?;
    tx.execute(
        "UPDATE cron_jobs SET enabled = 0 WHERE job_id = ?1",
        [job_id],
    )?;
    load_job(tx, job_id)
}

/// The job runs again. `next_run_utc` is its new plan, so that the moments of the pause are not taken for missed ones. Without it
/// the old plan stays.
pub fn resume_in(
    tx: &Transaction<'_>,
    job_id: &str,
    expected: Option<bool>,
    next_run_utc: Option<&str>,
) -> Result<JobRecord> {
    let next = next_run_utc
        .map(|next| utc_input("/next_run_utc", next))
        .transpose()?;
    expect_state(&load_job(tx, job_id)?, expected)?;
    tx.execute(
        "UPDATE cron_jobs SET enabled = 1, consecutive_failures = 0, next_run_utc = COALESCE(?2, next_run_utc)
         WHERE job_id = ?1",
        params![job_id, next],
    )?;
    load_job(tx, job_id)
}

/// Plans a job for right now, besides its schedule: a person or an event asks for it. A job that is due already stays as it is, so
/// that many events while it runs become one run after it.
pub fn trigger_now_in(ledger: &Ledger, tx: &Transaction<'_>, job_id: &str) -> Result<JobRecord> {
    let job = load_job(tx, job_id)?;
    if !job.enabled {
        return Err(paused("due"));
    }
    let mut now_ms = ledger.now_ms();
    if job.next_run_utc.is_none_or(|next| next > utc_text(now_ms)) {
        let is_taken = |moment: &str| -> Result<bool> {
            Ok(tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM cron_executions WHERE job_id = ?1 AND scheduled_utc = ?2)",
                [job_id, moment],
                |row| row.get(0),
            )?)
        };
        while is_taken(&utc_text(now_ms))? {
            now_ms += 1;
        }
        tx.execute(
            "UPDATE cron_jobs SET next_run_utc = ?2 WHERE job_id = ?1",
            params![job_id, utc_text(now_ms)],
        )?;
    }
    load_job(tx, job_id)
}

fn paused(to: &str) -> LedgerError {
    LedgerError::InvalidTransition {
        from: "paused".into(),
        to: to.into(),
    }
}

/// A planned moment of a job, when it begins or is skipped.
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
    if job.next_run_utc.is_none_or(|planned| scheduled < planned) {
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
        "UPDATE cron_jobs SET next_run_utc = ?2 WHERE job_id = ?1",
        params![moment.job_id, next],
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
                 enabled = CASE WHEN {failures} >= ?3 THEN 0 ELSE enabled END
             WHERE job_id = ?1"
        ),
        params![ending.job_id, open.scheduled_utc, FAILURES_BEFORE_PAUSE],
    )?;
    kept(tx, &open.exec_id)
}

fn rule(path: &str, message: &str) -> LedgerError {
    LedgerError::ContractRule {
        path: path.into(),
        message: message.into(),
    }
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
    let found = "job_id = ?1 AND status = 'running' LIMIT 1";
    Ok(executions(connection, found, params![job_id])?.pop())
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
        load_job(connection, &query.job_id)?;
        executions(
            connection,
            "job_id = ?1 AND (?2 IS NULL OR status = ?2) AND (?3 IS NULL OR scheduled_utc < ?3)
             ORDER BY scheduled_utc DESC LIMIT ?4",
            params![query.job_id, status, before, query.limit],
        )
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

fn executions<P: rusqlite::Params>(
    connection: &Connection,
    which: &str,
    params: P,
) -> Result<Vec<ExecutionRecord>> {
    let mut statement = connection.prepare(&format!(
        "SELECT exec_id, job_id, scheduled_utc, lease_epoch, started_utc, finished_utc, status, tokens_used,
             delivery_status, summary_json
         FROM cron_executions WHERE {which}"
    ))?;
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
