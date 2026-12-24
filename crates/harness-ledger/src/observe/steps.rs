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
const LONGEST_WORD: usize = 24;
/// So many kinds of one thing are told apart in a run. A model can invent another name with every call, and a page has to fit a line.
const MOST_KINDS: usize = 64;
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
        "SELECT event_type, ts_utc, payload_json FROM stream_events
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
        let (kind, at, text): (String, String, String) = (row.get(0)?, row.get(1)?, row.get(2)?);
        // An event that cannot be read says nothing, and the others still count.
        let Ok(whole) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let event = &whole["payload"];
        let place = event["turn"].as_i64().zip(event["call"].as_i64());
        let phase = event["phase"].as_str().unwrap_or_default();
        match (kind.as_str(), phase) {
            ("tool_start", _) => {
                let class = event["tool_class"].as_str().unwrap_or_default().to_owned();
                if let Some(place) = place {
                    begun.insert(place, (contract_millis(&at), class));
                }
            }
            // This call never ran: the task was stopped, or another call of the same answer was no use. That says nothing about the tool.
            ("tool_result", _) if event["ok"] != true && event["failure_key"].is_null() => {}
            ("tool_result", _) | ("status", "inside_result") => {
                let known = place.and_then(|place| begun.get(&place));
                let taken = match phase {
                    "inside_result" => event["ms"].as_i64(),
                    _ => known
                        .and_then(|(from, _)| contract_millis(&at)?.checked_sub((*from)?))
                        .filter(|ms| *ms >= 0),
                };
                let is_there = known.is_some() || phase == "inside_result";
                let tool = name_of(&event["tool"], is_there);
                let works = event["ok"].as_bool() == Some(true);
                let code = (!works).then(|| code_of(&event["code"]));
                if works && let Some((_, class)) = known {
                    done.did(class, &tool, &event["call_key"]);
                }
                last.insert(tool.clone(), code.clone());
                let calls = one_of(&mut calls, (tool, code), |(_, code)| {
                    (OTHER.to_owned(), code.map(|_| OTHER.to_owned()))
                });
                calls.times += 1;
                calls.total_ms = calls.total_ms.saturating_add(taken.unwrap_or(0));
                calls.longest_ms = calls.longest_ms.max(taken.unwrap_or(0));
            }
            ("status", "request") => done.turns += 1,
            // A conversation that goes on from another one begins with its messages. That is no shortening.
            ("status", "context") if event["follows"].is_null() => done.compactions += 1,
            ("status", "repair") => done.repairs += 1,
            ("status", "retry") => count(&mut retries, word_of(&event["reason"])),
            ("status", "answer") if !event["refused"].is_null() => {
                count(&mut refused, code_of(&event["refused"]));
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
         FROM runs r JOIN json_each(CASE WHEN json_valid(r.receipt_json) THEN r.receipt_json ELSE '{}' END, '$.checks') c
         LEFT JOIN json_each(CASE WHEN json_valid(r.contract_json) THEN r.contract_json ELSE '{}' END, '$.acceptance_checks') a
           ON a.value ->> '$.check_id' = c.value ->> '$.check_id'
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

/// The place where something is counted. When there are too many kinds already, it is the one of all others.
fn one_of<K: Ord, V: Default>(
    kinds: &mut BTreeMap<K, V>,
    kind: K,
    other: impl Fn(K) -> K,
) -> &mut V {
    let is_known = kinds.len() < MOST_KINDS || kinds.contains_key(&kind);
    let place = if is_known { kind } else { other(kind) };
    kinds.entry(place).or_default()
}

fn count(times: &mut BTreeMap<String, i64>, code: String) {
    *one_of(times, code, |_| OTHER.to_owned()) += 1;
}

fn counted(times: BTreeMap<String, i64>) -> Vec<Counted> {
    times
        .into_iter()
        .map(|(code, times)| Counted { code, times })
        .collect()
}

/// The name of a tool. A tool that is there has a name that a provider takes. A model can also ask for one that is not there, and then
/// the name is its own text, so it has to look like a name.
fn name_of(value: &Value, is_there: bool) -> String {
    let fits = |text: &str| {
        text.chars()
            .all(|letter| letter.is_ascii_alphanumeric() || "_-".contains(letter))
            && (is_there || is_like_a_name(text))
    };
    known(value, fits)
}

/// A code as the harness writes it: `ERR_TOOL_ARGUMENTS`. A script can throw what looks like one.
fn code_of(value: &Value) -> String {
    known(value, |text| {
        text.starts_with("ERR_")
            && is_like_a_name(&text["ERR_".len()..])
            && !text.contains(|letter: char| letter.is_ascii_lowercase() || letter == '-')
    })
}

/// Words with `_` or `-` between them, and at most three digits after a word: `send_fax`, `utf8_decode`. A place, a number, a key and a
/// digest look different.
fn is_like_a_name(text: &str) -> bool {
    let is_word = |word: &str| {
        let letters = word.trim_end_matches(|letter: char| letter.is_ascii_digit());
        letters.len() <= LONGEST_WORD
            && word.len() - letters.len() <= 3
            && letters.chars().all(|letter| letter.is_ascii_alphabetic())
            && (word.is_empty() || !letters.is_empty())
    };
    text.contains(|letter: char| letter.is_ascii_alphabetic())
        && text.split(['_', '-']).all(is_word)
}

/// A reason as the harness writes it: `provider_timeout`.
fn word_of(value: &Value) -> String {
    known(value, |text| {
        text.chars()
            .all(|letter| letter.is_ascii_lowercase() || letter.is_ascii_digit() || letter == '_')
    })
}

fn known(value: &Value, fits: impl Fn(&str) -> bool) -> String {
    match value.as_str() {
        Some(text) if !text.is_empty() && text.len() <= LONGEST_NAME && fits(text) => {
            text.to_owned()
        }
        _ => OTHER.to_owned(),
    }
}
