//! The events of a run as codes, names of tools and numbers. What the events say in words stays where it is.

use super::stored;
use crate::clock::contract_millis;
use crate::error::Result;
use crate::used::UsedParts;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use unicode_normalization::UnicodeNormalization;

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
    pub asked_filters: Vec<Counted>,
    pub steps: Vec<Step>,
    pub used: Option<UsedParts>,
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
    let mut asked = BTreeMap::new();
    while let Some(row) = rows.next()? {
        // An event that cannot be read says nothing, and the others still count.
        let Some(kind) = stored::text(row, 0) else {
            continue;
        };
        let at = stored::text(row, 1).and_then(|at| contract_millis(&at));
        let whole = stored::json(row, 2);
        let event = &whole["payload"];
        let place = event["turn"].as_i64().zip(event["call"].as_i64());
        let phase = event["phase"].as_str().unwrap_or_default();
        match (kind.as_str(), phase) {
            ("tool_start", _) => {
                let class = event["tool_class"].as_str().unwrap_or_default().to_owned();
                if let Some(place) = place {
                    begun.insert(place, (at, class));
                }
            }
            // This call never ran: the task was stopped, or another call of the same answer was no use. That says nothing about the tool.
            ("tool_result", _) if event["ok"] != true && event["failure_key"].is_null() => {}
            ("tool_result", _) | ("status", "inside_result") => {
                let is_inside = kind == "status";
                // Only the runtime begins a call. What a script says about its own calls is the word of the worker.
                let known = place
                    .and_then(|place| begun.get(&place))
                    .filter(|_| !is_inside);
                let taken = if is_inside {
                    event["ms"].as_i64()
                } else {
                    known.and_then(|(from, _)| at?.checked_sub((*from)?))
                };
                let taken = taken.unwrap_or(0).clamp(0, stored::MOST);
                let tool = name_of(&event["tool"], known.is_some());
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
                calls.total_ms = (calls.total_ms + taken).min(stored::MOST);
                calls.longest_ms = calls.longest_ms.max(taken);
            }
            ("status", "request") => done.turns += 1,
            // A conversation that goes on from another one begins with its messages. That is no shortening.
            ("status", "context") if event["follows"].is_null() => done.compactions += 1,
            ("status", "repair") => done.repairs += 1,
            // The end of a run writes it, so the last one counts. When nobody can read it any more, nobody knows what was used.
            ("status", "used") => done.used = crate::used::in_event(&whole),
            ("status", "retry") => count(&mut retries, word_of(&event["reason"])),
            ("status", "answer") if !event["refused"].is_null() => {
                count(&mut refused, code_of(&event["refused"]));
            }
            // It is written again each time the number has doubled, so the largest one counts.
            ("status", "filter_asked") => {
                let times = event["asked"].as_i64().unwrap_or(0).clamp(0, stored::MOST);
                let most = one_of(&mut asked, word_of(&event["filter"]), |_| OTHER.to_owned());
                *most = times.max(*most);
            }
            _ => {}
        }
    }
    done.retries = counted(retries);
    done.refused_answers = counted(refused);
    done.asked_filters = counted(asked);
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

/// How the checks of the task ended, by the receipt. A check of which nobody can say any more whether it had to pass had to.
pub(super) fn checks(contract: &Value, receipt: &Value) -> Vec<Decided> {
    let list = |value: &Value| value.as_array().cloned().unwrap_or_default();
    let asked = list(&contract["acceptance_checks"]);
    let mut decided: BTreeMap<(String, bool, String), i64> = BTreeMap::new();
    for check in list(&receipt["checks"]) {
        let id = check["check_id"].as_str();
        let wanted = asked
            .iter()
            .find(|one| id.is_some() && one["check_id"].as_str() == id);
        let kind = wanted.map_or_else(|| OTHER.to_owned(), |one| word_of(&one["kind"]));
        let is_required = wanted.and_then(|one| one["required"].as_bool());
        let place = (
            kind,
            is_required.unwrap_or(true),
            word_of(&check["outcome"]),
        );
        *decided.entry(place).or_default() += 1;
    }
    decided
        .into_iter()
        .map(|((kind, is_required, outcome), times)| Decided {
            kind,
            is_required,
            outcome,
            times,
        })
        .collect()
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
/// the name is its own text, so it has to look like a name. Whoever works in Greek can name it in Greek.
fn name_of(value: &Value, is_there: bool) -> String {
    let is_taken = |letter: char| letter.is_ascii_alphanumeric() || "_-".contains(letter);
    if is_there {
        return known(value, |text| text.chars().all(is_taken));
    }
    // An accent can be a letter of its own, and the name is the same. One letter too many is enough to refuse it.
    let text: String = value
        .as_str()
        .unwrap_or_default()
        .nfc()
        .take(LONGEST_NAME + 1)
        .collect();
    fitting(&text, |text| {
        has_words(text, |letters| are_latin(letters) || are_greek(letters))
    })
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
    has_words(text, are_latin)
}

/// `are_letters`: whether a word without its digits is in one alphabet that is taken.
fn has_words(text: &str, are_letters: impl Fn(&str) -> bool) -> bool {
    let is_word = |word: &str| {
        let letters = word.trim_end_matches(|letter: char| letter.is_ascii_digit());
        letters.chars().count() <= LONGEST_WORD
            && word.len() - letters.len() <= 3
            && are_letters(letters)
            && (word.is_empty() || !letters.is_empty())
    };
    text.contains(char::is_alphabetic) && text.split(['_', '-']).all(is_word)
}

fn are_latin(letters: &str) -> bool {
    letters.chars().all(|letter| letter.is_ascii_alphabetic())
}

fn are_greek(letters: &str) -> bool {
    let is_greek = |letter: char| {
        matches!(letter, '\u{370}'..='\u{3ff}' | '\u{1f00}'..='\u{1fff}') && letter.is_alphabetic()
    };
    letters.chars().all(is_greek)
}

/// A reason as the harness writes it: `provider_timeout`. A worker can write there what it wants.
fn word_of(value: &Value) -> String {
    word(value.as_str().unwrap_or_default())
}

pub(super) fn word(text: &str) -> String {
    let fits = |text: &str| {
        is_like_a_name(text) && !text.contains(|l: char| l.is_ascii_uppercase() || l == '-')
    };
    fitting(text, fits)
}

fn known(value: &Value, fits: impl Fn(&str) -> bool) -> String {
    fitting(value.as_str().unwrap_or_default(), fits)
}

fn fitting(text: &str, fits: impl Fn(&str) -> bool) -> String {
    if !text.is_empty() && text.chars().count() <= LONGEST_NAME && fits(text) {
        text.to_owned()
    } else {
        OTHER.to_owned()
    }
}
