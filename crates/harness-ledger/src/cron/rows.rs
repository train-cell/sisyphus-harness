//! The rows of the jobs. A row that cannot be read is trouble of its own job only: the list names it, and nothing starts it.

use super::{JobRecord, PERMISSIONS_APPLIED, Pause, is_hidden, rule};
use crate::codec::{check_contract, to_json};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::types::{FromSql, ValueRef};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::fmt::Display;

/// The columns of a job, in the order that [`decode`] reads them.
const COLUMNS: &str = "job_id, name, trigger_json, timezone, origin_kind, blueprint_sha256,
     delivery_channel, quiet_hours_json, missed_run_policy, permissions_json, enabled, last_run_utc, next_run_utc,
     consecutive_failures, asked_utc, paused_utc, paused_by";
/// So much of a name and of a problem is shown.
const SHOWN_NAME: usize = 64;
const SHOWN_PROBLEM: usize = 200;

/// A job whose row cannot be read: the file is damaged, or another version wrote it. It runs nothing until it can be read again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UnreadableJob {
    /// The job. When its ID is damaged, as far as that can be read: nothing finds the job by it, so nothing starts it either.
    pub job_id: String,
    /// Its name, as far as it can be read.
    pub name: String,
    /// Whether it would run.
    pub enabled: bool,
    /// Where its results are delivered, when that can be read.
    pub delivery_channel: Option<String>,
    /// The member that cannot be read, and why.
    pub problem: String,
}

/// One page of jobs. Every job of the page is in one of the two lists.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct JobPage {
    /// The jobs, in the order of their IDs.
    pub items: Vec<JobRecord>,
    /// The jobs whose rows cannot be read, in the order of their IDs.
    pub unreadable: Vec<UnreadableJob>,
    /// The cursor of the next page.
    pub next_cursor: Option<String>,
}

/// Names the member in whatever stopped it from being read.
fn at<T, E: Display>(
    member: &str,
    read: std::result::Result<T, E>,
) -> std::result::Result<T, String> {
    read.map_err(|error| format!("/{member}: {error}"))
}

fn column<T: FromSql>(row: &Row<'_>, index: usize, member: &str) -> std::result::Result<T, String> {
    at(member, row.get(index))
}

fn json<T: DeserializeOwned>(text: &str, member: &str) -> std::result::Result<T, String> {
    at(member, serde_json::from_str(text))
}

/// A job from a row that selects [`COLUMNS`], or what is wrong with the row.
fn decode(row: &Row<'_>) -> std::result::Result<JobRecord, String> {
    let word = |index: usize, member: &str| column::<String>(row, index, member).map(Value::String);
    let quiet: Option<String> = column(row, 7, "quiet_hours")?;
    Ok(JobRecord {
        job_id: column(row, 0, "job_id")?,
        name: column(row, 1, "name")?,
        trigger: json(&column::<String>(row, 2, "trigger")?, "trigger")?,
        timezone: column(row, 3, "timezone")?,
        origin_kind: at(
            "origin_kind",
            serde_json::from_value(word(4, "origin_kind")?),
        )?,
        blueprint_sha256: column(row, 5, "blueprint_sha256")?,
        delivery_channel: column(row, 6, "delivery_channel")?,
        quiet_hours: quiet.map(|quiet| json(&quiet, "quiet_hours")).transpose()?,
        missed_run_policy: at(
            "missed_run_policy",
            serde_json::from_value(word(8, "missed_run_policy")?),
        )?,
        permissions: json(&column::<String>(row, 9, "permissions")?, "permissions")?,
        permissions_applied: PERMISSIONS_APPLIED,
        enabled: column::<i64>(row, 10, "enabled")? == 1,
        last_run_utc: column(row, 11, "last_run_utc")?,
        next_run_utc: column(row, 12, "next_run_utc")?,
        consecutive_failures: column(row, 13, "consecutive_failures")?,
        asked_utc: column(row, 14, "asked_utc")?,
        paused: pause(row)?,
    })
}

/// Who paused the job. Half of it would name somebody without a time or a time without anybody, so such a row is damaged.
fn pause(row: &Row<'_>) -> std::result::Result<Option<Pause>, String> {
    let at_utc: Option<String> = column(row, 15, "paused")?;
    let by: Option<String> = column(row, 16, "paused")?;
    match (at_utc, by) {
        (None, None) => Ok(None),
        (Some(at_utc), Some(by)) => {
            let by = at("paused", serde_json::from_value(Value::String(by)))?;
            Ok(Some(Pause { at_utc, by }))
        }
        _ => Err("/paused: only half of it is there".into()),
    }
}

/// A job as its contract has it, or what is wrong with the row.
fn read(row: &Row<'_>) -> std::result::Result<JobRecord, String> {
    let job = decode(row)?;
    match to_json(&job).and_then(|value| check_contract("CronJob", &value)) {
        Ok(()) => Ok(job),
        Err(LedgerError::Schema { path, message, .. }) => Err(format!("{path}: {message}")),
        Err(other) => Err(other.to_string()),
    }
}

fn shown(text: &str, most: usize) -> String {
    let plain = |letter: char| {
        if is_hidden(letter) {
            '\u{fffd}'
        } else {
            letter
        }
    };
    text.chars().take(most).map(plain).collect()
}

/// What is left of a column whose value may have any type.
fn lenient(row: &Row<'_>, index: usize) -> rusqlite::Result<Option<String>> {
    Ok(match row.get_ref(index)? {
        ValueRef::Text(bytes) => Some(String::from_utf8_lossy(bytes).into_owned()),
        _ => None,
    })
}

fn unreadable(row: &Row<'_>, problem: &str) -> rusqlite::Result<UnreadableJob> {
    let channel = lenient(row, 6)?.filter(|channel| {
        let member = Value::String(channel.clone());
        !channel.is_empty() && harness_protocol::validate("Id", &member).is_ok()
    });
    Ok(UnreadableJob {
        job_id: lenient(row, 0)?.unwrap_or_default(),
        name: shown(&lenient(row, 1)?.unwrap_or_default(), SHOWN_NAME),
        enabled: is_on(row, 10)?,
        delivery_channel: channel,
        problem: shown(problem, SHOWN_PROBLEM),
    })
}

fn is_on(row: &Row<'_>, index: usize) -> rusqlite::Result<bool> {
    Ok(row.get_ref(index)? == ValueRef::Integer(1))
}

/// The jobs after `after`, at most `limit` of them, in the order of their IDs.
///
/// An ID that is damaged itself can be no cursor, so its row comes on top of the limit: a page ends behind an ID that can be read, and the
/// next one begins there.
pub(crate) fn page(ledger: &Ledger, limit: usize, after: Option<&str>) -> Result<JobPage> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(&format!(
            "SELECT {COLUMNS} FROM cron_jobs WHERE ?1 IS NULL OR job_id > ?1 ORDER BY job_id"
        ))?;
        let mut rows = statement.query(params![after])?;
        let mut page = JobPage {
            items: Vec::new(),
            unreadable: Vec::new(),
            next_cursor: None,
        };
        let mut last = None;
        let mut seen = 0;
        while let Some(row) = rows.next()? {
            if seen == limit {
                page.next_cursor = last;
                break;
            }
            if let Ok(id) = row.get(0) {
                last = Some(id);
                seen += 1;
            }
            match read(row) {
                Ok(job) => page.items.push(job),
                Err(problem) => page.unreadable.push(unreadable(row, &problem)?),
            }
        }
        Ok(page)
    })
}

fn find<T>(
    connection: &Connection,
    id: &str,
    read: impl FnOnce(&Row<'_>) -> rusqlite::Result<T>,
) -> Result<T> {
    let sql = format!("SELECT {COLUMNS} FROM cron_jobs WHERE job_id = ?1");
    connection
        .query_row(&sql, [id], read)
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("job {id}")))
}

/// Reads one job. One that cannot be read is refused by name, so that a person knows what to pause or to repair.
pub(super) fn load_job(connection: &Connection, id: &str) -> Result<JobRecord> {
    try_job(connection, id)?.map_err(|problem| {
        let problem = shown(&problem, SHOWN_PROBLEM);
        rule(
            "/job_id",
            &format!("the stored job cannot be read ({problem})"),
        )
    })
}

/// Reads one job, or says what is wrong with its row.
pub(super) fn try_job(
    connection: &Connection,
    id: &str,
) -> Result<std::result::Result<JobRecord, String>> {
    find(connection, id, |row| Ok(read(row)))
}

/// A job as it was just written, before its contract is checked. The caller checks it, so a refusal names the member that does not fit.
pub(super) fn decoded(connection: &Connection, id: &str) -> Result<JobRecord> {
    find(connection, id, |row| Ok(decode(row)))?.map_err(LedgerError::Corrupt)
}

/// Whether a job is active. This needs no other member, so it works for a job that cannot be read too.
pub(super) fn is_enabled(connection: &Connection, id: &str) -> Result<bool> {
    find(connection, id, |row| is_on(row, 10))
}
