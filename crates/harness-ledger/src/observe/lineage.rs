//! What a run came from and which task it belongs to (plan H10, decision D32). A run below another one is a helper of that one, or it took
//! the task over when that one had failed. A follow-up has no run above it: the conversation joins it to what was before.
//!
//! The same rule stands in `packages/runtime/src/learning/origin.ts`, and one test holds both against the same record.

use super::stored::{json, number, text};
use crate::error::Result;
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// The work of a person, and the jobs that a person has planned.
const REAL_WORK: [&str; 2] = ["user", "cron_run"];
/// Where nobody can say who wanted it. It is never taken for the work of a person.
const UNKNOWN: &str = "unknown";

pub(super) struct Line {
    pub task_id: String,
    pub went_on_as: Option<String>,
    pub is_helper: bool,
    /// Something was said in the conversation before this task.
    pub is_follow_up: bool,
    pub conversation_id: String,
    pub came_from: Vec<String>,
}

impl Line {
    /// Whether nothing of a trial, a test or a job of the harness stands behind the run.
    pub(super) fn is_real_work(&self) -> bool {
        self.came_from
            .iter()
            .all(|origin| REAL_WORK.contains(&origin.as_str()))
    }
}

/// What stands behind a conversation.
#[derive(Clone)]
struct Talk {
    /// The conversation from which it was forked, or it itself.
    first: String,
    came_from: BTreeSet<String>,
}

/// The conversations of a page. Many runs share one.
#[derive(Default)]
pub(super) struct Talks(BTreeMap<String, Talk>);

pub(super) fn of(connection: &Connection, talks: &mut Talks, run_id: &str) -> Result<Line> {
    let mut above = connection
        .prepare_cached("SELECT parent_run_id, takes_over FROM runs WHERE run_id = ?1")?;
    let mut task_id = run_id.to_owned();
    let mut is_helper = false;
    let mut next = Some(run_id.to_owned());
    // A run that stands above itself, also through others, would never end.
    let mut seen = BTreeSet::new();
    while let Some(at) = next.take().filter(|at| seen.insert(at.clone())) {
        let found = above
            .query_row([&at], |row| Ok((text(row, 0), number(row, 1) == Some(1))))
            .optional()?;
        let Some((parent, takes_over)) = found else {
            break;
        };
        if !is_helper {
            task_id = at;
        }
        is_helper |= parent.is_some() && !takes_over;
        next = parent;
    }
    let session = connection
        .prepare_cached("SELECT session_id FROM runs WHERE run_id = ?1")?
        .query_row([run_id], |row| Ok(text(row, 0)))?
        .unwrap_or_default();
    let talk = talks.behind(connection, &session)?;
    let went_on_as = connection
        .prepare_cached(
            "SELECT run_id FROM runs WHERE parent_run_id = ?1 AND takes_over = 1 AND run_id != ?1",
        )?
        .query_row([run_id], |row| Ok(text(row, 0)))
        .optional()?
        .flatten();
    let is_follow_up = follows_words(connection, &task_id)?;
    Ok(Line {
        task_id,
        went_on_as,
        is_helper,
        is_follow_up,
        conversation_id: talk.first,
        came_from: talk.came_from.into_iter().collect(),
    })
}

/// A run in which nobody has asked a model for anything. That of a rewind has no tool, and that of a command of the person (`!`) only the
/// shell; the one check of both is of the person. Their goals are lines of the program, and a person can type the same line, so the goal
/// decides nothing. The runtime makes these contracts in `packages/runtime/src/interaction/rewind-run.ts` and `command-run.ts`.
pub(super) fn asks_no_model(contract: &Value) -> bool {
    let Some(tools) = contract["tool_classes"].as_array() else {
        return false;
    };
    let target = match tools.as_slice() {
        [] => "rewind",
        [only] if only == "shell" => "command",
        _ => return false,
    };
    contract["acceptance_checks"]
        .as_array()
        .is_some_and(|checks| {
            checks
                .iter()
                .any(|check| check["kind"] == "person" && check["target"] == target)
        })
}

/// Whether something was said in the conversation before this task, or before the conversation was forked. A rewind says nothing, and
/// neither does a command that the person has run by themselves.
fn follows_words(connection: &Connection, task_id: &str) -> Result<bool> {
    let is_fork = connection
        .prepare_cached(
            "SELECT s.parent_session_id IS NOT NULL FROM runs r LEFT JOIN sessions s USING (session_id) WHERE r.run_id = ?1",
        )?
        .query_row([task_id], |row| row.get(0))?;
    if is_fork {
        return Ok(true);
    }
    // The rows of runs are in the order in which the runs were submitted. The first one is hardly ever one of these.
    let mut before = connection.prepare_cached(
        "SELECT before.contract_json FROM runs r JOIN runs before USING (session_id)
         WHERE r.run_id = ?1 AND before.parent_run_id IS NULL AND before.rowid < r.rowid ORDER BY before.rowid",
    )?;
    let mut rows = before.query([task_id])?;
    while let Some(row) = rows.next()? {
        if !asks_no_model(&json(row, 0)) {
            return Ok(true);
        }
    }
    Ok(false)
}

impl Talks {
    fn behind(&mut self, connection: &Connection, session_id: &str) -> Result<Talk> {
        if let Some(known) = self.0.get(session_id) {
            return Ok(known.clone());
        }
        let talk = Talk {
            first: first_of(connection, session_id)?,
            came_from: origins_behind(connection, session_id)?,
        };
        self.0.insert(session_id.to_owned(), talk.clone());
        Ok(talk)
    }
}

/// The session from which this one was forked, also through others.
fn first_of(connection: &Connection, session_id: &str) -> Result<String> {
    let mut parent = connection
        .prepare_cached("SELECT parent_session_id FROM sessions WHERE session_id = ?1")?;
    let mut at = session_id.to_owned();
    // A session that was forked from itself would never end.
    let mut seen = BTreeSet::new();
    while seen.insert(at.clone()) {
        let above = parent.query_row([&at], |row| Ok(text(row, 0)));
        match above.optional()?.flatten() {
            Some(above) => at = above,
            None => break,
        }
    }
    Ok(at)
}

/// The origins of everything that was said in a conversation, before it was forked, and in the conversations of the runs above its own.
/// Whoever writes next to the helper of a trial writes into a trial, whatever the run says about itself. An origin that nobody wrote
/// down is `unknown`, which is never taken for the work of a person.
fn origins_behind(connection: &Connection, session_id: &str) -> Result<BTreeSet<String>> {
    let mut surface =
        connection.prepare_cached("SELECT surface FROM sessions WHERE session_id = ?1")?;
    let mut origins = connection.prepare_cached(
        "SELECT DISTINCT o.origin_id FROM runs r LEFT JOIN run_origins o USING (run_id)
         WHERE r.session_id = ?1",
    )?;
    let mut above = connection.prepare_cached(
        "SELECT parent_session_id FROM sessions WHERE session_id = ?1 AND parent_session_id IS NOT NULL
         UNION SELECT p.session_id FROM runs r LEFT JOIN runs p ON p.run_id = r.parent_run_id
         WHERE r.session_id = ?1 AND r.parent_run_id IS NOT NULL",
    )?;
    let mut came_from = BTreeSet::new();
    let mut seen = BTreeSet::new();
    let mut open = vec![session_id.to_owned()];
    while let Some(at) = open.pop() {
        if !seen.insert(at.clone()) {
            continue;
        }
        let surface = surface
            .query_row([&at], |row| Ok(text(row, 0)))
            .optional()?;
        let from_it = match surface.flatten().as_deref() {
            Some("eval") => Some("eval_run"),
            Some("cron") => Some("cron_run"),
            Some(_) => None,
            None => Some(UNKNOWN),
        };
        came_from.extend(from_it.map(str::to_owned));
        for origin in origins.query_map([&at], |row| Ok(text(row, 0)))? {
            came_from.insert(origin?.unwrap_or_else(|| UNKNOWN.to_owned()));
        }
        // What stands above it and is not there any more can have been anything.
        for session in above.query_map([&at], |row| Ok(text(row, 0)))? {
            match session? {
                Some(session) => open.push(session),
                None => came_from.extend([UNKNOWN.to_owned()]),
            }
        }
    }
    Ok(came_from)
}
