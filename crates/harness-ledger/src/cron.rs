//! Cron jobs and their executions. Each planned moment (a UTC instant) belongs to one logical run: whoever begins it writes a
//! unique row and moves the plan of the job behind it, in one transaction, so a second wake-up or a second scheduler finds
//! the moment decided. A worker ends its execution with its lease; one that lost it cannot (plan Appendix A "Cron Jobs &
//! Execution Ledger").
//!
//! `next_run_utc` is the plan. The scheduler works the moments out, because the time zones are there, and the ledger only sees that
//! time does not go back: a moment before the plan was decided earlier. A clock that is set back therefore repeats nothing. When a clock
//! that was ahead has moved the plan too far, the scheduler plans again ([`plan_again_in`]), and a moment with a row still gets no second one.
//!
//! `asked_utc` is the request of a person for a run now. It is not a part of the plan, because nothing that holds or skips a planned
//! moment may lose it: it stays until a run of the job begins, whichever that is.
//!
//! The records are the contract types `CronJob` and `CronExecution`. A job's `enabled` is its state: a pause or a
//! resume may name the state it saw as `expected`, and a different state now is `ERR_STALE_BASE` (decision 0002).

use crate::blobs;
use crate::clock::{utc_input, utc_text};
use crate::codec::{canonical, fitting, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{Connection, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use unicode_normalization::UnicodeNormalization;

mod executions;
mod rights;
mod rows;
pub use executions::{
    Ending, ExecutionRecord, FAILURES_BEFORE_PAUSE, HistoryQuery, MAX_HISTORY, Moment, begin, end,
    end_in, history, open, open_in, pass_decided_in, take_over_in,
};
pub(crate) use rights::check_begins;
pub use rights::permissions_above;
pub(crate) use rows::page;
pub use rows::{JobPage, UnreadableJob};
use rows::{decoded, is_enabled, load_job, try_job};

/// The kernel holds every run of a job to the permissions in its row ([`permissions_above`]), and every answer about a job says so.
pub const PERMISSIONS_APPLIED: bool = true;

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
    /// The `PermissionGrant`s to store with it.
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
    /// The permissions that are stored with it.
    pub permissions: Value,
    /// Whether they limit its runs: [`PERMISSIONS_APPLIED`].
    pub permissions_applied: bool,
    /// Whether it runs.
    pub enabled: bool,
    /// The last scheduled moment that ran.
    pub last_run_utc: Option<String>,
    /// The next scheduled moment.
    pub next_run_utc: Option<String>,
    /// When a person asked for a run that has not begun yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asked_utc: Option<String>,
    /// Its failures in a row.
    pub consecutive_failures: i64,
    /// Who paused it, and when. Absent for a job that runs, and for one that was paused before this was kept.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paused: Option<Pause>,
}

/// A pause of a job, as the contract `JobPause` has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pause {
    /// When.
    pub at_utc: String,
    /// By whom.
    pub by: PausedBy,
}

/// Who paused a job.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PausedBy {
    /// The owner, at this computer.
    Owner,
    /// A program of the harness, for example on the word of the owner in a chat.
    Program,
    /// The ledger itself, after [`FAILURES_BEFORE_PAUSE`] failures in a row.
    Failures,
}

/// Characters that move the cursor, end the line, turn the text around or show nothing. The two that join others (U+200C and U+200D) are
/// none of them: they change what a person sees, for example in an emoji of a family.
fn is_hidden(letter: char) -> bool {
    letter.is_control()
        || matches!(letter, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e007f}')
}

/// The name of a job as it is kept. This is the one place that decides which text is a name and when two names are the same: a name is
/// one line that a person sees whole, because it goes to terminals, logs and phones, and a letter with its accent is one character
/// (NFC), because a person sees no difference. The contract limits its length.
fn name_of(typed: &str) -> Result<String> {
    if typed.contains(is_hidden) {
        return Err(rule(
            "/name",
            "the name of a job is one line without control characters and invisible ones",
        ));
    }
    Ok(typed.trim().nfc().collect())
}

/// Whether this job could be registered now. Nothing is written: whoever asks a person about a job looks first, so that no yes is given to a job
/// that the ledger would then refuse.
pub fn check(ledger: &Ledger, input: &NewJob) -> Result<()> {
    let name = name_of(&input.name)?;
    let next = input.next_run_utc.as_deref();
    let next_run_utc = next
        .map(|next| utc_input("/next_run_utc", next))
        .transpose()?;
    let is_taken: bool = ledger.read(|connection| {
        Ok(connection.query_row(
            "SELECT EXISTS (SELECT 1 FROM cron_jobs WHERE name = ?1)",
            [&name],
            |row| row.get(0),
        )?)
    })?;
    if is_taken {
        return Err(LedgerError::CommandConflict);
    }
    let record = JobRecord {
        job_id: input.job_id.clone().unwrap_or_else(|| ledger.new_id("job")),
        name,
        trigger: input.trigger.clone(),
        timezone: input.timezone.clone(),
        origin_kind: input.origin_kind,
        blueprint_sha256: input.blueprint_sha256.clone(),
        delivery_channel: input.delivery_channel.clone(),
        quiet_hours: input.quiet_hours.clone(),
        missed_run_policy: input.missed_run_policy,
        permissions: input.permissions.clone(),
        permissions_applied: PERMISSIONS_APPLIED,
        enabled: true,
        last_run_utc: None,
        next_run_utc,
        asked_utc: None,
        consecutive_failures: 0,
        paused: None,
    };
    fitting("CronJob", record).map(|_| ())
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
    let name = name_of(&input.name)?;
    let id = input.job_id.clone().unwrap_or_else(|| ledger.new_id("job"));
    let taken: i64 = tx.query_row(
        "SELECT count(*) FROM cron_jobs WHERE name = ?1 OR job_id = ?2",
        params![name, id],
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
            name,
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
    fitting("CronJob", decoded(tx, &id)?)
}

/// Pauses or resumes a job, as the owner. `expected` is the state the caller saw: a different state now is `ERR_STALE_BASE`. The answer is
/// that of [`pause_in`].
pub fn set_enabled(
    ledger: &Ledger,
    job_id: &str,
    enabled: bool,
    expected: Option<bool>,
) -> Result<Option<JobRecord>> {
    ledger.write(|tx| {
        if enabled {
            resume_in(tx, job_id, expected, None).map(Some)
        } else {
            let pause = Pause {
                at_utc: utc_text(ledger.now_ms()),
                by: PausedBy::Owner,
            };
            pause_in(tx, job_id, expected, &pause)
        }
    })
}

fn expect_state(tx: &Transaction<'_>, job_id: &str, expected: Option<bool>) -> Result<()> {
    let enabled = is_enabled(tx, job_id)?;
    if expected.is_some_and(|expected| expected != enabled) {
        return Err(LedgerError::StaleBase);
    }
    Ok(())
}

/// The job begins nothing until it is resumed. What runs goes on. The answer is `None` for a job that is paused now and whose row cannot
/// be read: a pause is what a person has left there, so it needs nothing of the row.
pub fn pause_in(
    tx: &Transaction<'_>,
    job_id: &str,
    expected: Option<bool>,
    pause: &Pause,
) -> Result<Option<JobRecord>> {
    expect_state(tx, job_id, expected)?;
    // A job that is paused already keeps the pause that it has: a second word for it stopped nothing.
    tx.execute(
        "UPDATE cron_jobs SET enabled = 0, paused_utc = ?2, paused_by = ?3 WHERE job_id = ?1 AND enabled = 1",
        params![job_id, pause.at_utc, text_of(&pause.by)?],
    )?;
    Ok(try_job(tx, job_id)?.ok())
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
    load_job(tx, job_id)?;
    expect_state(tx, job_id, expected)?;
    tx.execute(
        "UPDATE cron_jobs SET enabled = 1, consecutive_failures = 0, next_run_utc = COALESCE(?2, next_run_utc),
             paused_utc = NULL, paused_by = NULL
         WHERE job_id = ?1",
        params![job_id, next],
    )?;
    load_job(tx, job_id)
}

/// Moves the plan of an active job that a wrong clock left too far ahead. This is no resume: its failures in a row stay. `replaces_utc`
/// is the plan that the caller saw, and another plan now is `ERR_STALE_BASE`, so a late scheduler undoes nothing.
pub fn plan_again_in(
    tx: &Transaction<'_>,
    job_id: &str,
    replaces_utc: &str,
    next_run_utc: &str,
) -> Result<JobRecord> {
    let replaces = utc_input("/replaces_utc", replaces_utc)?;
    let next = utc_input("/next_run_utc", next_run_utc)?;
    let job = load_job(tx, job_id)?;
    if !job.enabled {
        return Err(paused("planned again"));
    }
    if job.next_run_utc != Some(replaces) {
        return Err(LedgerError::StaleBase);
    }
    tx.execute(
        "UPDATE cron_jobs SET next_run_utc = ?2 WHERE job_id = ?1",
        params![job_id, next],
    )?;
    load_job(tx, job_id)
}

/// Somebody wants a run of an active job now.
///
/// Without an event it is a person: the request is kept beside the plan until a run begins, and it is one request however often it is
/// made before that. With an event the job must wait for that event, and it becomes due: an event has no schedule, so the time
/// at which it came is the plan. Many events while the job runs or waits become one run.
pub fn trigger_now_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    job_id: &str,
    event: Option<&str>,
) -> Result<JobRecord> {
    let job = load_job(tx, job_id)?;
    if !job.enabled {
        return Err(paused("due"));
    }
    let now_ms = ledger.now_ms();
    match event {
        None => tx.execute(
            "UPDATE cron_jobs SET asked_utc = COALESCE(asked_utc, ?2) WHERE job_id = ?1",
            params![job_id, utc_text(now_ms)],
        )?,
        Some(event) if job.trigger != json!({"kind": "event", "event": event}) => {
            return Err(rule("/event", "the job does not wait for this event"));
        }
        Some(_) if job.next_run_utc.is_some_and(|due| due <= utc_text(now_ms)) => 0,
        Some(_) => tx.execute(
            "UPDATE cron_jobs SET next_run_utc = ?2 WHERE job_id = ?1",
            params![job_id, free_moment(tx, job_id, now_ms)?],
        )?,
    };
    load_job(tx, job_id)
}

/// The first moment from `now_ms` on that has no execution of the job yet. A clock that was set back can come to one that has.
fn free_moment(connection: &Connection, job_id: &str, mut now_ms: i64) -> Result<String> {
    loop {
        let moment = utc_text(now_ms);
        let is_taken: bool = connection.query_row(
            "SELECT EXISTS (SELECT 1 FROM cron_executions WHERE job_id = ?1 AND scheduled_utc = ?2)",
            [job_id, &moment],
            |row| row.get(0),
        )?;
        if !is_taken {
            return Ok(moment);
        }
        now_ms += 1;
    }
}

fn paused(to: &str) -> LedgerError {
    LedgerError::InvalidTransition {
        from: "paused".into(),
        to: to.into(),
    }
}

fn rule(path: &str, message: &str) -> LedgerError {
    LedgerError::ContractRule {
        path: path.into(),
        message: message.into(),
    }
}

/// Reads one job.
pub fn job(ledger: &Ledger, job_id: &str) -> Result<JobRecord> {
    ledger.read(|connection| load_job(connection, job_id))
}
