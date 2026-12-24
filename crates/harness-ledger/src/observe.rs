//! What the observer of the self-upgrade engine may know about the runs of a person (plan §10.1 step 1 and H10): codes, names of tools,
//! times and counts. The words of a conversation, of a file or of a tool are never in an answer, and neither is a digest of them, so
//! nobody who asks here has to be trusted with leaving them out.
//!
//! The observer reads a page of the runs that have ended, thinks about it, and writes what it found together with the place where the page
//! ended. Both go into one transaction. A stop in between loses nothing and counts nothing twice.

use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::telemetry::{self, NewTelemetry};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

mod kin;
mod lineage;
mod steps;

pub use steps::{Counted, Decided, Step};

/// The most runs of one page. A page is read while the ledger is held.
pub const MOST_RUNS: u32 = 50;
/// A page ends before its runs have more events than this. One run is always read, however long it was.
const MOST_READ: i64 = 20_000;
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
    pub steps: Vec<Step>,
    /// The first run of the project that was asked for the same thing, when this one is not the first. `None` for a follow-up: what `go on`
    /// asks for depends on the conversation. Also `None` for a run that is not the work of a person, and nothing ever points to one.
    pub same_request_as: Option<String>,
    /// The first run of the project that took the same steps. The run itself when nobody did before it, and `None` when there were too few.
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
        ends.truncate(that_fit(connection, &ends)?);
        let through = ends.last().map_or(after, |(seq, _)| *seq);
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
    if ends.last().map(|(seq, _)| *seq) != Some(found.through) {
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

/// The places at which runs have ended, with these runs. Success ends with `done` and every other end with `error`, and only the ledger
/// can write the state of an end.
fn ends(
    connection: &Connection,
    after: i64,
    through: Option<i64>,
    limit: u32,
) -> Result<Vec<(i64, String)>> {
    let mut statement = connection.prepare_cached(
        "SELECT seq_id, run_id FROM stream_events
         WHERE event_type IN ('done', 'error') AND CASE WHEN json_valid(payload_json) THEN payload_json ->> '$.payload.terminal_state' END IS NOT NULL
           AND seq_id > ?1 AND (?2 IS NULL OR seq_id <= ?2) ORDER BY seq_id LIMIT ?3",
    )?;
    let rows = statement.query_map(params![after, through, limit], |row| {
        Ok((row.get(0)?, row.get(1)?))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// How many of these runs fit into one page.
fn that_fit(connection: &Connection, ends: &[(i64, String)]) -> Result<usize> {
    let mut last =
        connection.prepare_cached("SELECT max(run_seq) FROM stream_events WHERE run_id = ?1")?;
    let mut events = 0_i64;
    for (at, (_, run_id)) in ends.iter().enumerate() {
        let of_run: i64 = last.query_row([run_id], |row| row.get(0))?;
        events = events.saturating_add(of_run);
        if at > 0 && events > MOST_READ {
            return Ok(at);
        }
    }
    Ok(ends.len())
}

/// What later runs are compared with.
struct Kept {
    request_of: Option<String>,
    /// The number of steps by which the way of working is known.
    steps: i64,
}

/// What was looked up for the runs of a page before this one.
#[derive(Default)]
struct Before {
    talks: lineage::Talks,
    kin: kin::Page,
}

fn read(connection: &Connection, ends: &[(i64, String)]) -> Result<Vec<(ObservedRun, Kept)>> {
    let mut before = Before::default();
    ends.iter()
        .map(|(seq, run_id)| read_one(connection, *seq, run_id, &mut before))
        .collect()
}

struct Row {
    project_id: Option<String>,
    /// `None` when nobody can read the contract any more.
    goal: Option<String>,
    mode: String,
    state: String,
    state_reason: Option<String>,
    times: (Option<String>, Option<String>),
    ended_utc: String,
    tokens: [Option<i64>; 3],
}

fn read_one(
    connection: &Connection,
    seq: i64,
    run_id: &str,
    before: &mut Before,
) -> Result<(ObservedRun, Kept)> {
    let row = connection
        .prepare_cached(
            "SELECT r.project_id, contract ->> '$.goal', coalesce(contract ->> '$.mode', s.mode), r.state, r.state_reason,
                    receipt ->> '$.started_utc', receipt ->> '$.finished_utc', r.updated_at,
                    receipt ->> '$.usage.input_uncached_tokens', receipt ->> '$.usage.input_cached_tokens',
                    receipt ->> '$.usage.output_tokens'
             FROM (SELECT *, CASE WHEN json_valid(contract_json) THEN contract_json END AS contract,
                          CASE WHEN json_valid(receipt_json) THEN receipt_json END AS receipt
                   FROM runs WHERE run_id = ?1) r JOIN sessions s USING (session_id)",
        )?
        .query_row([run_id], |row| {
            Ok(Row {
                project_id: row.get(0)?,
                goal: row.get(1)?,
                mode: row.get(2)?,
                state: row.get(3)?,
                state_reason: row.get(4)?,
                times: (row.get(5)?, row.get(6)?),
                ended_utc: row.get(7)?,
                tokens: [row.get(8)?, row.get(9)?, row.get(10)?],
            })
        })?;
    let line = lineage::of(connection, &mut before.talks, run_id)?;
    let done = steps::of(connection, run_id)?;
    let route = route_of(connection, run_id)?;
    let project_id = row.project_id.as_deref();
    // A run of a person never points to a trial, so what a trial asked for and did is not compared at all.
    let is_real_work = line.is_real_work();
    let request_of = match &row.goal {
        Some(goal) if is_real_work && !line.is_follow_up => {
            Some(before.kin.request(connection, project_id, run_id, goal)?)
        }
        _ => None,
    };
    let same_work_as = if is_real_work {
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
    // A run that nobody could ask how much it read has a receipt without that number.
    let [fresh, cached, completion_tokens] = row.tokens;
    let run = ObservedRun {
        seq,
        run_id: run_id.to_owned(),
        task_id: line.task_id,
        went_on_as: line.went_on_as,
        is_helper: line.is_helper,
        conversation_id: line.conversation_id,
        project_id: row.project_id,
        mode: row.mode,
        came_from: line.came_from,
        state: row.state,
        state_reason: row.state_reason,
        ended_utc: row.times.1.clone().unwrap_or(row.ended_utc),
        wall_ms: wall_ms(&row.times),
        provider_id: route.provider_id,
        model_id: route.model_id,
        task_class: route.task_class,
        language: route.language,
        project_type: route.project_type,
        policy: route.policy,
        prompt_tokens: fresh.zip(cached).map(|(fresh, cached)| fresh + cached),
        cached_tokens: cached,
        completion_tokens,
        cost_usd: crate::routes::cost_of(connection, run_id)?,
        turns: done.turns,
        compactions: done.compactions,
        repairs: done.repairs,
        checks: steps::checks(connection, run_id)?,
        retries: done.retries,
        refused_answers: done.refused_answers,
        steps: done.steps,
        same_request_as: request_of.clone().filter(|first| first != run_id),
        same_work_as,
    };
    Ok((run, Kept { request_of, steps }))
}

fn wall_ms((begin, end): &(Option<String>, Option<String>)) -> Option<i64> {
    crate::routes::wall_ms(begin.as_deref()?, end.as_deref()?)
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
                provider_id: row.get(0)?,
                model_id: row.get(1)?,
                task_class: row.get(2)?,
                language: row.get(3)?,
                project_type: row.get(4)?,
                policy: row.get(5)?,
            })
        })
        .optional()?
        .unwrap_or_default();
    let asked: Option<(String, String)> = connection
        .prepare_cached(
            "SELECT provider_id, model_id FROM budget_entries
             WHERE run_id = ?1 AND kind != 'refunded' AND tokens > 0 AND model_id IS NOT NULL ORDER BY rowid DESC LIMIT 1",
        )?
        .query_row([run_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?;
    Ok(match asked {
        Some((provider_id, model_id)) => Route {
            provider_id: Some(provider_id),
            model_id: Some(model_id),
            ..route
        },
        None => route,
    })
}

fn rule(path: &str, message: &str) -> LedgerError {
    LedgerError::ContractRule {
        path: path.into(),
        message: message.into(),
    }
}
