//! The entries of a session as a tree (plan §7.6 "Session tree"): every entry with its place in time, the run that wrote it and the
//! exact message behind it. So a conversation can go on from any entry, also in a fork, and not only from the last one.

use crate::blobs;
use crate::codec::from_stored;
use crate::entries::{self, EntryRecord};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The most entries that one answer has.
const MOST: u32 = 1_000;

/// An entry with what the tree needs to know beside it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EntryNode {
    /// Grows with every entry. The order in which entries were written, whatever their branch is.
    pub seq: i64,
    pub entry: EntryRecord,
    /// The run of this session that wrote it.
    pub run_id: Option<String>,
    /// The handles of the exact message, in order.
    pub message: Option<Vec<String>>,
}

/// A page of the tree, oldest first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EntryNodes {
    pub nodes: Vec<EntryNode>,
    /// The runs of the session that have not ended, oldest first. Whoever opens the session again finds here what still works, or
    /// waits for a worker.
    pub open_runs: Vec<String>,
}

/// The entries of a session after a place in time, of every branch.
pub fn nodes(ledger: &Ledger, session_id: &str, after: i64, limit: u32) -> Result<EntryNodes> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT rowid FROM session_entries WHERE session_id = ?1 AND rowid > ?2 ORDER BY rowid LIMIT ?3",
        )?;
        let places: Vec<i64> = statement
            .query_map(params![session_id, after, limit.min(MOST)], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let mut open = connection.prepare(
            "SELECT run_id FROM runs WHERE session_id = ?1
               AND state NOT IN ('succeeded', 'failed', 'cancelled', 'budget_exhausted') ORDER BY rowid",
        )?;
        Ok(EntryNodes {
            nodes: places
                .into_iter()
                .map(|place| node(connection, place))
                .collect::<Result<_>>()?,
            open_runs: open
                .query_map([session_id], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?,
        })
    })
}

fn node(connection: &rusqlite::Connection, place: i64) -> Result<EntryNode> {
    let (entry_id, run_id, message): (String, Option<String>, Option<String>) = connection
        .query_row(
            "SELECT entry_id, run_id, message_json FROM session_entries WHERE rowid = ?1",
            [place],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
    Ok(EntryNode {
        seq: place,
        entry: entries::load_on(connection, &entry_id)?,
        run_id,
        message: message.as_deref().map(from_stored).transpose()?,
    })
}

/// Says which run wrote an entry, and where its exact message is. In the transaction that writes the entry.
pub(crate) fn wrote_in(
    tx: &Transaction<'_>,
    entry_id: &str,
    run_id: &str,
    message: Option<&Value>,
) -> Result<()> {
    tx.execute(
        "UPDATE session_entries SET run_id = ?2, message_json = ?3 WHERE entry_id = ?1",
        params![entry_id, run_id, message.map(crate::codec::canonical)],
    )?;
    blobs::refer_in(tx, "snapshot", entry_id, message)
}

/// A copy in a fork has the same message, and keeps it by itself.
pub(crate) fn copied_in(tx: &Transaction<'_>, from: &str, to: &str) -> Result<()> {
    let message: Option<String> = tx.query_row(
        "SELECT message_json FROM session_entries WHERE entry_id = ?1",
        [from],
        |row| row.get(0),
    )?;
    let Some(message) = message else {
        return Ok(());
    };
    tx.execute(
        "UPDATE session_entries SET message_json = ?2 WHERE entry_id = ?1",
        params![to, message],
    )?;
    blobs::refer(tx, "fork", to, [message.as_str()])
}

/// The path to one entry of this session, oldest first, for a fork that begins there. The turn has to be the one of the entry, so that
/// the fork and its turn snapshots end at the same point.
pub(crate) fn path_in(
    tx: &Transaction<'_>,
    session_id: &str,
    entry_id: &str,
    turn: i64,
) -> Result<Vec<EntryRecord>> {
    let leaf = entries::load_on(tx, entry_id)
        .ok()
        .filter(|entry| entry.session_id == session_id)
        .ok_or_else(|| LedgerError::NotFound(format!("entry {entry_id}")))?;
    if leaf.turn_index != turn {
        return Err(LedgerError::ContractRule {
            path: "/at_turn".into(),
            message: "the turn is not the one of the entry".into(),
        });
    }
    entries::branch_on(tx, entry_id)
}
