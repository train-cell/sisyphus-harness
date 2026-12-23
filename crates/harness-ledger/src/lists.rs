//! Pages of the registries: the lists that the kernel's `*.list` methods read. A page holds at most `limit`
//! records in key order. Its cursor is the key of its last record, and the next page starts after it. Nothing
//! here changes data. Each record is read by the module that owns it.

use crate::codec::parse_stored;
use crate::cron::{self, JobRecord};
use crate::error::{LedgerError, Result};
use crate::evolution::ideas::{self, IdeaCard};
use crate::ledger::Ledger;
use crate::memory::{self, NoteRecord};
use crate::profiles::{self, ProfileRecord};
use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::Value;

/// The most records one page holds.
pub const MAX_LIMIT: u32 = 200;

/// One page of records and the cursor of the next page, `None` at the end.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Page<T> {
    /// The records, in key order.
    pub items: Vec<T>,
    /// The cursor to pass for the next page, when more records remain.
    pub next_cursor: Option<String>,
}

/// One flag row of a page, which is the contract `FeatureFlag`.
pub type FlagRow = crate::flags::FlagRecord;

/// Checks a limit: one to `MAX_LIMIT` records.
fn check_limit(limit: u32) -> Result<usize> {
    if limit == 0 || limit > MAX_LIMIT {
        return Err(LedgerError::ContractRule {
            path: "/limit".into(),
            message: format!("a page holds one to {MAX_LIMIT} records"),
        });
    }
    Ok(limit as usize)
}

/// Splits a fetch of `limit + 1` keys into the keys of the page and the cursor for the next one.
fn split(mut keys: Vec<String>, limit: usize) -> (Vec<String>, Option<String>) {
    if keys.len() > limit {
        keys.truncate(limit);
        let cursor = keys.last().cloned();
        (keys, cursor)
    } else {
        (keys, None)
    }
}

/// The keys after `after`, in order, at most `limit + 1` of them, from one query over a table.
fn keys_after(
    ledger: &Ledger,
    sql: &str,
    after: Option<&str>,
    limit: usize,
) -> Result<Vec<String>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(sql)?;
        let fetch = i64::try_from(limit + 1).unwrap_or(i64::MAX);
        let keys = statement
            .query_map(params![after.unwrap_or(""), fetch], |row| {
                row.get::<_, String>(0)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(keys)
    })
}

/// One page of records: their keys from one query, and each of them read by the module that owns it.
pub(crate) fn page_of<T>(
    ledger: &Ledger,
    sql: &str,
    after: Option<&str>,
    limit: u32,
    read: impl Fn(&Connection, &str) -> Result<T>,
) -> Result<Page<T>> {
    let limit = check_limit(limit)?;
    let (keys, next_cursor) = split(keys_after(ledger, sql, after, limit)?, limit);
    let items = ledger.read(|connection| keys.iter().map(|id| read(connection, id)).collect())?;
    Ok(Page { items, next_cursor })
}

/// Cron jobs, in name of job id order.
pub fn cron_jobs(ledger: &Ledger, limit: u32, after: Option<&str>) -> Result<Page<JobRecord>> {
    let limit = check_limit(limit)?;
    let sql = "SELECT job_id FROM cron_jobs WHERE job_id > ?1 ORDER BY job_id LIMIT ?2";
    let (keys, next_cursor) = split(keys_after(ledger, sql, after, limit)?, limit);
    let items = keys
        .iter()
        .map(|id| cron::job(ledger, id))
        .collect::<Result<Vec<_>>>()?;
    Ok(Page { items, next_cursor })
}

/// Model profiles, in profile id order.
pub fn profiles(ledger: &Ledger, limit: u32, after: Option<&str>) -> Result<Page<ProfileRecord>> {
    let limit = check_limit(limit)?;
    let sql =
        "SELECT profile_id FROM model_profiles WHERE profile_id > ?1 ORDER BY profile_id LIMIT ?2";
    let (keys, next_cursor) = split(keys_after(ledger, sql, after, limit)?, limit);
    let items = keys
        .iter()
        .map(|id| profiles::get(ledger, id))
        .collect::<Result<Vec<_>>>()?;
    Ok(Page { items, next_cursor })
}

/// Idea cards, in idea id order.
pub fn ideas(ledger: &Ledger, limit: u32, after: Option<&str>) -> Result<Page<IdeaCard>> {
    let limit = check_limit(limit)?;
    let sql = "SELECT idea_id FROM idea_cards WHERE idea_id > ?1 ORDER BY idea_id LIMIT ?2";
    let (keys, next_cursor) = split(keys_after(ledger, sql, after, limit)?, limit);
    let items = keys
        .iter()
        .map(|id| ideas::get(ledger, id))
        .collect::<Result<Vec<_>>>()?;
    Ok(Page { items, next_cursor })
}

/// Probationary notes of one project, in note id order. Probation keeps a note from AI retrieval until a
/// person approves or rejects it.
pub fn probation(
    ledger: &Ledger,
    project_id: &str,
    limit: u32,
    after: Option<&str>,
) -> Result<Page<NoteRecord>> {
    let limit = check_limit(limit)?;
    let keys = ledger.read(|connection| probation_keys(connection, project_id, after, limit))?;
    let (keys, next_cursor) = split(keys, limit);
    let items = keys
        .iter()
        .map(|id| memory::get(ledger, id))
        .collect::<Result<Vec<_>>>()?;
    Ok(Page { items, next_cursor })
}

fn probation_keys(
    connection: &Connection,
    project_id: &str,
    after: Option<&str>,
    limit: usize,
) -> Result<Vec<String>> {
    let mut statement = connection.prepare(
        "SELECT note_id FROM memory_notes
         WHERE project_id = ?1 AND probation = 1 AND note_id > ?2
         ORDER BY note_id LIMIT ?3",
    )?;
    let fetch = i64::try_from(limit + 1).unwrap_or(i64::MAX);
    let keys = statement
        .query_map(params![project_id, after.unwrap_or(""), fetch], |row| {
            row.get::<_, String>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(keys)
}

/// Feature flags, in flag id and model id order. The cursor is the flag id, a line break, and the model id.
pub fn flags(ledger: &Ledger, limit: u32, after: Option<&str>) -> Result<Page<FlagRow>> {
    let limit = check_limit(limit)?;
    let (flag_after, model_after) = match after {
        None => (String::new(), String::new()),
        Some(cursor) => cursor.split_once('\n').map_or_else(
            || {
                Err(LedgerError::ContractRule {
                    path: "/cursor".into(),
                    message: "a flag cursor names a flag and a model".into(),
                })
            },
            |(flag, model)| Ok((flag.to_owned(), model.to_owned())),
        )?,
    };
    let fetch = i64::try_from(limit + 1).unwrap_or(i64::MAX);
    let mut rows = ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT flag_id, model_id, value_json, default_value_json, proven_benefit, evidence_run_id, times_fired_30d, updated_at
             FROM feature_flags
             WHERE flag_id > ?1 OR (flag_id = ?1 AND model_id > ?2)
             ORDER BY flag_id, model_id LIMIT ?3",
        )?;
        let rows = statement
            .query_map(params![flag_after, model_after, fetch], |row| {
                Ok((
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    FlagRow {
                        flag_id: row.get(0)?,
                        model_id: row.get(1)?,
                        value: Value::Null,
                        default_value: Value::Null,
                        proven_benefit: row.get::<_, i64>(4)? == 1,
                        evidence_run_id: row.get(5)?,
                        times_fired_30d: row.get(6)?,
                        updated_at: row.get(7)?,
                    },
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows.into_iter()
            .map(|(value, default_value, row)| {
                Ok(FlagRow {
                    value: parse_stored(&value)?,
                    default_value: parse_stored(&default_value)?,
                    ..row
                })
            })
            .collect::<Result<Vec<_>>>()
    })?;
    let next_cursor = if rows.len() > limit {
        rows.truncate(limit);
        rows.last()
            .map(|row| format!("{}\n{}", row.flag_id, row.model_id))
    } else {
        None
    };
    Ok(Page {
        items: rows,
        next_cursor,
    })
}
