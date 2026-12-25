//! The command log (decision 0002, "Repeats").
//!
//! A write with a command ID runs in one transaction together with its command row, so the change and its
//! answer are kept together or not at all. A repeat with the same principal, project, command ID, method and
//! canonical request returns the stored answer and changes nothing. The same key with another method or other
//! content is `ERR_COMMAND_CONFLICT`. Rows are pruned after 30 days (`retention::prune_commands`).

use crate::codec::{canonical, digest, from_stored, parse_stored, to_json};
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

/// Who sent a write, the project it names, the ID the sender chose, and the method it calls.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandKey {
    /// The principal that sent the command, as the kernel names it.
    pub principal: String,
    /// The project the request names, or empty when it names none.
    pub project_id: String,
    /// The ID that the sender chose. A repeated command uses the same ID.
    pub command_id: String,
    /// The method. The same ID with another method is a conflict.
    pub method: String,
}

/// An answer, and whether it came from the stored answer of an earlier identical command.
#[derive(Debug, Clone, PartialEq)]
pub struct Answer<T> {
    /// What the first call answered.
    pub value: T,
    /// True when no change was made, because the same command had been applied before.
    pub replayed: bool,
}

impl Ledger {
    /// Runs `change` and records its command in the same transaction. `change` returns the answer, which is
    /// stored as it was given. A repeat returns the stored answer and does not run `change`.
    pub fn command<T, F>(&self, key: &CommandKey, request: &Value, change: F) -> Result<Answer<T>>
    where
        T: Serialize + DeserializeOwned,
        F: FnOnce(&Transaction<'_>) -> Result<T>,
    {
        self.command_with(Space::Normal, key, request, change)
    }

    /// `command`, with the space that it may use.
    pub fn command_with<T, F>(
        &self,
        space: Space,
        key: &CommandKey,
        request: &Value,
        change: F,
    ) -> Result<Answer<T>>
    where
        T: Serialize + DeserializeOwned,
        F: FnOnce(&Transaction<'_>) -> Result<T>,
    {
        let request_sha256 = digest(request);
        // A repeat only reads its stored answer, so it works on low disk too. The write below looks again, because
        // the same command may have come in between.
        if let Some(text) = self.read(|connection| lookup(connection, key, &request_sha256))? {
            return Ok(Answer {
                value: from_stored(&text)?,
                replayed: true,
            });
        }
        self.write_with(space, |tx| {
            if let Some(text) = lookup(tx, key, &request_sha256)? {
                return Ok(Answer {
                    value: from_stored(&text)?,
                    replayed: true,
                });
            }
            let value = change(tx)?;
            let text = canonical(&to_json(&value)?);
            insert(tx, key, &request_sha256, Some(&text), None, &self.now())?;
            Ok(Answer {
                value,
                replayed: false,
            })
        })
    }
}

/// An intent that a crash left open, with the decision that its act recorded before it ran (decision 0002,
/// "Store intents and start recovery").
#[derive(Debug, Clone, PartialEq)]
pub struct OpenIntent {
    pub key: CommandKey,
    /// What the start needs to finish or revert the act. `None` for an intent that recorded none: nothing can
    /// then be decided, so the start reviews it.
    pub decision: Option<Value>,
}

/// What `command_begin` found: the first answer of a command that was applied before, or a recorded intent that
/// the caller now acts on (decision 0002, "Store intents").
#[derive(Debug, Clone, PartialEq)]
pub enum Begun {
    /// The command was applied before; its first answer is replayed and nothing is changed.
    Replayed(Value),
    /// The intent is recorded. The act follows, then `command_finish`, or `command_abort` when the act failed.
    Intent,
}

impl Ledger {
    /// Records the intent of a command before its act, in a transaction of its own. A repeat of a command that is
    /// done returns its first answer. The same key with other content is `ERR_COMMAND_CONFLICT`. `space` is the reserve for an act that only
    /// goes back.
    pub fn command_begin(
        &self,
        space: Space,
        key: &CommandKey,
        request: &Value,
        decision: &Value,
    ) -> Result<Begun> {
        let request_sha256 = digest(request);
        let decision_text = canonical(decision);
        self.write_with(space, |tx| {
            if let Some(text) = lookup(tx, key, &request_sha256)? {
                return Ok(Begun::Replayed(from_stored(&text)?));
            }
            insert(
                tx,
                key,
                &request_sha256,
                None,
                Some(&decision_text),
                &self.now(),
            )?;
            Ok(Begun::Intent)
        })
    }

    /// Stores the answer of an intent, so that it is done. Fails when no intent of this key is open.
    pub fn command_finish(&self, key: &CommandKey, answer: &Value) -> Result<()> {
        let text = canonical(answer);
        self.write_with(Space::Reserve, |tx| {
            let changed = tx.execute(
                "UPDATE commands SET status = 'done', answer_json = ?5
                 WHERE principal = ?1 AND project_id = ?2 AND command_id = ?3 AND method = ?4 AND status = 'intent'",
                params![key.principal, key.project_id, key.command_id, key.method, text],
            )?;
            if changed != 1 {
                return Err(LedgerError::Internal("no open intent of this command".into()));
            }
            Ok(())
        })
    }

    /// Removes an open intent: its act failed, or a restart reverts it. Its command is then not kept, and a retry
    /// with the same ID runs the act again.
    pub fn command_abort(&self, key: &CommandKey) -> Result<()> {
        self.write_with(Space::Reserve, |tx| {
            tx.execute(
                "DELETE FROM commands
                 WHERE principal = ?1 AND project_id = ?2 AND command_id = ?3 AND method = ?4 AND status = 'intent'",
                params![key.principal, key.project_id, key.command_id, key.method],
            )?;
            Ok(())
        })
    }

    /// The first answer of a command that is done, when the same command was applied before. `None` when it was not,
    /// and a reviewed or conflicting command is an error, as it is for `command_begin`.
    pub fn command_replay(&self, key: &CommandKey, request: &Value) -> Result<Option<Value>> {
        let request_sha256 = digest(request);
        self.read(
            |connection| match lookup(connection, key, &request_sha256)? {
                Some(text) => Ok(Some(from_stored(&text)?)),
                None => Ok(None),
            },
        )
    }

    /// The intents that are still open, with their decisions. A kernel that starts finishes, reverts or reviews each
    /// of them before it serves (`command_finish`, `command_abort`, `command_review`). A decision that does not read
    /// counts as none, so the others get theirs.
    pub fn open_intents(&self) -> Result<Vec<OpenIntent>> {
        self.read(|connection| {
            let mut statement = connection.prepare(
                "SELECT principal, project_id, command_id, method, decision_json FROM commands WHERE status = 'intent'
                 ORDER BY created_utc, command_id",
            )?;
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        CommandKey {
                            principal: row.get(0)?,
                            project_id: row.get(1)?,
                            command_id: row.get(2)?,
                            method: row.get(3)?,
                        },
                        row.get::<_, Option<String>>(4)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let intents = rows.into_iter().map(|(key, decision)| OpenIntent {
                key,
                decision: decision.and_then(|text| parse_stored(&text).ok()),
            });
            Ok(intents.collect())
        })
    }

    /// Marks an open intent for a person's review, because no known state explains it: it is neither finished nor
    /// reverted. Every repeat of its command then answers `ERR_NEEDS_REVIEW`.
    pub fn command_review(&self, key: &CommandKey) -> Result<()> {
        self.write_with(Space::Reserve, |tx| {
            let changed = tx.execute(
                "UPDATE commands SET status = 'review'
                 WHERE principal = ?1 AND project_id = ?2 AND command_id = ?3 AND method = ?4 AND status = 'intent'",
                params![key.principal, key.project_id, key.command_id, key.method],
            )?;
            if changed != 1 {
                return Err(LedgerError::Internal("no open intent of this command".into()));
            }
            Ok(())
        })
    }
}

/// The stored answer of this key, when it was used before with the same method and request. The same key with
/// another method or other content is a conflict.
pub(crate) fn lookup(
    connection: &Connection,
    key: &CommandKey,
    request_sha256: &str,
) -> Result<Option<String>> {
    let stored: Option<(String, String, String, Option<String>)> = connection
        .query_row(
            "SELECT method, request_sha256, status, answer_json FROM commands
             WHERE principal = ?1 AND project_id = ?2 AND command_id = ?3",
            params![key.principal, key.project_id, key.command_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    let Some((method, stored_sha256, status, answer)) = stored else {
        return Ok(None);
    };
    if method != key.method || stored_sha256 != request_sha256 {
        return Err(LedgerError::CommandConflict);
    }
    let text = match (status.as_str(), answer) {
        ("done", Some(text)) => text,
        // A reviewed intent answers every repeat with the same typed error until a person has decided.
        ("review", _) => return Err(LedgerError::NeedsReview),
        // An intent is finished or reverted by the start's recovery before the kernel serves; it is never a replay.
        _ => {
            return Err(LedgerError::Internal(
                "a command is still in progress".into(),
            ));
        }
    };
    // The stored answer is JSON that this build wrote. Anything else is damage.
    parse_stored(&text)?;
    Ok(Some(text))
}

/// Stores a command: its answer when it is done, or the decision of an intent that is finished later.
pub(crate) fn insert(
    transaction: &Transaction<'_>,
    key: &CommandKey,
    request_sha256: &str,
    answer: Option<&str>,
    decision: Option<&str>,
    now: &str,
) -> Result<()> {
    transaction.execute(
        "INSERT INTO commands (principal, project_id, command_id, method, request_sha256, status, answer_json, decision_json, created_utc)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            key.principal,
            key.project_id,
            key.command_id,
            key.method,
            request_sha256,
            if answer.is_some() { "done" } else { "intent" },
            answer,
            decision,
            now
        ],
    )?;
    Ok(())
}
