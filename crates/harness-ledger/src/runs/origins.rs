//! Where a run comes from (plan §10.6: an immutable origin). It is written once, in the transaction that creates the run, and
//! nothing changes it. Whoever wants to know asks here, and never the client: the harness must not start work for itself
//! because somebody forgot, or left out, that the work above was its own.

use crate::codec::{enum_of, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::runs::is_terminal;
use harness_protocol::contracts_generated::run_generated::Surface;
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use std::collections::BTreeSet;

/// Writes the origin of a new run. A run that says nothing comes from what its parent comes from, and without a parent from
/// what its session is for.
pub(super) fn insert(
    tx: &Transaction<'_>,
    run_id: &str,
    parent_run_id: Option<&str>,
    stated: Option<OriginId>,
) -> Result<()> {
    let origin = match (stated, parent_run_id) {
        (Some(origin), _) => origin,
        (None, Some(parent)) => recorded(tx, parent)?.0,
        (None, None) => of_surface(surface_of(tx, run_id)?),
    };
    tx.execute(
        "INSERT INTO run_origins (run_id, origin_id) VALUES (?1, ?2)",
        params![run_id, text_of(&origin)?],
    )?;
    Ok(())
}

const fn of_surface(surface: Surface) -> OriginId {
    match surface {
        Surface::Cron => OriginId::CronRun,
        Surface::Eval => OriginId::EvalRun,
        Surface::Tui | Surface::Studio | Surface::Mobile | Surface::Whatsapp | Surface::Acp => {
            OriginId::User
        }
    }
}

fn surface_of(connection: &Connection, run_id: &str) -> Result<Surface> {
    let surface: String = connection.query_row(
        "SELECT s.surface FROM runs r JOIN sessions s USING (session_id) WHERE r.run_id = ?1",
        [run_id],
        |row| row.get(0),
    )?;
    enum_of(&surface)
}

/// The origin of one run and the run above it.
fn recorded(connection: &Connection, run_id: &str) -> Result<(OriginId, Option<String>)> {
    let found: Option<(String, Option<String>)> = connection
        .query_row(
            "SELECT o.origin_id, r.parent_run_id FROM runs r JOIN run_origins o USING (run_id) WHERE r.run_id = ?1",
            [run_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let (origin, parent) =
        found.ok_or_else(|| LedgerError::NotFound(format!("the origin of run {run_id}")))?;
    Ok((enum_of(&origin)?, parent))
}

/// The origin of a run, then those of every run above it. A run in a session of an evaluation or of the calendar is work of an
/// evaluation or of the calendar, whatever it said.
pub fn origins_in(connection: &Connection, run_id: &str) -> Result<Vec<OriginId>> {
    let mut origins = Vec::new();
    let mut next = Some(run_id.to_owned());
    while let Some(run_id) = next {
        let (origin, parent) = recorded(connection, &run_id)?;
        origins.push(origin);
        let of_session = of_surface(surface_of(connection, &run_id)?);
        if of_session != OriginId::User && of_session != origin {
            origins.push(of_session);
        }
        next = parent;
    }
    Ok(origins)
}

/// `origins_in`, outside of a transaction.
pub fn origins(ledger: &Ledger, run_id: &str) -> Result<Vec<OriginId>> {
    ledger.read(|connection| origins_in(connection, run_id))
}

/// Whether a person has started this run and speaks in it: nothing planned, tried or tested stands behind it, and it is no helper of another
/// run. A run that took over from one that had failed goes on with the same task.
pub fn is_led_by_a_person(ledger: &Ledger, run_id: &str) -> Result<bool> {
    ledger.read(|connection| {
        let is_of_a_person = |origin: &OriginId| *origin == OriginId::User;
        if !origins_in(connection, run_id)?.iter().all(is_of_a_person) {
            return Ok(false);
        }
        // `origins_in` has come to the end of the line above, so this does too.
        let mut above = connection
            .prepare_cached("SELECT parent_run_id, takes_over FROM runs WHERE run_id = ?1")?;
        let mut next = Some(run_id.to_owned());
        while let Some(run_id) = next {
            let (parent, takes_over): (Option<String>, bool) =
                above.query_row([&run_id], |row| Ok((row.get(0)?, row.get(1)?)))?;
            if parent.is_some() && !takes_over {
                return Ok(false);
            }
            next = parent;
        }
        Ok(true)
    })
}

/// How many runs a person waits for: started by a person, not ended, not waiting for that person, and changed at or after
/// `since_utc`. A run without a sign of life does not count, because its worker may have died.
pub fn foreground(ledger: &Ledger, since_utc: &str) -> Result<usize> {
    let count: i64 = ledger.read(|connection| {
        Ok(connection.query_row(
            "SELECT count(*) FROM runs r JOIN sessions s USING (session_id) JOIN run_origins o USING (run_id)
             WHERE r.state IN ('accepted', 'queued', 'running', 'verifying') AND r.updated_at >= ?1
               AND o.origin_id = 'user' AND s.surface NOT IN ('cron', 'eval')",
            [since_utc],
            |row| row.get(0),
        )?)
    })?;
    Ok(usize::try_from(count).unwrap_or(usize::MAX))
}

/// Whether a person asked for a run that is about to be created, or for a run above it. The other ones wait for room. A session
/// that is not there counts as one of a person, because the submit refuses it with its own answer.
pub fn is_for_a_person(
    ledger: &Ledger,
    session_id: &str,
    parent_run_id: Option<&str>,
    stated: Option<OriginId>,
) -> Result<bool> {
    ledger.read(|connection| {
        let surface: Option<String> = connection
            .query_row(
                "SELECT surface FROM sessions WHERE session_id = ?1",
                [session_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(surface) = surface else {
            return Ok(true);
        };
        let mut origins = match parent_run_id {
            Some(parent) => origins_in(connection, parent)?,
            None => Vec::new(),
        };
        origins.extend(stated);
        origins.push(of_surface(enum_of(&surface)?));
        Ok(origins.iter().all(|origin| *origin == OriginId::User))
    })
}

/// Which of these runs work: they have not ended, and none of the runs below them is among these. A run waits for the one below it.
pub fn working(ledger: &Ledger, run_ids: &[String]) -> Result<Vec<String>> {
    let ids = serde_json::json!(run_ids).to_string();
    let rows: Vec<(String, Option<String>, String)> = ledger.read(|connection| {
        let mut rows = connection.prepare(
            "SELECT run_id, parent_run_id, state FROM runs WHERE run_id IN (SELECT value FROM json_each(?1))",
        )?;
        let rows = rows.query_map([&ids], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })?;
    let mut open = Vec::new();
    for (run_id, parent, state) in rows {
        if !is_terminal(enum_of(&state)?) {
            open.push((run_id, parent));
        }
    }
    let waiting: BTreeSet<String> = open
        .iter()
        .filter_map(|(_, parent)| parent.clone())
        .collect();
    let all = open.into_iter().map(|(run_id, _)| run_id);
    Ok(all.filter(|run_id| !waiting.contains(run_id)).collect())
}

/// Whether nothing of a trial, of a test or of a job of the harness stands behind a run, by its origins: the work of a person, and the jobs
/// that a person has planned.
#[must_use]
pub fn is_real_work(origins: &[OriginId]) -> bool {
    origins
        .iter()
        .all(|origin| matches!(origin, OriginId::User | OriginId::CronRun))
}
