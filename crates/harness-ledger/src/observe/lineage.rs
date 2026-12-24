//! What a run came from and which task it belongs to (plan H10, decision D32). A run below another one is a helper of that one, or it took
//! the task over when that one had failed. A follow-up has no run above it: the conversation joins it to what was before.

use crate::error::Result;
use rusqlite::{Connection, OptionalExtension};
use std::collections::BTreeSet;

/// Stands for an origin that nobody wrote down. It is never taken for the work of a person.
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

pub(super) fn of(connection: &Connection, run_id: &str) -> Result<Line> {
    let mut above = connection.prepare_cached(
        "SELECT r.parent_run_id, r.takes_over, r.session_id, o.origin_id
         FROM runs r LEFT JOIN run_origins o USING (run_id) WHERE r.run_id = ?1",
    )?;
    let mut came_from = BTreeSet::new();
    let mut sessions = Vec::new();
    let mut task_id = run_id.to_owned();
    let mut is_helper = false;
    let mut next = Some(run_id.to_owned());
    while let Some(at) = next {
        let (parent, takes_over, session, origin): (Option<String>, bool, String, Option<String>) =
            above.query_row([&at], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })?;
        came_from.insert(origin.unwrap_or_else(|| UNKNOWN.to_owned()));
        if !sessions.contains(&session) {
            sessions.push(session);
        }
        if let Some(parent) = &parent {
            is_helper |= !takes_over;
            if !is_helper {
                task_id.clone_from(parent);
            }
        }
        next = parent;
    }
    let mut conversation_id = String::new();
    for (at, session) in sessions.iter().enumerate() {
        let first = conversation(connection, session, &mut came_from)?;
        if at == 0 {
            conversation_id = first;
        }
    }
    let went_on_as = connection
        .prepare_cached("SELECT run_id FROM runs WHERE parent_run_id = ?1 AND takes_over = 1")?
        .query_row([run_id], |row| row.get(0))
        .optional()?;
    // The rows of runs are in the order in which the runs were submitted.
    let is_follow_up = connection
        .prepare_cached(
            "SELECT s.parent_session_id IS NOT NULL OR EXISTS (
               SELECT 1 FROM runs before WHERE before.session_id = r.session_id AND before.parent_run_id IS NULL AND before.rowid < r.rowid)
             FROM runs r JOIN sessions s USING (session_id) WHERE r.run_id = ?1",
        )?
        .query_row([&task_id], |row| row.get(0))?;
    Ok(Line {
        task_id,
        went_on_as,
        is_helper,
        is_follow_up,
        conversation_id,
        came_from: came_from.into_iter().collect(),
    })
}

/// Adds the origins of everything that was said in a conversation, also before it was forked. Gives the first session of it.
fn conversation(
    connection: &Connection,
    session_id: &str,
    came_from: &mut BTreeSet<String>,
) -> Result<String> {
    let mut session = connection
        .prepare_cached("SELECT surface, parent_session_id FROM sessions WHERE session_id = ?1")?;
    let mut origins = connection.prepare_cached(
        "SELECT DISTINCT coalesce(o.origin_id, 'unknown') FROM runs r LEFT JOIN run_origins o USING (run_id)
         WHERE r.session_id = ?1",
    )?;
    let mut at = session_id.to_owned();
    // A session that was forked from itself would never end.
    let mut seen = BTreeSet::new();
    while seen.insert(at.clone()) {
        let (surface, parent): (String, Option<String>) =
            session.query_row([&at], |row| Ok((row.get(0)?, row.get(1)?)))?;
        match surface.as_str() {
            "eval" => came_from.insert("eval_run".to_owned()),
            "cron" => came_from.insert("cron_run".to_owned()),
            _ => false,
        };
        for origin in origins.query_map([&at], |row| row.get(0))? {
            came_from.insert(origin?);
        }
        match parent {
            Some(parent) => at = parent,
            None => break,
        }
    }
    Ok(at)
}
