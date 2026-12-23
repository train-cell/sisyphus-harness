//! Idempotent run commands (decision 0002, "Repeats"). The key of a run command is the principal and the command ID,
//! and the method, in the command log of the ledger (`crate::commands`). The same key with the same request returns
//! the stored receipt. The same key with another method or other content gives `ERR_COMMAND_CONFLICT`.

use crate::codec::{canonical, from_stored, to_json};
use crate::commands::{self, CommandKey as LogKey};
use crate::error::Result;
use rusqlite::{Connection, Transaction};
use serde::Serialize;
use serde::de::DeserializeOwned;

/// Who sent a command and the ID that the sender chose for it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct CommandKey {
    /// The principal that sent the command, as the kernel names it.
    pub principal: String,
    /// The ID that the sender chose. A repeated command uses the same ID.
    pub command_id: String,
}

/// The answer of a command, and whether it came from the stored receipt of an earlier identical call.
#[derive(Debug, Clone, PartialEq)]
pub struct Answer<T> {
    /// The receipt: what the first call answered.
    pub value: T,
    /// True when no change was made, because the same command had been applied before.
    pub replayed: bool,
}

fn log_key(key: &CommandKey, method: &str) -> LogKey {
    LogKey {
        principal: key.principal.clone(),
        project_id: String::new(),
        command_id: key.command_id.clone(),
        method: method.to_owned(),
    }
}

/// The canonical digest of a request, which the key stores.
pub(crate) fn request_digest(request: &serde_json::Value) -> String {
    crate::codec::digest(request)
}

/// The stored receipt of this key, when the key was used before with the same request. The same key with
/// other content, or with another method, is a conflict.
pub(crate) fn lookup<T: DeserializeOwned>(
    connection: &Connection,
    key: &CommandKey,
    method: &str,
    digest: &str,
) -> Result<Option<Answer<T>>> {
    match commands::lookup(connection, &log_key(key, method), digest)? {
        None => Ok(None),
        Some(text) => Ok(Some(Answer {
            value: from_stored(&text)?,
            replayed: true,
        })),
    }
}

/// Stores the key and its receipt, in the same transaction as the change that it answers.
pub(crate) fn store<T: Serialize>(
    transaction: &Transaction<'_>,
    key: &CommandKey,
    method: &str,
    digest: &str,
    receipt: &T,
    now: &str,
) -> Result<()> {
    let text = canonical(&to_json(receipt)?);
    commands::insert(
        transaction,
        &log_key(key, method),
        digest,
        Some(&text),
        None,
        now,
    )
}

/// A new answer that this call made.
pub(crate) const fn fresh<T>(value: T) -> Answer<T> {
    Answer {
        value,
        replayed: false,
    }
}
