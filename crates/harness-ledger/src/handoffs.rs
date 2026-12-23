//! Compaction handoffs: exactly one per session and compaction epoch (plan Appendix A "Idempotent Compaction
//! Handoffs"). A repeat with the same content returns the stored one; other content for that epoch conflicts.

use crate::blobs;
use crate::codec::{canonical, digest, parse_stored, to_json};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::Transaction;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The handoff to write. Its content is compared as a whole on a repeat.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewHandoff {
    /// The project.
    pub project_id: String,
    /// The repository root.
    pub repo_root: String,
    /// The git branch.
    pub git_branch: Option<String>,
    /// The session.
    pub session_id: String,
    /// The compaction epoch. One handoff per epoch.
    pub compaction_epoch: i64,
    /// The contract that was active, if any.
    pub active_contract: Option<Value>,
    /// The open acceptance checks, if any.
    pub open_acs: Option<Value>,
    /// The pinned state.
    pub pinned_state: Value,
    /// The summary, in Markdown.
    pub summary_md: String,
}

/// The stored handoff.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HandoffRecord {
    /// The handoff.
    pub handoff_id: String,
    /// The content, as it was written.
    pub content: NewHandoff,
    /// When it was written.
    pub created_at: String,
}

/// Writes the handoff of an epoch. Returns the record and whether it was a repeat.
pub fn write(ledger: &Ledger, input: &NewHandoff) -> Result<(HandoffRecord, bool)> {
    ledger.write(|tx| write_in(ledger, tx, input))
}

pub fn write_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    input: &NewHandoff,
) -> Result<(HandoffRecord, bool)> {
    let now = ledger.now();
    let id = ledger.new_id("handoff");
    let existing: Option<String> = tx
        .query_row(
            "SELECT handoff_id FROM compaction_handoffs WHERE session_id = ?1 AND compaction_epoch = ?2",
            params![input.session_id, input.compaction_epoch],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(found) = existing {
        let stored = load(tx, &found)?;
        return if digest(&to_json(&stored.content)?) == digest(&to_json(input)?) {
            Ok((stored, true))
        } else {
            Err(LedgerError::CommandConflict)
        };
    }
    tx.execute(
        "INSERT INTO compaction_handoffs (handoff_id, project_id, repo_root, git_branch, session_id, compaction_epoch,
             active_contract_json, open_acs_json, pinned_state_json, summary_md, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            id,
            input.project_id,
            input.repo_root,
            input.git_branch,
            input.session_id,
            input.compaction_epoch,
            input.active_contract.as_ref().map(canonical),
            input.open_acs.as_ref().map(canonical),
            canonical(&input.pinned_state),
            input.summary_md,
            now
        ],
    )?;
    let named = [&input.active_contract, &input.open_acs]
        .into_iter()
        .flatten()
        .chain([&input.pinned_state]);
    blobs::refer_in(tx, "snapshot", &id, named)?;
    blobs::refer(tx, "snapshot", &id, [input.summary_md.as_str()])?;
    Ok((load(tx, &id)?, false))
}

/// The handoff of one epoch, if written.
pub fn get(
    ledger: &Ledger,
    session_id: &str,
    compaction_epoch: i64,
) -> Result<Option<HandoffRecord>> {
    ledger.read(|connection| {
        let id: Option<String> = connection
            .query_row(
                "SELECT handoff_id FROM compaction_handoffs WHERE session_id = ?1 AND compaction_epoch = ?2",
                params![session_id, compaction_epoch],
                |row| row.get(0),
            )
            .optional()?;
        id.map(|found| load(connection, &found)).transpose()
    })
}

/// The newest handoff of a session.
pub fn latest(ledger: &Ledger, session_id: &str) -> Result<Option<HandoffRecord>> {
    ledger.read(|connection| {
        let id: Option<String> = connection
            .query_row(
                "SELECT handoff_id FROM compaction_handoffs WHERE session_id = ?1
                 ORDER BY compaction_epoch DESC LIMIT 1",
                [session_id],
                |row| row.get(0),
            )
            .optional()?;
        id.map(|found| load(connection, &found)).transpose()
    })
}

fn load(connection: &rusqlite::Connection, id: &str) -> Result<HandoffRecord> {
    let row = connection.query_row(
        "SELECT handoff_id, project_id, repo_root, git_branch, session_id, compaction_epoch, active_contract_json,
                open_acs_json, pinned_state_json, summary_md, created_at
         FROM compaction_handoffs WHERE handoff_id = ?1",
        [id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, String>(10)?,
            ))
        },
    )?;
    Ok(HandoffRecord {
        handoff_id: row.0,
        content: NewHandoff {
            project_id: row.1,
            repo_root: row.2,
            git_branch: row.3,
            session_id: row.4,
            compaction_epoch: row.5,
            active_contract: row.6.as_deref().map(parse_stored).transpose()?,
            open_acs: row.7.as_deref().map(parse_stored).transpose()?,
            pinned_state: parse_stored(&row.8)?,
            summary_md: row.9,
        },
        created_at: row.10,
    })
}
