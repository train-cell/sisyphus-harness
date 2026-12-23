//! Idempotent commands (decision 0002, "Commands are idempotent").
//!
//! The key of a command is the principal, the run and the command ID. It stores the SHA-256 of the
//! canonical request. The same key with the same request returns the stored receipt. The same key with
//! other content gives `ERR_COMMAND_CONFLICT`.

use crate::codec::{from_stored, parse_stored};
use crate::error::{LedgerError, Result};
use rusqlite::{OptionalExtension, Transaction, params};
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

/// The canonical digest of a request, which the key stores.
pub(crate) fn request_digest(request: &serde_json::Value) -> String {
    crate::codec::digest(request)
}

/// The stored receipt of this key, when the key was used before with the same request. A key used with
/// other content is a conflict.
pub(crate) fn lookup<T: DeserializeOwned>(
    connection: &rusqlite::Connection,
    key: &CommandKey,
    run_id: &str,
    digest: &str,
) -> Result<Option<Answer<T>>> {
    let stored: Option<(String, Option<String>)> = connection
        .query_row(
            "SELECT request_sha256, receipt_json FROM run_commands
             WHERE principal = ?1 AND run_id = ?2 AND command_id = ?3",
            params![key.principal, run_id, key.command_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((stored_digest, receipt)) = stored else {
        return Ok(None);
    };
    if stored_digest != digest {
        return Err(LedgerError::CommandConflict);
    }
    let text = receipt.ok_or_else(|| {
        LedgerError::Internal("a stored command has no receipt".into())
    })?;
    // The stored receipt is JSON that this build wrote. Anything else is damage.
    parse_stored(&text)?;
    Ok(Some(Answer {
        value: from_stored(&text)?,
        replayed: true,
    }))
}

/// Stores the key and its receipt, in the same transaction as the change that it answers.
pub(crate) fn store<T: Serialize>(
    transaction: &Transaction<'_>,
    key: &CommandKey,
    run_id: &str,
    digest: &str,
    receipt: &T,
    now: &str,
) -> Result<()> {
    let text = crate::codec::canonical(&crate::codec::to_json(receipt)?);
    transaction.execute(
        "INSERT INTO run_commands (principal, command_id, run_id, request_sha256, receipt_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![key.principal, key.command_id, run_id, digest, text, now],
    )?;
    Ok(())
}

/// A new answer that this call made.
pub(crate) const fn fresh<T>(value: T) -> Answer<T> {
    Answer {
        value,
        replayed: false,
    }
}
