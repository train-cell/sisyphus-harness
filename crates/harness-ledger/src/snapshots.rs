//! Turn snapshots: what the context held at one committed turn, so that the context inspector can show it
//! and a fork can start from it (plan Appendix A, "Time-Travel Session Turn Snapshots").

use crate::blobs;
use crate::codec::{canonical, parse_stored};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::lists::{Page, check_limit};
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A snapshot to save. Its JSON fields are stored as canonical text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewSnapshot {
    /// The session.
    pub session_id: String,
    /// The turn it describes. One turn has one snapshot.
    pub turn_index: i64,
    /// The snapshot it builds on, if any.
    pub parent_snapshot_id: Option<String>,
    /// The project.
    pub project_id: Option<String>,
    /// The git branch.
    pub git_branch: Option<String>,
    /// The git head commit.
    pub git_head_sha: Option<String>,
    /// The model.
    pub model_id: String,
    /// The tokenizer profile.
    pub tokenizer_profile_id: String,
    /// Exact slot token breakdown.
    pub context_budget: Value,
    /// Ordered pointers and hashes to messages and tool handles.
    pub messages_manifest: Value,
    /// Hooks that fired, their decisions and durations.
    pub hooks_executed: Value,
    /// What was pinned, dropped or summarized, if compaction ran.
    pub compaction_diff: Option<Value>,
    /// The pinned state.
    pub pinned_state: Value,
}

/// A stored snapshot.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SnapshotRecord {
    /// The snapshot.
    pub snapshot_id: String,
    /// The session.
    pub session_id: String,
    /// The turn.
    pub turn_index: i64,
    /// The snapshot it builds on.
    pub parent_snapshot_id: Option<String>,
    /// The model.
    pub model_id: String,
    /// The JSON fields.
    pub context_budget: Value,
    /// The messages manifest.
    pub messages_manifest: Value,
    /// The hooks.
    pub hooks_executed: Value,
    /// The compaction diff.
    pub compaction_diff: Option<Value>,
    /// The pinned state.
    pub pinned_state: Value,
}

/// Saves the snapshot of a turn. Saving the same turn again with the same content returns the stored one;
/// other content for that turn is a conflict.
pub fn save(ledger: &Ledger, request: &NewSnapshot) -> Result<(SnapshotRecord, bool)> {
    ledger.write(|tx| save_in(ledger, tx, request))
}

pub fn save_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    request: &NewSnapshot,
) -> Result<(SnapshotRecord, bool)> {
    let now = ledger.now();
    let id = ledger.new_id("snapshot");
    if let Some(existing) = find(tx, &request.session_id, request.turn_index)? {
        let stored = load(tx, &existing)?;
        return if same_content(tx, request, &stored)? {
            Ok((stored, true))
        } else {
            Err(LedgerError::CommandConflict)
        };
    }
    tx.execute(
        "INSERT INTO session_turn_snapshots (snapshot_id, session_id, turn_index, parent_snapshot_id, ts_utc,
             project_id, git_branch, git_head_sha, model_id, tokenizer_profile_id, context_budget_json,
             messages_manifest_json, hooks_executed_json, compaction_diff_json, pinned_state_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            id,
            request.session_id,
            request.turn_index,
            request.parent_snapshot_id,
            now,
            request.project_id,
            request.git_branch,
            request.git_head_sha,
            request.model_id,
            request.tokenizer_profile_id,
            canonical(&request.context_budget),
            canonical(&request.messages_manifest),
            canonical(&request.hooks_executed),
            request.compaction_diff.as_ref().map(canonical),
            canonical(&request.pinned_state),
        ],
    )?;
    // The snapshot is what a person inspects and forks from later, so it keeps the content that it names.
    let named = [
        &request.messages_manifest,
        &request.hooks_executed,
        &request.pinned_state,
    ];
    let named = named.into_iter().chain(&request.compaction_diff);
    blobs::refer_in(tx, "snapshot", &id, named)?;
    Ok((load(tx, &id)?, false))
}

/// The snapshot of one turn.
pub fn get(ledger: &Ledger, session_id: &str, turn_index: i64) -> Result<SnapshotRecord> {
    ledger.read(|connection| {
        let id = find(connection, session_id, turn_index)?
            .ok_or_else(|| LedgerError::NotFound(format!("snapshot of turn {turn_index}")))?;
        load(connection, &id)
    })
}

/// One turn in the list of a session: what its context held, without the messages.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TurnSummary {
    pub snapshot_id: String,
    pub turn_index: i64,
    pub parent_snapshot_id: Option<String>,
    pub created_utc: String,
    pub model_id: String,
    pub git_branch: Option<String>,
    pub git_head_sha: Option<String>,
    pub context_budget: Value,
    /// How many hooks ran in it.
    pub hooks: i64,
    pub is_compacted: bool,
}

/// The turns of a session that have a snapshot, in their order. The cursor is the number of the last turn.
pub fn turns(
    ledger: &Ledger,
    session_id: &str,
    limit: u32,
    after: Option<&str>,
) -> Result<Page<TurnSummary>> {
    let limit = check_limit(limit)?;
    let from: i64 = after.map_or(Ok(-1), |cursor| {
        cursor.parse().map_err(|_| LedgerError::ContractRule {
            path: "/cursor".into(),
            message: "this cursor comes from no page of turns".into(),
        })
    })?;
    ledger.read(|connection| {
        connection
            .query_row("SELECT 1 FROM sessions WHERE session_id = ?1", [session_id], |_| Ok(()))
            .optional()?
            .ok_or_else(|| LedgerError::NotFound(format!("session {session_id}")))?;
        let mut statement = connection.prepare(
            "SELECT snapshot_id, turn_index, parent_snapshot_id, ts_utc, model_id, git_branch, git_head_sha, context_budget_json,
                    json_array_length(hooks_executed_json), compaction_diff_json IS NOT NULL
             FROM session_turn_snapshots WHERE session_id = ?1 AND turn_index > ?2 ORDER BY turn_index LIMIT ?3",
        )?;
        let fetch = i64::try_from(limit + 1).unwrap_or(i64::MAX);
        let mut rows = statement.query(params![session_id, from, fetch])?;
        let mut items = Vec::new();
        while let Some(row) = rows.next()? {
            items.push(TurnSummary {
                snapshot_id: row.get(0)?,
                turn_index: row.get(1)?,
                parent_snapshot_id: row.get(2)?,
                created_utc: row.get(3)?,
                model_id: row.get(4)?,
                git_branch: row.get(5)?,
                git_head_sha: row.get(6)?,
                context_budget: parse_stored(&row.get::<_, String>(7)?)?,
                hooks: row.get(8)?,
                is_compacted: row.get(9)?,
            });
        }
        let next_cursor = (items.len() > limit).then(|| {
            items.truncate(limit);
            items.last().map(|turn| turn.turn_index.to_string())
        });
        Ok(Page {
            items,
            next_cursor: next_cursor.flatten(),
        })
    })
}

/// Copies the snapshots up to a turn into a forked session. The caller holds the transaction. The copies
/// keep their order and their parent links, with new IDs.
pub(crate) fn copy_up_to(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    source: &str,
    target: &str,
    at_turn: i64,
) -> Result<()> {
    let mut statement = tx.prepare(
        "SELECT snapshot_id, turn_index, parent_snapshot_id, ts_utc, project_id, git_branch, git_head_sha,
                model_id, tokenizer_profile_id, context_budget_json, messages_manifest_json,
                hooks_executed_json, compaction_diff_json, pinned_state_json
         FROM session_turn_snapshots WHERE session_id = ?1 AND turn_index <= ?2 ORDER BY turn_index",
    )?;
    let rows: Vec<_> = statement
        .query_map(params![source, at_turn], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, String>(10)?,
                row.get::<_, String>(11)?,
                row.get::<_, Option<String>>(12)?,
                row.get::<_, String>(13)?,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    drop(statement);
    let mut mapping = std::collections::HashMap::new();
    for row in rows {
        let new_id = ledger.new_id("snapshot");
        let parent = row.2.as_ref().and_then(|old| mapping.get(old).cloned());
        tx.execute(
            "INSERT INTO session_turn_snapshots (snapshot_id, session_id, turn_index, parent_snapshot_id, ts_utc,
                 project_id, git_branch, git_head_sha, model_id, tokenizer_profile_id, context_budget_json,
                 messages_manifest_json, hooks_executed_json, compaction_diff_json, pinned_state_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![
                new_id, target, row.1, parent, row.3, row.4, row.5, row.6, row.7, row.8, row.9, row.10, row.11,
                row.12, row.13
            ],
        )?;
        // The copy keeps the content by itself, also when the first session goes.
        tx.execute(
            "INSERT INTO blob_refs (sha256, owner_kind, owner_id)
             SELECT DISTINCT sha256, 'fork', ?2 FROM blob_refs
             WHERE owner_id = ?1 AND owner_kind IN ('snapshot', 'fork')",
            params![row.0, new_id],
        )?;
        mapping.insert(row.0.clone(), new_id);
    }
    Ok(())
}

fn find(
    connection: &rusqlite::Connection,
    session_id: &str,
    turn_index: i64,
) -> Result<Option<String>> {
    Ok(connection
        .query_row(
            "SELECT snapshot_id FROM session_turn_snapshots WHERE session_id = ?1 AND turn_index = ?2",
            params![session_id, turn_index],
            |row| row.get(0),
        )
        .optional()?)
}

/// True when a stored snapshot has the same content as a request. The tokenizer, the project and the git fields are
/// not part of the record that `get` returns, so they are read here.
fn same_content(
    connection: &rusqlite::Connection,
    request: &NewSnapshot,
    stored: &SnapshotRecord,
) -> Result<bool> {
    let beside: (String, Option<String>, Option<String>, Option<String>) = connection.query_row(
        "SELECT tokenizer_profile_id, project_id, git_branch, git_head_sha
         FROM session_turn_snapshots WHERE snapshot_id = ?1",
        [&stored.snapshot_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )?;
    Ok(request.tokenizer_profile_id == beside.0
        && request.project_id == beside.1
        && request.git_branch == beside.2
        && request.git_head_sha == beside.3
        && request.model_id == stored.model_id
        && request.parent_snapshot_id == stored.parent_snapshot_id
        && request.context_budget == stored.context_budget
        && request.messages_manifest == stored.messages_manifest
        && request.hooks_executed == stored.hooks_executed
        && request.compaction_diff == stored.compaction_diff
        && request.pinned_state == stored.pinned_state)
}

fn load(connection: &rusqlite::Connection, id: &str) -> Result<SnapshotRecord> {
    let row = connection.query_row(
        "SELECT snapshot_id, session_id, turn_index, parent_snapshot_id, model_id, context_budget_json,
                messages_manifest_json, hooks_executed_json, compaction_diff_json, pinned_state_json
         FROM session_turn_snapshots WHERE snapshot_id = ?1",
        [id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, Option<String>>(8)?,
                row.get::<_, String>(9)?,
            ))
        },
    )?;
    Ok(SnapshotRecord {
        snapshot_id: row.0,
        session_id: row.1,
        turn_index: row.2,
        parent_snapshot_id: row.3,
        model_id: row.4,
        context_budget: parse_stored(&row.5)?,
        messages_manifest: parse_stored(&row.6)?,
        hooks_executed: parse_stored(&row.7)?,
        compaction_diff: row.8.as_deref().map(parse_stored).transpose()?,
        pinned_state: parse_stored(&row.9)?,
    })
}
