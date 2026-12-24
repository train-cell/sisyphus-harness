//! The message that an event names (decision 0002, "What a worker writes"). Its content, its entry in the session and the
//! event are kept in one transaction, so the record never has one without the others.

use super::RunRecord;
use crate::blobs;
use crate::entries::{self, NewEntry};
use crate::entry_tree;
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::migrate::sha256_hex;
use crate::outbox;
use rusqlite::Transaction;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

/// What a worker keeps together with an event. The caller has written the files of both texts before.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EventMessage {
    /// The project that both texts belong to.
    pub project_id: String,
    /// The exact message. The event gets its handle as `message`.
    pub content: Option<String>,
    /// The entry of the session of the run. The event gets its ID as `entry_id`.
    pub entry: Option<RunEntry>,
    /// The waiting message (`outbox`) that this one is. It is delivered with the event, or it goes on waiting.
    pub delivers: Option<String>,
}

/// An entry of the session to which the run belongs. The run names the session, never the request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunEntry {
    /// The entry it follows.
    pub parent_entry_id: Option<String>,
    /// The turn.
    pub turn_index: i64,
    /// A `SessionRole`.
    pub role: String,
    /// The text for people and for the search.
    pub body: String,
}

impl EventMessage {
    /// The texts whose files the caller writes before the transaction.
    #[must_use]
    pub fn texts(&self) -> Vec<&[u8]> {
        let body = self.entry.as_ref().map(|entry| entry.body.as_bytes());
        let content = self.content.as_deref().map(str::as_bytes);
        content.into_iter().chain(body).collect()
    }

    /// Refuses a payload that already has a member which this message gives it.
    pub(super) fn check(&self, payload: &Value) -> Result<()> {
        let given = [
            ("message", self.content.is_some()),
            ("entry_id", self.entry.is_some()),
            ("delivers", self.delivers.is_some()),
        ];
        for (member, writes) in given {
            if writes && payload.get(member).is_some() {
                return Err(LedgerError::ContractRule {
                    path: format!("/payload/{member}"),
                    message: "the kernel writes this member for the message of the event".into(),
                });
            }
        }
        Ok(())
    }
}

/// The names of what was kept.
#[derive(Debug, Default)]
pub(super) struct Kept {
    pub message: Option<String>,
    pub entry_id: Option<String>,
}

/// Keeps the rows of a message and names them in the payload of its event. The caller holds the transaction and has
/// checked the lease.
pub(super) fn keep_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    run: &RunRecord,
    message: &EventMessage,
    payload: &mut Map<String, Value>,
) -> Result<Kept> {
    let mut kept = Kept::default();
    if let Some(outbox_id) = &message.delivers {
        outbox::deliver_in(ledger, tx, outbox_id, &run.session_id)?;
        payload.insert("delivers".into(), json!(outbox_id));
    }
    if let Some(content) = &message.content {
        let handle = format!(
            "evidence://{}",
            keep_text(ledger, tx, &message.project_id, content)?
        );
        // A list, because a longer message is kept in several pieces.
        payload.insert("message".into(), json!([handle]));
        kept.message = Some(handle);
    }
    if let Some(entry) = &message.entry {
        keep_text(ledger, tx, &message.project_id, &entry.body)?;
        let written = entries::append_in(
            ledger,
            tx,
            &NewEntry {
                entry_id: None,
                session_id: run.session_id.clone(),
                parent_entry_id: entry.parent_entry_id.clone(),
                turn_index: entry.turn_index,
                role: entry.role.clone(),
                body: entry.body.clone(),
                project_id: Some(message.project_id.clone()),
            },
        )?;
        entry_tree::wrote_in(tx, &written.entry_id, &run.run_id, payload.get("message"))?;
        payload.insert("entry_id".into(), json!(written.entry_id));
        kept.entry_id = Some(written.entry_id);
    }
    Ok(kept)
}

fn keep_text(ledger: &Ledger, tx: &Transaction<'_>, project: &str, text: &str) -> Result<String> {
    let sha256 = sha256_hex(text);
    let bytes = i64::try_from(text.len())
        .map_err(|_| LedgerError::Internal("a text has no such size".into()))?;
    blobs::put_in(ledger, tx, &sha256, project, bytes, "session")?;
    Ok(sha256)
}
