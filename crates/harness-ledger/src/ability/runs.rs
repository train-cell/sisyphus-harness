//! What a run says about the exercise that a model got in it. All of it comes from the record that the kernel keeps, and nothing from
//! whoever asks.

use super::{Attempt, PROJECT, rule};
use crate::codec::parse_stored;
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::runs::{is_terminal, load};
use crate::sessions;
use harness_protocol::contracts_generated::run_generated::{RunState, Surface};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

/// What a run has to be to count for an exercise.
#[derive(Debug, Clone, Copy)]
pub struct Wanted<'a> {
    pub provider_id: &'a str,
    pub model_id: &'a str,
    pub version: &'a str,
    pub quantization: Option<&'a str>,
    /// The words of the exercise, byte for byte.
    pub goal: &'a str,
    pub most_tokens: i64,
    pub most_wall_ms: i64,
    /// The runs that were there when the exercise was handed out.
    pub runs_before: i64,
}

/// What a run has shown.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shown {
    /// The folder in which it has worked.
    pub root: String,
    /// The project that its texts belong to.
    pub project_id: String,
    /// Why it ended, or `None` when it came to its end.
    pub ended: Option<String>,
    /// The most calls that the model made in one answer.
    pub calls_together: u64,
    /// The pieces of its last answer (`evidence://…`), in their order. Empty when it gave none.
    pub last_answer: Vec<String>,
    /// Why this exercise cannot have a fair verdict any more, or `None`. It has one try, by the model that is measured and nobody else.
    pub spoiled: Option<&'static str>,
}

/// The number of the newest run. Numbers only go up while a kernel works, and the clock can be set back.
pub fn newest_run_in(connection: &Connection) -> Result<i64> {
    let sql = "SELECT coalesce(max(rowid), 0) FROM runs";
    Ok(connection.query_row(sql, [], |row| row.get(0))?)
}

/// `newest_run_in`, for whoever holds no transaction.
pub fn newest_run(ledger: &Ledger) -> Result<i64> {
    ledger.read(newest_run_in)
}

/// Looks at a run that somebody names for an exercise. One that does not count is refused with the reason, and nothing changes by that.
pub fn shown(ledger: &Ledger, run_id: &str, wanted: &Wanted<'_>) -> Result<Shown> {
    ledger.read(|connection| shown_on(connection, run_id, wanted))
}

fn shown_on(connection: &Connection, run_id: &str, wanted: &Wanted<'_>) -> Result<Shown> {
    let wrong = |message: &str| Err(rule("/run_id".into(), message));
    let run = match load(connection, run_id) {
        Err(LedgerError::NotFound(_)) => return wrong("there is no such run"),
        found => found?,
    };
    let number: Option<i64> = connection
        .query_row(
            "SELECT rowid FROM runs WHERE run_id = ?1",
            [run_id],
            |row| row.get(0),
        )
        .optional()?;
    if number.is_none_or(|number| number <= wanted.runs_before) {
        return wrong("this run is older than its exercise");
    }
    let session = sessions::load_on(connection, &run.session_id)?;
    if session.surface != Surface::Eval || session.project_id.as_deref() != Some(PROJECT) {
        return wrong("this run was no measurement of a model");
    }
    let profile = format!("{}/{}", wanted.provider_id, wanted.model_id);
    if session.model_profile != profile {
        return wrong("this run worked with another model");
    }
    if run.contract.goal != wanted.goal {
        return wrong("this run had another task");
    }
    if run.parent_run_id.is_some() {
        return wrong("this run worked for another one");
    }
    let caps = &run.contract.caps;
    let is_within = |cap: Option<i64>, most: i64| cap.is_some_and(|cap| cap <= most);
    if !is_within(caps.max_tokens, wanted.most_tokens)
        || !is_within(caps.max_wall_ms, wanted.most_wall_ms)
    {
        return wrong("this run was allowed more than the exercise gives");
    }
    if !is_terminal(run.state) {
        return wrong("this run has not ended");
    }
    if is_used(connection, run_id)? {
        return wrong("this run belongs to an earlier measurement");
    }
    let told = told_by(connection, run_id)?;
    let ours = (json!(wanted.version), json!(wanted.quantization));
    if told.models.is_empty() || told.models.iter().any(|one| *one != ours) {
        return wrong("this run did not work with this version of the model");
    }
    let is_resumed = run.lease_epoch != 0 || told.models.len() != 1;
    let spoiled = if is_resumed {
        Some("a second worker went on with an exercise")
    } else {
        spoiled_by(connection, run_id, &run.session_id, &profile, wanted)?
    };
    let ended = (run.state != RunState::Succeeded).then(|| {
        run.state_reason.unwrap_or_else(|| {
            let state = json!(run.state);
            state.as_str().unwrap_or("unknown").to_owned()
        })
    });
    Ok(Shown {
        root: run.contract.project.root.to_string(),
        project_id: PROJECT.to_owned(),
        ended,
        calls_together: told.calls_together,
        last_answer: told.last_answer,
        spoiled,
    })
}

/// What other runs and the budget say against a fair try. The words of a rehearsal can differ from those of the exercise, so every run
/// of a measurement with this model counts as one. The runtime reserves budget before each request, also for a model without a price.
fn spoiled_by(
    connection: &Connection,
    run_id: &str,
    session_id: &str,
    profile: &str,
    wanted: &Wanted<'_>,
) -> Result<Option<&'static str>> {
    let tries: i64 = connection.query_row(
        "SELECT count(*) FROM runs r JOIN sessions s USING (session_id)
         WHERE r.rowid > ?1 AND (json_extract(r.contract_json, '$.goal') = ?2
             OR (s.surface = 'eval' AND s.project_id = ?3 AND s.model_profile = ?4))",
        params![wanted.runs_before, wanted.goal, PROJECT, profile],
        |row| row.get(0),
    )?;
    if tries != 1 {
        return Ok(Some("an exercise was tried more than once"));
    }
    let in_session: i64 = connection.query_row(
        "SELECT count(*) FROM runs WHERE session_id = ?1",
        [session_id],
        |row| row.get(0),
    )?;
    if in_session != 1 {
        return Ok(Some(
            "an exercise was given in a conversation that had more in it",
        ));
    }
    let (asked, ours): (i64, i64) = connection.query_row(
        "WITH RECURSIVE tree(run_id) AS (
             SELECT ?1 UNION SELECT r.run_id FROM runs r JOIN tree t ON r.parent_run_id = t.run_id)
         SELECT count(*), count(*) FILTER (WHERE b.provider_id = ?2 AND b.model_id IS ?3)
         FROM tree t JOIN budget_entries b ON b.run_id = t.run_id",
        params![run_id, wanted.provider_id, wanted.model_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    Ok(match (asked, ours) {
        (0, _) => Some("nothing shows that the model was asked for an exercise"),
        _ if asked != ours => Some("another model was asked for an exercise too"),
        _ => None,
    })
}

/// What the events of a run say about its model.
#[derive(Default)]
pub(crate) struct Told {
    /// Version and quantization, once for each time that it began to work. Such an event is never thinned out.
    pub models: Vec<(Value, Value)>,
    pub calls_together: u64,
    pub last_answer: Vec<String>,
}

pub(crate) fn told_by(connection: &Connection, run_id: &str) -> Result<Told> {
    let mut statement = connection.prepare(
        "SELECT payload_json FROM stream_events WHERE run_id = ?1 AND event_type = 'status' ORDER BY run_seq",
    )?;
    let rows = statement.query_map([run_id], |row| row.get::<_, String>(0))?;
    let mut told = Told::default();
    for text in rows {
        let event = parse_stored(&text?)?;
        let payload = &event["payload"];
        if payload["phase"] == "setup" {
            told.models.push((
                payload["model_version"].clone(),
                payload["model_quantization"].clone(),
            ));
        }
        if payload["phase"] == "answer" {
            let calls = payload["calls"].as_u64().unwrap_or(0);
            told.calls_together = told.calls_together.max(calls);
            let pieces = payload["message"].as_array().map_or(&[][..], Vec::as_slice);
            told.last_answer = pieces
                .iter()
                .filter_map(|piece| piece.as_str().map(str::to_owned))
                .collect();
        }
    }
    Ok(told)
}

fn is_used(connection: &Connection, run_id: &str) -> Result<bool> {
    let sql = "SELECT EXISTS (SELECT 1 FROM ability_runs WHERE run_id = ?1)";
    Ok(connection.query_row(sql, [run_id], |row| row.get(0))?)
}

/// A run proves something once: it stands in one attempt of one measurement.
pub(super) fn check_once(tx: &Transaction<'_>, attempts: &[Attempt]) -> Result<()> {
    let mut seen = BTreeSet::new();
    for (index, attempt) in attempts.iter().enumerate() {
        let is_new = seen.insert(attempt.run_id.as_str());
        if !is_new || is_used(tx, &attempt.run_id)? {
            return Err(rule(
                format!("/attempts/{index}/run_id"),
                "this run has counted before",
            ));
        }
    }
    Ok(())
}

const COUNTED: [&str; 4] = [
    "input_uncached_tokens",
    "input_cached_tokens",
    "output_tokens",
    "cost_usd",
];

/// What all runs of a measurement have used, also those that only looked at the speed. A number that one of them does not know is not
/// known for all of them either.
pub(super) fn usage_in(tx: &Transaction<'_>, profile: &str, runs_before: i64) -> Result<Value> {
    let mut statement = tx.prepare(
        "SELECT r.receipt_json FROM runs r JOIN sessions s USING (session_id)
         WHERE r.rowid > ?1 AND s.surface = 'eval' AND s.project_id = ?2 AND s.model_profile = ?3",
    )?;
    let rows = statement.query_map(params![runs_before, PROJECT, profile], |row| {
        row.get::<_, Option<String>>(0)
    })?;
    let mut tokens = [Some(0_u64); 3];
    let mut cost = Some(0.0_f64);
    for text in rows {
        let receipt = text?.map_or(Ok(Value::Null), |text| parse_stored(&text))?;
        let usage = &receipt["usage"];
        for (sum, name) in tokens.iter_mut().zip(COUNTED) {
            let more = usage[name].as_u64();
            *sum = sum.zip(more).and_then(|(sum, more)| sum.checked_add(more));
        }
        cost = cost
            .zip(usage["cost_usd"].as_f64())
            .map(|(sum, more)| sum + more);
    }
    let mut usage = Map::new();
    for (name, sum) in COUNTED.into_iter().zip(tokens) {
        usage.insert(name.to_owned(), json!(sum));
    }
    usage.insert(COUNTED[3].to_owned(), json!(cost));
    Ok(Value::Object(usage))
}
