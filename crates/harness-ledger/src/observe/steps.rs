//! The events of a run as codes, names of tools and numbers. What the events say in words stays where it is.

use crate::clock::contract_millis;
use crate::error::Result;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// A name that does not look like one can be text of a model or of a person, so it is not passed on.
const OTHER: &str = "other";
const LONGEST_NAME: usize = 64;
/// Tools of these classes change nothing. Looking around is no work that a person would want done for them.
const LOOKING: [&str; 4] = ["read", "search", "memory", "session"];
/// A change has another content each time. That there was one is what counts.
const CHANGING: [&str; 2] = ["edit", "write"];

/// Something that happened several times, by its code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Counted {
    pub code: String,
    pub times: i64,
}

/// Checks of one kind with the same end.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Decided {
    pub kind: String,
    pub is_required: bool,
    pub outcome: String,
    pub times: i64,
}

/// The calls of one tool that ended in the same way.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Step {
    pub tool: String,
    /// `None`: they worked.
    pub code: Option<String>,
    pub times: i64,
    /// The last call of the tool ended like this, so nothing repaired it.
    pub is_last: bool,
    /// Of the calls whose time is known.
    pub total_ms: i64,
    pub longest_ms: i64,
}

#[derive(Default)]
pub(super) struct Done {
    pub turns: i64,
    pub compactions: i64,
    pub repairs: i64,
    pub retries: Vec<Counted>,
    pub refused_answers: Vec<Counted>,
    pub steps: Vec<Step>,
    /// The calls that did something, in their order and each one once in a row. This never leaves the ledger.
    pub work: Vec<String>,
}

#[derive(Default)]
struct Calls {
    times: i64,
    total_ms: i64,
    longest_ms: i64,
}

pub(super) fn of(connection: &Connection, run_id: &str) -> Result<Done> {
    let mut events = connection.prepare_cached(
        "SELECT event_type, ts_utc, payload_json -> '$.payload' FROM stream_events
         WHERE run_id = ?1 AND event_type IN ('status', 'tool_start', 'tool_result') ORDER BY run_seq",
    )?;
    let mut rows = events.query([run_id])?;
    let mut done = Done::default();
    let mut begun: BTreeMap<(i64, i64), (Option<i64>, String)> = BTreeMap::new();
    let mut calls: BTreeMap<(String, Option<String>), Calls> = BTreeMap::new();
    let mut last: BTreeMap<String, Option<String>> = BTreeMap::new();
    let mut retries = BTreeMap::new();
    let mut refused = BTreeMap::new();
    while let Some(row) = rows.next()? {
        let (kind, at, text): (String, String, Option<String>) =
            (row.get(0)?, row.get(1)?, row.get(2)?);
        // An event that cannot be read says nothing, and the others still count.
        let Some(event) = text.and_then(|text| serde_json::from_str::<Value>(&text).ok()) else {
            continue;
        };
        let place = event["turn"].as_i64().zip(event["call"].as_i64());
        let phase = event["phase"].as_str().unwrap_or_default();
        match (kind.as_str(), phase) {
            ("tool_start", _) => {
                let class = event["tool_class"].as_str().unwrap_or_default().to_owned();
                if let Some(place) = place {
                    begun.insert(place, (contract_millis(&at), class));
                }
            }
            ("tool_result", _) | ("status", "inside_result") => {
                let known = place.and_then(|place| begun.get(&place));
                let taken = match phase {
                    "inside_result" => event["ms"].as_i64(),
                    _ => known
                        .and_then(|(from, _)| contract_millis(&at)?.checked_sub((*from)?))
                        .filter(|ms| *ms >= 0),
                };
                let tool = name_of(&event["tool"]);
                let works = event["ok"].as_bool() == Some(true);
                let code = (!works).then(|| code_of(&event["code"]));
                if works && let Some((_, class)) = known {
                    done.did(class, &tool, &event["call_key"]);
                }
                let calls = calls.entry((tool.clone(), code.clone())).or_default();
                calls.times += 1;
                calls.total_ms = calls.total_ms.saturating_add(taken.unwrap_or(0));
                calls.longest_ms = calls.longest_ms.max(taken.unwrap_or(0));
                last.insert(tool, code);
            }
            ("status", "request") => done.turns += 1,
            // A conversation that goes on from another one begins with its messages. That is no shortening.
            ("status", "context") if event["follows"].is_null() => done.compactions += 1,
            ("status", "repair") => done.repairs += 1,
            ("status", "retry") => *retries.entry(word_of(&event["reason"])).or_insert(0) += 1,
            ("status", "answer") if !event["refused"].is_null() => {
                *refused.entry(code_of(&event["refused"])).or_insert(0) += 1;
            }
            _ => {}
        }
    }
    done.retries = counted(retries);
    done.refused_answers = counted(refused);
    done.steps = calls
        .into_iter()
        .map(|((tool, code), calls)| Step {
            is_last: last.get(&tool) == Some(&code),
            tool,
            code,
            times: calls.times,
            total_ms: calls.total_ms,
            longest_ms: calls.longest_ms,
        })
        .collect();
    Ok(done)
}

impl Done {
    fn did(&mut self, class: &str, tool: &str, call_key: &Value) {
        if LOOKING.contains(&class) {
            return;
        }
        let step = match call_key.as_str() {
            Some(key) if !CHANGING.contains(&class) => key.to_owned(),
            _ => tool.to_owned(),
        };
        if self.work.last() != Some(&step) {
            self.work.push(step);
        }
    }
}

/// How the checks of the task ended, by the receipt.
pub(super) fn checks(connection: &Connection, run_id: &str) -> Result<Vec<Decided>> {
    let mut statement = connection.prepare_cached(
        "SELECT coalesce(a.value ->> '$.kind', 'other'), coalesce(a.value ->> '$.required', 1), c.value ->> '$.outcome', count(*)
         FROM runs r JOIN json_each(r.receipt_json, '$.checks') c
         LEFT JOIN json_each(r.contract_json, '$.acceptance_checks') a ON a.value ->> '$.check_id' = c.value ->> '$.check_id'
         WHERE r.run_id = ?1 GROUP BY 1, 2, 3 ORDER BY 1, 2, 3",
    )?;
    let rows = statement.query_map([run_id], |row| {
        Ok(Decided {
            kind: row.get(0)?,
            is_required: row.get(1)?,
            outcome: row.get(2)?,
            times: row.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn counted(times: BTreeMap<String, i64>) -> Vec<Counted> {
    times
        .into_iter()
        .map(|(code, times)| Counted { code, times })
        .collect()
}

/// The name of a tool. A model can ask for a tool that does not exist, so the name can be anything.
fn name_of(value: &Value) -> String {
    known(value, |letter| {
        letter.is_ascii_alphanumeric() || "_.:/-".contains(letter)
    })
}

/// A code as the harness writes it: `ERR_TOOL_ARGUMENTS`.
fn code_of(value: &Value) -> String {
    known(value, |letter| {
        letter.is_ascii_uppercase() || letter.is_ascii_digit() || letter == '_'
    })
}

/// A reason as the harness writes it: `provider_timeout`.
fn word_of(value: &Value) -> String {
    known(value, |letter| {
        letter.is_ascii_lowercase() || letter.is_ascii_digit() || letter == '_'
    })
}

fn known(value: &Value, fits: impl Fn(char) -> bool) -> String {
    match value.as_str() {
        Some(text) if !text.is_empty() && text.len() <= LONGEST_NAME && text.chars().all(fits) => {
            text.to_owned()
        }
        _ => OTHER.to_owned(),
    }
}
