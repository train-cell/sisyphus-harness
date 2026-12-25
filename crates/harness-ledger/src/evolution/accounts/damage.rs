//! What of the accounts does not read (plan §4 rule 9). Everything goes on without it, and the owner hears of it (`kernel.health`, the doctor).

use super::open_pause;
use crate::error::Result;
use crate::ledger::Ledger;
use crate::observe::stored;
use rusqlite::Connection;
use std::collections::BTreeSet;

/// Whoever has more of it than this has seen enough.
const MOST: usize = 50;

/// Something that was stored and does not read any more.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub enum Damage {
    /// The harness still waits, and only nobody can say since when or because of which month.
    Pause,
    /// A request has a number of tokens that is none. In a session of a canary it is one of this change, and the session is left out. In a trial
    /// it counts as nothing.
    Tokens {
        artifact_id: Option<String>,
        candidate_id: Option<String>,
    },
}

/// All of it, as it stands now. What the owner has put in order is not named again.
pub fn damage(ledger: &Ledger) -> Result<Vec<Damage>> {
    ledger.read(|connection| {
        let mut found = BTreeSet::new();
        if open_pause(connection)?.is_some_and(|pause| pause.is_damaged()) {
            found.insert(Damage::Pause);
        }
        // The condition is the one of the index `idx_budget_unread`.
        let mut statement = connection.prepare_cached(
            "SELECT DISTINCT run_id FROM budget_entries WHERE typeof(tokens) != 'integer' OR tokens < 0",
        )?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            if found.len() >= MOST {
                break;
            }
            if let Some(run_id) = stored::text(row, 0) {
                found.extend(changes_of(connection, &run_id)?);
            }
        }
        Ok(found.into_iter().collect())
    })
}

/// The changes that were tried in the session of this run, or of a run above it.
fn changes_of(connection: &Connection, run_id: &str) -> Result<Vec<Damage>> {
    let mut statement = connection.prepare_cached(
        "WITH RECURSIVE above(run_id) AS (
           SELECT ?1 UNION SELECT r.parent_run_id FROM runs r JOIN above a USING (run_id) WHERE r.parent_run_id IS NOT NULL)
         SELECT DISTINCT c.artifact_id, v.candidate_id FROM above a JOIN runs r USING (run_id)
         JOIN session_versions v USING (session_id) LEFT JOIN evolution_candidates c USING (candidate_id)",
    )?;
    let rows = statement.query_map([run_id], |row| {
        Ok(Damage::Tokens {
            artifact_id: stored::text(row, 0),
            candidate_id: stored::text(row, 1),
        })
    })?;
    let found: Vec<Damage> = rows.collect::<rusqlite::Result<_>>()?;
    if found.is_empty() {
        return Ok(vec![Damage::Tokens {
            artifact_id: None,
            candidate_id: None,
        }]);
    }
    Ok(found)
}
