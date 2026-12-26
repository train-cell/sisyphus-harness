//! What a run used: the flags that changed something in it, and the parts of the harness that it worked with (plan §4 rule 6, §10.7).
//!
//! The worker says it with the receipt, because nobody else knows it. It is written into the record of the run in the transaction that ends
//! the run, so it is there once or not at all. A run that a person has cancelled, or whose worker is gone, says nothing. That is unknown, and
//! it is never read as "used nothing".

use crate::error::{LedgerError, Result};
use crate::flags::ANY_MODEL;
use crate::migrate::sha256_hex;
use crate::observe::stored;
use rusqlite::{Connection, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// More kinds of one thing than any run has. A worker that names more has a fault.
const MOST_KINDS: usize = 256;
/// The largest number for one flag, or for the tokens of one part, that is believed.
const MOST: i64 = 1_000_000_000;
const LONGEST_ID: usize = 128;
const LONGEST_MODEL: usize = 512;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// How often a flag changed what the run did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UsedFlag {
    pub flag_id: String,
    pub times: i64,
}

/// A part of the harness that the run worked with, for example a skill whose text the model has seen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UsedPart {
    pub part_id: String,
    /// What it added to the prompt. `None` when nobody counted it.
    pub tokens: Option<i64>,
}

/// What one run used.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Used {
    pub model_id: String,
    pub flags: Vec<UsedFlag>,
    pub parts: Vec<UsedPart>,
    /// Parts that the run could have worked with, and did not. A part that nobody could use has not been idle.
    pub offered: Vec<String>,
}

/// The same for the observer. The name of the model is left out: a provider may write anything there, and the observer hears elsewhere who
/// was asked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UsedParts {
    pub flags: Vec<UsedFlag>,
    pub parts: Vec<UsedPart>,
    pub offered: Vec<String>,
}

impl From<Used> for UsedParts {
    fn from(used: Used) -> Self {
        Self {
            flags: used.flags,
            parts: used.parts,
            offered: used.offered,
        }
    }
}

impl Used {
    /// Each name once, and numbers that can be true.
    pub fn check(&self) -> Result<()> {
        let model = self.model_id.as_str();
        if model.is_empty()
            || model.chars().count() > LONGEST_MODEL
            || model.chars().any(char::is_control)
        {
            return Err(rule("/used/model_id", "a model has 1 to 512 letters"));
        }
        if model == ANY_MODEL {
            return Err(rule("/used/model_id", "a run works with one model"));
        }
        kinds(
            "/used/flags",
            self.flags.iter().map(|one| one.flag_id.as_str()),
        )?;
        let parts = self.parts.iter().map(|one| one.part_id.as_str());
        kinds("/used/parts", parts.clone())?;
        kinds("/used/offered", self.offered.iter().map(String::as_str))?;
        if parts
            .clone()
            .any(|id| self.offered.iter().any(|one| one == id))
        {
            return Err(rule("/used/offered", "a part was used or it was not"));
        }
        if self
            .flags
            .iter()
            .any(|one| !(1..=MOST).contains(&one.times))
        {
            return Err(rule("/used/flags", "a flag that is named was used"));
        }
        let mut tokens = self.parts.iter().filter_map(|one| one.tokens);
        if tokens.any(|tokens| !(0..=MOST).contains(&tokens)) {
            return Err(rule("/used/parts", "tokens are zero or more"));
        }
        Ok(())
    }
}

fn kinds<'a>(path: &str, names: impl Iterator<Item = &'a str>) -> Result<()> {
    let mut seen = BTreeSet::new();
    for one in names {
        if !is_id(one) {
            return Err(rule(path, "an ID has letters, digits and _ . : -"));
        }
        if !seen.insert(one) {
            return Err(rule(path, "each name stands once"));
        }
    }
    if seen.len() > MOST_KINDS {
        return Err(rule(path, "at most 256 names"));
    }
    Ok(())
}

/// The contract `Id`. No sentence of a person fits into one, so the observer may hear it.
fn is_id(text: &str) -> bool {
    text.len() <= LONGEST_ID
        && text.starts_with(|letter: char| letter.is_ascii_alphanumeric())
        && text
            .chars()
            .all(|letter| letter.is_ascii_alphanumeric() || "_.:-".contains(letter))
}

fn rule(path: &str, message: &str) -> LedgerError {
    LedgerError::ContractRule {
        path: path.into(),
        message: message.into(),
    }
}

/// What the worker has said with the end of a run. The kernel writes it right before the end, and nothing comes after that.
pub(crate) fn in_event(event: &Value) -> Option<UsedParts> {
    said_in(event).map(Into::into)
}

fn said_in(event: &Value) -> Option<Used> {
    let said = event["payload"].as_object()?;
    if said.get("phase")? != "used" {
        return None;
    }
    let used: Used = serde_json::from_value(said.get("used")?.clone()).ok()?;
    // Whoever can write into the record could have put anything there.
    used.check().ok()?;
    Some(used)
}

/// The parts that were at work in a task: those with which one of its runs has asked a model. A part for one model (`rule.for-…`, named by
/// `packages/cli/src/parts/rules.ts` after the digest of the model) was at work only in a run of that model. What nobody has said is not
/// among them. The names are in small letters, because `rule.a` and `RULE.A` are one part, and one task counts once for it.
pub(crate) fn at_work_in(connection: &Connection, first_run: &str) -> Result<BTreeSet<String>> {
    let mut statement = connection.prepare_cached(
        "WITH RECURSIVE task(run_id) AS (
           SELECT ?1 UNION SELECT r.run_id FROM runs r JOIN task t ON r.parent_run_id = t.run_id)
         SELECT (SELECT e.payload_json FROM stream_events e WHERE e.run_id = t.run_id AND e.event_type = 'status'
                 ORDER BY e.run_seq DESC LIMIT 1)
         FROM task t WHERE EXISTS (SELECT 1 FROM budget_entries b WHERE b.run_id = t.run_id AND b.kind != 'refunded')",
    )?;
    let mut rows = statement.query([first_run])?;
    let mut found = BTreeSet::new();
    while let Some(row) = rows.next()? {
        let Some(used) = said_in(&stored::json(row, 0)) else {
            continue;
        };
        let model = sha256_hex(&used.model_id);
        let parts = used
            .parts
            .into_iter()
            .map(|one| one.part_id.to_ascii_lowercase());
        found
            .extend(parts.filter(|part| model_of(part).is_none_or(|only| model.starts_with(only))));
    }
    Ok(found)
}

/// The beginning of the digest of the only model that a part is for. `None` when it is for all of them.
fn model_of(part_id: &str) -> Option<&str> {
    let (_, only) = part_id.split_once(".for-")?;
    let is_digest = only.len() == 24
        && only
            .bytes()
            .all(|one| matches!(one, b'0'..=b'9' | b'a'..=b'f'));
    is_digest.then_some(only)
}

/// What a task used: the runs that took it over one after the other, and all their helpers. `None` when none of them has said it. When one of
/// them has not, nobody knows that a part was idle, so none is named as offered.
pub(crate) fn in_task(connection: &Connection, first_run: &str) -> Result<Option<UsedParts>> {
    let mut statement = connection.prepare_cached(
        "WITH RECURSIVE task(run_id) AS (
           SELECT ?1 UNION SELECT r.run_id FROM runs r JOIN task t ON r.parent_run_id = t.run_id)
         SELECT (SELECT e.payload_json FROM stream_events e WHERE e.run_id = t.run_id AND e.event_type = 'status'
                 ORDER BY e.run_seq DESC LIMIT 1)
         FROM task t",
    )?;
    let mut rows = statement.query([first_run])?;
    let mut flags = BTreeMap::new();
    let mut parts = BTreeMap::new();
    let mut offered = BTreeSet::new();
    let (mut is_said, mut is_whole) = (false, true);
    while let Some(row) = rows.next()? {
        let Some(used) = in_event(&stored::json(row, 0)) else {
            is_whole = false;
            continue;
        };
        is_said = true;
        for UsedFlag { flag_id, times } in used.flags {
            let sum: &mut i64 = flags.entry(flag_id).or_default();
            *sum = sum.saturating_add(times).min(MOST);
        }
        for UsedPart { part_id, tokens } in used.parts {
            let sum: &mut Option<i64> = parts.entry(part_id).or_insert(Some(0));
            *sum = sum.zip(tokens).map(|(a, b)| a.saturating_add(b).min(MOST));
        }
        offered.extend(used.offered);
    }
    offered.retain(|id| is_whole && !parts.contains_key(id));
    let flags = flags
        .into_iter()
        .map(|(flag_id, times)| UsedFlag { flag_id, times });
    let parts = parts
        .into_iter()
        .map(|(part_id, tokens)| UsedPart { part_id, tokens });
    Ok(is_said.then(|| UsedParts {
        flags: flags.take(MOST_KINDS).collect(),
        parts: parts.take(MOST_KINDS).collect(),
        offered: offered.into_iter().take(MOST_KINDS).collect(),
    }))
}

/// Whether the run has asked this model. The kernel writes down each request before it is sent, with its model. A run of which nothing like
/// that is written has only the word of its worker.
fn has_asked(connection: &Connection, run_id: &str, model_id: &str) -> Result<bool> {
    let mut statement = connection.prepare_cached(
        "SELECT count(*) = 0 OR total(model_id = ?2) > 0 FROM budget_entries WHERE run_id = ?1 AND model_id IS NOT NULL",
    )?;
    Ok(statement.query_row(params![run_id, model_id], |row| row.get(0))?)
}

/// Adds the flags of a run to the day, for a model that it has asked. The caller has made sure that the run is the work of a person.
pub(crate) fn count_in(tx: &Transaction<'_>, run_id: &str, used: &Used, now_ms: i64) -> Result<()> {
    if !has_asked(tx, run_id, &used.model_id)? {
        return Ok(());
    }
    let mut add = tx.prepare_cached(
        "INSERT INTO flag_uses (flag_id, model_id, day, times) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(flag_id, model_id, day) DO UPDATE SET times = times + excluded.times",
    )?;
    for flag in &used.flags {
        add.execute(params![
            flag.flag_id,
            used.model_id,
            day(now_ms),
            flag.times
        ])?;
    }
    Ok(())
}

/// The days of a figure. An older one is read by nobody.
const DAYS: i64 = 30;

pub(crate) fn has_old_days(connection: &Connection, now_ms: i64) -> Result<bool> {
    Ok(connection.query_row(
        "SELECT EXISTS (SELECT 1 FROM flag_uses WHERE day <= ?1)",
        [day(now_ms) - DAYS],
        |row| row.get(0),
    )?)
}

/// Takes away the days that no figure reads any more. Returns how many rows went.
pub(crate) fn forget_in(connection: &Connection, now_ms: i64) -> Result<usize> {
    Ok(connection.execute(
        "DELETE FROM flag_uses WHERE day <= ?1",
        [day(now_ms) - DAYS],
    )?)
}

/// The day of a moment, counted from 1970 in UTC.
pub(crate) fn day(now_ms: i64) -> i64 {
    now_ms.div_euclid(DAY_MS)
}

/// The uses of a flag in the last 30 days, as a column of a statement over `feature_flags`, whose parameter `:today` is the last one of them.
/// A day after it was dated by a clock that was ahead. The row for every model has the uses of all models. Every run reads the flags, so a
/// count that does not read is left out and takes no flag away, and the sum is a number that every program reads exactly.
pub(crate) const TIMES: &str =
    "(SELECT CAST(min(total(u.times), 9007199254740991.0) AS INTEGER) FROM flag_uses u WHERE u.flag_id = feature_flags.flag_id
     AND feature_flags.model_id IN ('*', u.model_id) AND u.day > :today - 30 AND u.day <= :today
     AND typeof(u.times) = 'integer' AND u.times > 0)";
