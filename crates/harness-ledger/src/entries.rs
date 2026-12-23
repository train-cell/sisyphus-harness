//! Session entries: one row per entry, with a branch as a path of parents. The body is stored in the blob
//! store; the ledger keeps its digest and a search row with the folded text (plan Appendix A, "Session Tree
//! & Search", and Appendix H7).

use crate::blobs;
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::migrate::sha256_hex;
use crate::search_text;
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

/// Roles that an entry may have. Anything else is refused before it is stored.
pub const ROLES: [&str; 5] = ["user", "assistant", "tool", "summary", "steer"];

/// A new entry.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewEntry {
    /// The ID, when the caller has one.
    pub entry_id: Option<String>,
    /// The session.
    pub session_id: String,
    /// The entry it follows. `None` starts the tree.
    pub parent_entry_id: Option<String>,
    /// The turn.
    pub turn_index: i64,
    /// One of `ROLES`.
    pub role: String,
    /// The text. It is hashed and indexed; the caller stores the original body first (`blobs::put_in`, in the same
    /// transaction), and the entry then refers to it.
    pub body: String,
    /// The project, copied into the search row so that search can be limited to it.
    pub project_id: Option<String>,
}

/// One stored entry.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EntryRecord {
    /// The entry.
    pub entry_id: String,
    /// The session.
    pub session_id: String,
    /// The entry it follows.
    pub parent_entry_id: Option<String>,
    /// The turn.
    pub turn_index: i64,
    /// The role.
    pub role: String,
    /// Digest of the body in the blob store.
    pub content_sha256: String,
    /// When it was written.
    pub created_at: String,
}

/// A search hit.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EntryHit {
    /// The entry that matched.
    pub entry_id: String,
    /// Its session.
    pub session_id: String,
    /// Whether the exact accented words also matched, which ranks it first.
    pub exact: bool,
}

/// Appends an entry and its search row in one transaction.
pub fn append(ledger: &Ledger, request: &NewEntry) -> Result<EntryRecord> {
    ledger.write(|tx| append_in(ledger, tx, request))
}

pub fn append_in(ledger: &Ledger, tx: &Transaction<'_>, request: &NewEntry) -> Result<EntryRecord> {
    if !ROLES.contains(&request.role.as_str()) {
        return Err(LedgerError::ContractRule {
            path: "/role".into(),
            message: "the role is one of user, assistant, tool, summary, steer".into(),
        });
    }
    let now = ledger.now();
    let id = request
        .entry_id
        .clone()
        .unwrap_or_else(|| ledger.new_id("entry"));
    if let Some(parent) = &request.parent_entry_id {
        let parent_session: Option<String> = tx
            .query_row(
                "SELECT session_id FROM session_entries WHERE entry_id = ?1",
                [parent],
                |row| row.get(0),
            )
            .optional()?;
        match parent_session {
            None => return Err(LedgerError::NotFound(format!("entry {parent}"))),
            Some(session) if session != request.session_id => {
                return Err(LedgerError::ContractRule {
                    path: "/parent_entry_id".into(),
                    message: "a parent belongs to the same session".into(),
                });
            }
            Some(_) => {}
        }
    }
    tx.execute(
        "INSERT INTO session_entries (entry_id, session_id, parent_entry_id, turn_index, role, content_sha256, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            id,
            request.session_id,
            request.parent_entry_id,
            request.turn_index,
            request.role,
            sha256_hex(&request.body),
            now
        ],
    )?;
    insert_search_row(
        tx,
        &id,
        &request.session_id,
        request.project_id.as_deref(),
        &request.body,
    )?;
    let written = load(tx, &id)?;
    blobs::refer(tx, "snapshot", &id, [written.content_sha256.as_str()])?;
    Ok(written)
}

/// The path from the root to one entry, oldest first. A branch is this path.
pub fn branch(ledger: &Ledger, leaf_entry_id: &str) -> Result<Vec<EntryRecord>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "WITH RECURSIVE up(entry_id, depth) AS (
               SELECT entry_id, 0 FROM session_entries WHERE entry_id = ?1
               UNION ALL
               SELECT e.parent_entry_id, up.depth + 1 FROM session_entries e
               JOIN up ON e.entry_id = up.entry_id WHERE e.parent_entry_id IS NOT NULL)
             SELECT entry_id FROM up ORDER BY depth DESC",
        )?;
        let ids: Vec<String> = statement
            .query_map([leaf_entry_id], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        if ids.is_empty() {
            return Err(LedgerError::NotFound(format!("entry {leaf_entry_id}")));
        }
        ids.iter().map(|id| load_on(connection, id)).collect()
    })
}

/// Searches the entries of one session. Exact accented matches rank first, then the folded matches.
pub fn search(ledger: &Ledger, session_id: &str, query: &str, limit: u32) -> Result<Vec<EntryHit>> {
    let expression = search_text::query_expression(query)?;
    let exact = search_text::exact_query(query);
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT entry_id, session_id, instr(exact_terms, ?3) > 0 AS exact_hit
             FROM session_fts WHERE session_fts MATCH ?1 AND session_id = ?2
             ORDER BY exact_hit DESC, rank LIMIT ?4",
        )?;
        let rows = statement.query_map(
            params![expression, session_id, exact, i64::from(limit)],
            |row| {
                Ok(EntryHit {
                    entry_id: row.get(0)?,
                    session_id: row.get(1)?,
                    exact: row.get::<_, i64>(2)? == 1,
                })
            },
        )?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(LedgerError::from)
    })
}

/// Reads one entry.
pub fn get(ledger: &Ledger, entry_id: &str) -> Result<EntryRecord> {
    ledger.read(|connection| load_on(connection, entry_id))
}

/// Copies the entries of a session up to a turn into another session, with new IDs and the parents mapped.
/// The caller holds the transaction. Used by fork.
pub(crate) fn copy_up_to(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    source: &str,
    target: &str,
    at_turn: i64,
) -> Result<()> {
    let rows: Vec<EntryRecord> = {
        let mut statement = tx.prepare(
            // In the order they were written: a parent is always there before its child, whatever the IDs are.
            "SELECT entry_id FROM session_entries WHERE session_id = ?1 AND turn_index <= ?2 ORDER BY rowid",
        )?;
        let ids: Vec<String> = statement
            .query_map(params![source, at_turn], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        ids.iter().map(|id| load(tx, id)).collect::<Result<_>>()?
    };
    let mut mapping = std::collections::HashMap::new();
    for row in rows {
        let new_id = ledger.new_id("entry");
        let parent = row
            .parent_entry_id
            .as_ref()
            .and_then(|old| mapping.get(old).cloned());
        tx.execute(
            "INSERT INTO session_entries (entry_id, session_id, parent_entry_id, turn_index, role, content_sha256, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![new_id, target, parent, row.turn_index, row.role, row.content_sha256, row.created_at],
        )?;
        // The search row is copied with its folded body and exact terms; the project stays the same.
        tx.execute(
            "INSERT INTO session_fts (entry_id, session_id, project_id, body, exact_terms)
             SELECT ?1, ?2, project_id, body, exact_terms FROM session_fts WHERE entry_id = ?3",
            params![new_id, target, row.entry_id],
        )?;
        // The copy keeps the body by itself, also when the first session goes.
        blobs::refer(tx, "fork", &new_id, [row.content_sha256.as_str()])?;
        mapping.insert(row.entry_id.clone(), new_id);
    }
    Ok(())
}

fn insert_search_row(
    tx: &Transaction<'_>,
    entry_id: &str,
    session_id: &str,
    project_id: Option<&str>,
    body: &str,
) -> Result<()> {
    tx.execute(
        "INSERT INTO session_fts (entry_id, session_id, project_id, body, exact_terms) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            entry_id,
            session_id,
            project_id.unwrap_or(""),
            search_text::body_text(body),
            search_text::exact_terms(body)
        ],
    )?;
    Ok(())
}

fn load(tx: &Transaction<'_>, id: &str) -> Result<EntryRecord> {
    load_on(tx, id)
}

fn load_on(connection: &rusqlite::Connection, id: &str) -> Result<EntryRecord> {
    connection
        .query_row(
            "SELECT entry_id, session_id, parent_entry_id, turn_index, role, content_sha256, created_at
             FROM session_entries WHERE entry_id = ?1",
            [id],
            |row| {
                Ok(EntryRecord {
                    entry_id: row.get(0)?,
                    session_id: row.get(1)?,
                    parent_entry_id: row.get(2)?,
                    turn_index: row.get(3)?,
                    role: row.get(4)?,
                    content_sha256: row.get(5)?,
                    created_at: row.get(6)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("entry {id}")))
}
