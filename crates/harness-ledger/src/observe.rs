//! What the observer of the self-upgrade engine may know about the runs of a person (plan §10.1 step 1 and H10): codes, names of tools,
//! times and counts. The words of a conversation, of a file or of a tool are never in an answer, and neither is a digest of them, so
//! nobody who asks here has to be trusted with leaving them out.
//!
//! The observer reads a page of the runs that have ended, thinks about it, and writes what it found together with the place where the page
//! ended. Both go into one transaction. A stop in between loses nothing and counts nothing twice.

use crate::clock::{contract_millis, utc_text};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::telemetry::{self, NewTelemetry};
use crate::used::UsedParts;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;

mod kin;
mod lineage;
mod steps;
pub(crate) mod stored;

pub use steps::{Counted, Decided, Step};

/// The most runs of one page. A page is read while the ledger is held.
pub const MOST_RUNS: u32 = 50;
/// A page ends before its runs have more events than this. One run is always read, however long it was.
const MOST_OWN: i64 = 20_000;
/// The most events that a page reads, those of its own runs and those of the earlier runs that they are compared with. So the time of a page
/// does not grow with the history of a project.
const MOST_READ: i64 = 60_000;
/// The most events that one page of runs can leave.
const MOST_EVENTS: usize = 1_000;

/// One run that has ended, without a word of it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ObservedRun {
    /// The place of its end among all ends.
    pub seq: i64,
    pub run_id: String,
    /// The first run of its task. Another one took over when that one failed, and so on.
    pub task_id: String,
    /// The run that took the task over from this one. What became of the task is told there.
    pub went_on_as: Option<String>,
    /// Works for another run, so it is a part of a task and no task.
    pub is_helper: bool,
    /// The conversation, also through its forks.
    pub conversation_id: String,
    pub project_id: Option<String>,
    pub mode: String,
    /// The origins of everything that this run came from, sorted. `unknown` stands for an origin that nobody wrote down.
    pub came_from: Vec<String>,
    pub state: String,
    pub state_reason: Option<String>,
    pub ended_utc: String,
    /// `None` when the clock was set back in between.
    pub wall_ms: Option<i64>,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
    pub task_class: Option<String>,
    pub language: Option<String>,
    pub project_type: Option<String>,
    /// The digest of what stood behind the choice of the model: rules, template, settings and computer.
    pub policy: Option<String>,
    /// Tokens by the receipt. `None` is unknown, never zero.
    pub prompt_tokens: Option<i64>,
    pub cached_tokens: Option<i64>,
    pub completion_tokens: Option<i64>,
    /// `None` when nobody knows it.
    pub cost_usd: Option<f64>,
    /// Requests to the model.
    pub turns: i64,
    /// How often the conversation was made shorter.
    pub compactions: i64,
    /// How often the checks sent the model back to work.
    pub repairs: i64,
    pub checks: Vec<Decided>,
    pub retries: Vec<Counted>,
    /// Answers of the model that were no use, by code.
    pub refused_answers: Vec<Counted>,
    /// The short forms of an output that were not enough: how often the model has read the whole one after that, by the name of the form.
    pub asked_filters: Vec<Counted>,
    pub steps: Vec<Step>,
    /// The flags and the parts of the harness that it worked with. The run that ends its task tells it of the whole task, with the runs before
    /// it and all helpers. `None` when nobody has said it: then nobody knows it.
    pub used: Option<UsedParts>,
    /// The first run of the project that was asked for the same thing, when this one is not the first. `None` for a follow-up: what `go on`
    /// asks for depends on the conversation. Also `None` for a helper and for a run that is not the work of a person, and nothing ever points
    /// to one of these.
    pub same_request_as: Option<String>,
    /// The first run of the project that took the same steps. The run itself when nobody did before it, or when those who did lie behind what
    /// a page reads ([`MOST_READ`]). `None` when there were too few, and for the runs that are never compared.
    pub same_work_as: Option<String>,
}

/// A page of the runs that nobody has looked at yet.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Unread {
    /// Where the page begins.
    pub after: i64,
    pub runs: Vec<ObservedRun>,
    /// Where it ends. The same as `after` when there is nothing new.
    pub through: i64,
}

/// What the observer found in a page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Findings {
    /// `after` and `through` of the page.
    pub after: i64,
    pub through: i64,
    pub events: Vec<NewTelemetry>,
}

/// The oldest runs that have ended and that nobody has looked at.
pub fn unread(ledger: &Ledger, limit: u32) -> Result<Unread> {
    ledger.read(|connection| {
        let after = place(connection)?;
        let mut ends = ends(connection, after, None, limit.clamp(1, MOST_RUNS))?;
        ends.truncate(that_fit(&ends));
        let through = ends.last().map_or(after, |end| end.seq);
        let runs = read(connection, &ends)?.into_iter().map(|(run, _)| run);
        Ok(Unread {
            after,
            runs: runs.collect(),
            through,
        })
    })
}

/// Keeps the findings and goes on to the end of the page. Another observer that was faster has moved the place, and then nothing is kept.
pub fn keep_in(ledger: &Ledger, tx: &Transaction<'_>, found: &Findings) -> Result<i64> {
    if place(tx)? != found.after {
        return Err(LedgerError::StaleBase);
    }
    if found.events.len() > MOST_EVENTS {
        return Err(rule("/events", "a page leaves at most 1000 events"));
    }
    let ends = ends(tx, found.after, Some(found.through), MOST_RUNS)?;
    if ends.last().map(|end| end.seq) != Some(found.through) {
        return Err(rule(
            "/through",
            "a page ends where one of its runs has ended",
        ));
    }
    for (run, kept) in read(tx, &ends)? {
        tx.execute(
            "INSERT INTO observed_runs (seq, run_id, project_id, request_of, work_of, work_steps) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![run.seq, run.run_id, run.project_id, kept.request_of, run.same_work_as, kept.steps],
        )?;
    }
    for event in &found.events {
        telemetry::record_in(ledger, tx, event)?;
    }
    Ok(found.through)
}

/// `keep_in`, in a transaction of its own.
pub fn keep(ledger: &Ledger, found: &Findings) -> Result<i64> {
    ledger.write(|tx| keep_in(ledger, tx, found))
}

fn place(connection: &Connection) -> Result<i64> {
    let place = connection.query_row(
        "SELECT coalesce(max(seq), 0) FROM observed_runs",
        [],
        |row| row.get(0),
    )?;
    Ok(place)
}

/// The place at which a run has ended.
struct End {
    seq: i64,
    run_id: String,
    events: i64,
}

/// The places at which runs have ended. Success ends with `done` and every other end with `error`, and only the ledger can write the state of
/// an end. A run ends once: a second end is damage, and it would be refused with every page, because a run is kept once.
fn ends(connection: &Connection, after: i64, through: Option<i64>, limit: u32) -> Result<Vec<End>> {
    let mut statement = connection.prepare_cached(
        "SELECT e.seq_id, e.run_id, (SELECT max(run_seq) FROM stream_events WHERE run_id = e.run_id) FROM stream_events e
         WHERE e.event_type IN ('done', 'error')
           AND CASE WHEN json_valid(e.payload_json) THEN e.payload_json ->> '$.payload.terminal_state' END IS NOT NULL
           AND e.seq_id > ?1 AND (?2 IS NULL OR e.seq_id <= ?2)
           AND EXISTS (SELECT 1 FROM runs r WHERE r.run_id = e.run_id)
           AND NOT EXISTS (SELECT 1 FROM observed_runs o WHERE o.run_id = e.run_id) ORDER BY e.seq_id LIMIT ?3",
    )?;
    let rows = statement.query_map(params![after, through, limit], |row| {
        Ok(End {
            seq: row.get(0)?,
            run_id: row.get(1)?,
            events: stored::number(row, 2).unwrap_or(0),
        })
    })?;
    let mut ends = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut seen = BTreeSet::new();
    ends.retain(|end| seen.insert(end.run_id.clone()));
    Ok(ends)
}

/// How many of these runs fit into one page.
fn that_fit(ends: &[End]) -> usize {
    let mut events = 0_i64;
    let too_many = ends.iter().position(|end| {
        events = events.saturating_add(end.events);
        events > MOST_OWN
    });
    too_many.map_or(ends.len(), |at| at.max(1))
}

/// What later runs are compared with.
struct Kept {
    request_of: Option<String>,
    /// The number of steps by which the way of working is known.
    steps: i64,
}

/// What was looked up for the runs of a page before this one.
struct Before {
    talks: lineage::Talks,
    kin: kin::Page,
}

fn read(connection: &Connection, ends: &[End]) -> Result<Vec<(ObservedRun, Kept)>> {
    let own = ends
        .iter()
        .map(|end| end.events)
        .fold(0, i64::saturating_add);
    let mut before = Before {
        talks: lineage::Talks::default(),
        kin: kin::Page::new(MOST_READ.saturating_sub(own)),
    };
    ends.iter()
        .map(|end| read_one(connection, end, &mut before))
        .collect()
}

struct Row {
    project_id: Option<String>,
    state: Option<String>,
    state_reason: Option<String>,
    updated_at: Option<String>,
    /// The mode of the conversation.
    mode: Option<String>,
    /// What cannot be read any more is `null`.
    contract: Value,
    receipt: Value,
}

fn read_one(
    connection: &Connection,
    end: &End,
    before: &mut Before,
) -> Result<(ObservedRun, Kept)> {
    let run_id = end.run_id.as_str();
    let row = connection
        .prepare_cached(
            "SELECT r.project_id, r.state, r.state_reason, r.updated_at, s.mode, r.contract_json, r.receipt_json
             FROM runs r LEFT JOIN sessions s USING (session_id) WHERE r.run_id = ?1",
        )?
        .query_row([run_id], |row| {
            Ok(Row {
                project_id: stored::text(row, 0),
                state: stored::text(row, 1),
                state_reason: stored::text(row, 2),
                updated_at: stored::text(row, 3),
                mode: stored::text(row, 4),
                contract: stored::json(row, 5),
                receipt: stored::json(row, 6),
            })
        })?;
    let line = lineage::of(connection, &mut before.talks, run_id)?;
    let done = steps::of(connection, run_id)?;
    let route = route_of(connection, run_id)?;
    let project_id = row.project_id.as_deref();
    // A run of a person never points to a trial, and the parts of a task are no requests and no habits. So they are not compared at all.
    // Neither is a rewind or a command of the person: nobody has asked a model for it.
    let is_compared =
        line.is_real_work() && !line.is_helper && !lineage::asks_no_model(&row.contract);
    let request_of = match row.contract["goal"].as_str() {
        Some(goal) if is_compared && !line.is_follow_up => {
            Some(before.kin.request(connection, project_id, run_id, goal)?)
        }
        _ => None,
    };
    let same_work_as = if is_compared {
        before
            .kin
            .same_work(connection, project_id, run_id, &done.work)?
    } else {
        None
    };
    let steps = match same_work_as {
        Some(_) => i64::try_from(done.work.len()).unwrap_or(i64::MAX),
        None => 0,
    };
    let usage = &row.receipt["usage"];
    let [fresh, cached_tokens, completion_tokens] = [
        "input_uncached_tokens",
        "input_cached_tokens",
        "output_tokens",
    ]
    .map(|name| stored::amount(&usage[name]));
    let mode = row.contract["mode"].as_str().or(row.mode.as_deref());
    let used = if line.is_helper || line.went_on_as.is_some() {
        done.used
    } else {
        crate::used::in_task(connection, &line.task_id)?
    };
    let run = ObservedRun {
        seq: end.seq,
        run_id: run_id.to_owned(),
        task_id: line.task_id,
        went_on_as: line.went_on_as,
        is_helper: line.is_helper,
        conversation_id: line.conversation_id,
        mode: steps::word(mode.unwrap_or_default()),
        came_from: line.came_from,
        state: steps::word(row.state.as_deref().unwrap_or_default()),
        state_reason: row.state_reason.as_deref().map(steps::word),
        ended_utc: ended_utc(&row),
        wall_ms: wall_ms(&row.receipt),
        provider_id: route.provider_id,
        model_id: route.model_id,
        task_class: route.task_class,
        language: route.language,
        project_type: route.project_type,
        policy: route.policy,
        // A run that nobody could ask how much it read has a receipt without that number. A sum that is too large is no number either.
        prompt_tokens: fresh
            .zip(cached_tokens)
            .map(|(fresh, cached)| fresh + cached)
            .filter(|sum| *sum <= stored::MOST),
        cached_tokens,
        completion_tokens,
        cost_usd: crate::routes::cost_of(connection, run_id)?,
        turns: done.turns,
        compactions: done.compactions,
        repairs: done.repairs,
        checks: steps::checks(&row.contract, &row.receipt),
        retries: done.retries,
        refused_answers: done.refused_answers,
        asked_filters: done.asked_filters,
        steps: done.steps,
        used,
        same_request_as: request_of.clone().filter(|first| first != run_id),
        same_work_as,
        project_id: row.project_id,
    };
    Ok((run, Kept { request_of, steps }))
}

/// The end by the receipt, or the last change of the row. When nobody can read a time there, it is one that is over for long.
fn ended_utc(row: &Row) -> String {
    [
        row.receipt["finished_utc"].as_str(),
        row.updated_at.as_deref(),
    ]
    .into_iter()
    .flatten()
    .find(|text| contract_millis(text).is_some())
    .map_or_else(|| utc_text(0), str::to_owned)
}

fn wall_ms(receipt: &Value) -> Option<i64> {
    crate::routes::wall_ms(
        receipt["started_utc"].as_str()?,
        receipt["finished_utc"].as_str()?,
    )
}

#[derive(Default)]
struct Route {
    provider_id: Option<String>,
    model_id: Option<String>,
    task_class: Option<String>,
    language: Option<String>,
    project_type: Option<String>,
    policy: Option<String>,
}

/// The kind of the task, as the router saw it, and the model that was asked last. A run without a decision still has its requests.
fn route_of(connection: &Connection, run_id: &str) -> Result<Route> {
    let route = connection
        .prepare_cached(
            "SELECT provider_id, model_id, task_class, language, project_type, policy FROM route_decisions
             WHERE run_id = ?1 ORDER BY step DESC LIMIT 1",
        )?
        .query_row([run_id], |row| {
            Ok(Route {
                provider_id: stored::text(row, 0),
                model_id: stored::text(row, 1),
                task_class: stored::text(row, 2),
                language: stored::text(row, 3),
                project_type: stored::text(row, 4),
                policy: stored::text(row, 5),
            })
        })
        .optional()?
        .unwrap_or_default();
    let asked = connection
        .prepare_cached(
            "SELECT provider_id, model_id FROM budget_entries
             WHERE run_id = ?1 AND kind != 'refunded' AND tokens > 0 AND model_id IS NOT NULL ORDER BY rowid DESC LIMIT 1",
        )?
        .query_row([run_id], |row| {
            Ok(stored::text(row, 0).zip(stored::text(row, 1)))
        })
        .optional()?;
    Ok(match asked.flatten() {
        Some((provider_id, model_id)) => Route {
            provider_id: Some(provider_id),
            model_id: Some(model_id),
            ..route
        },
        None => route,
    })
}

/// The steps of a run that did not work and the answers that were no use, by code.
pub(crate) fn error_codes(connection: &Connection, run_id: &str) -> Result<Vec<Counted>> {
    let done = steps::of(connection, run_id)?;
    let steps = done.steps.into_iter().filter_map(|step| {
        let times = step.times;
        step.code.map(|code| Counted { code, times })
    });
    Ok(steps.chain(done.refused_answers).collect())
}

fn rule(path: &str, message: &str) -> LedgerError {
    LedgerError::ContractRule {
        path: path.into(),
        message: message.into(),
    }
}
