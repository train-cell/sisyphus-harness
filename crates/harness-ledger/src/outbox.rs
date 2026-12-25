//! The durable outbox: memory writes, delivery and webhooks that must happen exactly once from the user's
//! point of view. A timeout is not a failure: an unknown delivery is held until it is reconciled (plan
//! Appendix A "Durable Outbox", and the recovery protocol in Appendix A "Durable rules").

use crate::blobs;
use crate::clock::utc_input;
use crate::codec::{canonical, digest, enum_of, parse_stored, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use rusqlite::Transaction;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The states of an outbox row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutboxState {
    /// Waiting to be sent.
    Pending,
    /// Delivered and acknowledged.
    Acked,
    /// The outcome is not known. Held until reconciled.
    Unknown,
    /// Gave up after the limit of attempts.
    DeadLetter,
}

/// One outbox message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OutboxRecord {
    /// The row.
    pub outbox_id: String,
    /// Where it goes.
    pub target: String,
    /// The idempotency key that makes a repeat harmless.
    pub idempotency_key: String,
    /// The payload.
    pub payload: Value,
    /// Attempts so far.
    pub attempts: i64,
    /// When it may be tried again. Of a message that is done, since when it is: from then on its retention counts.
    pub next_retry_utc: String,
    /// The last error, if any.
    pub last_error: Option<String>,
    /// Its state.
    pub state: OutboxState,
}

/// Adds a message. The same key with the same target and payload returns the existing row; a different
/// payload under the same key is a conflict.
pub fn enqueue(
    ledger: &Ledger,
    target: &str,
    key: &str,
    payload: &Value,
    next_retry_utc: &str,
) -> Result<(OutboxRecord, bool)> {
    ledger.write(|tx| enqueue_in(ledger, tx, target, key, payload, next_retry_utc))
}

pub fn enqueue_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    target: &str,
    key: &str,
    payload: &Value,
    next_retry_utc: &str,
) -> Result<(OutboxRecord, bool)> {
    let next_retry_utc = utc_input("/next_retry_utc", next_retry_utc)?;
    let payload_digest = digest(payload);
    let id = ledger.new_id("outbox");
    let existing: Option<(String, String, String)> = tx
        .query_row(
            "SELECT outbox_id, target, payload_json FROM durable_outbox WHERE idempotency_key = ?1",
            [key],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    if let Some((found, found_target, found_payload)) = existing {
        let same =
            found_target == target && digest(&parse_stored(&found_payload)?) == payload_digest;
        return if same {
            Ok((load(tx, &found)?, true))
        } else {
            Err(LedgerError::CommandConflict)
        };
    }
    tx.execute(
        "INSERT INTO durable_outbox (outbox_id, target, idempotency_key, payload_json, attempts, next_retry_utc, status)
         VALUES (?1, ?2, ?3, ?4, 0, ?5, 'pending')",
        params![id, target, key, canonical(payload), next_retry_utc],
    )?;
    blobs::refer_in(tx, "evidence", &id, [payload])?;
    Ok((load(tx, &id)?, false))
}

/// The message under a key.
pub fn under_key(ledger: &Ledger, key: &str) -> Result<OutboxRecord> {
    ledger.read(|connection| {
        let id: Option<String> = connection
            .query_row(
                "SELECT outbox_id FROM durable_outbox WHERE idempotency_key = ?1",
                [key],
                |row| row.get(0),
            )
            .optional()?;
        let missing = || LedgerError::NotFound("outbox message under this key".into());
        load_on(connection, &id.ok_or_else(missing)?)
    })
}

/// Pending messages that are due at a UTC time, oldest first.
pub fn due(ledger: &Ledger, now_utc: &str, limit: u32) -> Result<Vec<OutboxRecord>> {
    let now_utc = utc_input("/now_utc", now_utc)?;
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT outbox_id FROM durable_outbox WHERE status = 'pending' AND next_retry_utc <= ?1
             ORDER BY next_retry_utc, outbox_id LIMIT ?2",
        )?;
        let ids: Vec<String> = statement
            .query_map(rusqlite::params![now_utc, i64::from(limit)], |row| {
                row.get(0)
            })?
            .collect::<rusqlite::Result<_>>()?;
        ids.iter().map(|id| load_on(connection, id)).collect()
    })
}

/// Where a message goes that a session itself waits for: words of the person while the agent works, or the end of a job. The
/// worker of a run of this session takes it (`EventMessage::delivers`), and nothing outside ever does.
#[must_use]
pub fn session_target(session_id: &str) -> String {
    format!("session/{session_id}")
}

/// What waits for one target, in the order in which it came. The time of the next attempt does not count here.
pub fn pending(ledger: &Ledger, target: &str, limit: u32) -> Result<Vec<OutboxRecord>> {
    pending_after(ledger, target, None, limit)
}

/// The same from the row on that came after a given one, so that rows which wait for long do not hide the ones behind them. The given
/// row may be done meanwhile. A row that never was is `NotFound`: with an empty answer the caller would believe that nothing waits.
pub fn pending_after(
    ledger: &Ledger,
    target: &str,
    after: Option<&str>,
    limit: u32,
) -> Result<Vec<OutboxRecord>> {
    ledger.read(|connection| {
        let from: i64 = match after {
            None => 0,
            Some(id) => connection
                .query_row(
                    "SELECT rowid FROM durable_outbox WHERE outbox_id = ?1",
                    [id],
                    |row| row.get(0),
                )
                .optional()?
                .ok_or_else(|| LedgerError::NotFound(format!("outbox message {id}")))?,
        };
        let mut statement = connection.prepare(
            "SELECT outbox_id FROM durable_outbox WHERE status = 'pending' AND target = ?1 AND rowid > ?2
             ORDER BY rowid LIMIT ?3",
        )?;
        let ids: Vec<String> = statement
            .query_map(params![target, from, i64::from(limit)], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        ids.iter().map(|id| load_on(connection, id)).collect()
    })
}

/// A run of the session takes a message that waits for it. Whoever comes second finds nothing, and neither does a run of
/// another session: to both it is as if the message had never been there.
pub(crate) fn deliver_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    outbox_id: &str,
    session_id: &str,
) -> Result<()> {
    let taken = tx.execute(
        "UPDATE durable_outbox SET status = 'acked', next_retry_utc = ?3
         WHERE outbox_id = ?1 AND target = ?2 AND status = 'pending'",
        params![outbox_id, session_target(session_id), ledger.now()],
    )?;
    if taken == 1 {
        return Ok(());
    }
    Err(LedgerError::NotFound(format!(
        "waiting message {outbox_id}"
    )))
}

/// Marks a message delivered. The outcome of a delivery may use the reserve on low disk, as all four outcomes here: one
/// that is lost would be delivered again.
pub fn ack(ledger: &Ledger, outbox_id: &str) -> Result<OutboxRecord> {
    ledger.write_with(Space::Reserve, |tx| ack_in(ledger, tx, outbox_id))
}

/// The change of `ack`, inside a transaction that the caller holds.
pub fn ack_in(ledger: &Ledger, tx: &Transaction<'_>, outbox_id: &str) -> Result<OutboxRecord> {
    transition_in(
        tx,
        outbox_id,
        &[OutboxState::Pending],
        OutboxState::Acked,
        None,
        |tx| set_time(tx, outbox_id, &ledger.now()),
    )
}

fn set_time(tx: &Transaction<'_>, outbox_id: &str, utc: &str) -> Result<()> {
    tx.execute(
        "UPDATE durable_outbox SET next_retry_utc = ?2 WHERE outbox_id = ?1",
        params![outbox_id, utc],
    )?;
    Ok(())
}

/// Records a failed attempt. After `max_attempts` the message goes to the dead letter list. The count and the
/// state change commit together.
pub fn fail(
    ledger: &Ledger,
    outbox_id: &str,
    error: &str,
    next_retry_utc: &str,
    max_attempts: i64,
) -> Result<OutboxRecord> {
    let next_retry_utc = utc_input("/next_retry_utc", next_retry_utc)?;
    ledger.write_with(Space::Reserve, |tx| {
        let current = load(tx, outbox_id)?;
        if current.state != OutboxState::Pending {
            return Err(LedgerError::InvalidTransition {
                from: text_of(&current.state)?,
                to: "pending".into(),
            });
        }
        let (to, next_retry_utc) = if current.attempts + 1 >= max_attempts {
            (OutboxState::DeadLetter, ledger.now())
        } else {
            (OutboxState::Pending, next_retry_utc)
        };
        tx.execute(
            "UPDATE durable_outbox SET attempts = attempts + 1, next_retry_utc = ?2, last_error = ?3, status = ?4
             WHERE outbox_id = ?1",
            params![outbox_id, next_retry_utc, error, text_of(&to)?],
        )?;
        load(tx, outbox_id)
    })
}

/// Holds a message whose outcome is not known, for example after a timeout.
pub fn mark_unknown(ledger: &Ledger, outbox_id: &str, error: &str) -> Result<OutboxRecord> {
    transition(
        ledger,
        outbox_id,
        &[OutboxState::Pending],
        OutboxState::Unknown,
        Some(error),
        |_| Ok(()),
    )
}

/// Settles an unknown message after the outside was checked: delivered becomes acked, not delivered goes
/// back to pending for a retry.
pub fn resolve_unknown(
    ledger: &Ledger,
    outbox_id: &str,
    delivered: bool,
    next_retry_utc: &str,
) -> Result<OutboxRecord> {
    let next_retry_utc = utc_input("/next_retry_utc", next_retry_utc)?;
    let (to, utc) = if delivered {
        (OutboxState::Acked, ledger.now())
    } else {
        (OutboxState::Pending, next_retry_utc)
    };
    transition(ledger, outbox_id, &[OutboxState::Unknown], to, None, |tx| {
        set_time(tx, outbox_id, &utc)
    })
}

/// Reads one message.
pub fn get(ledger: &Ledger, outbox_id: &str) -> Result<OutboxRecord> {
    ledger.read(|connection| load_on(connection, outbox_id))
}

fn transition(
    ledger: &Ledger,
    outbox_id: &str,
    from: &[OutboxState],
    to: OutboxState,
    error: Option<&str>,
    extra: impl FnOnce(&rusqlite::Transaction<'_>) -> Result<()>,
) -> Result<OutboxRecord> {
    ledger.write_with(Space::Reserve, |tx| {
        transition_in(tx, outbox_id, from, to, error, extra)
    })
}

pub fn transition_in(
    tx: &Transaction<'_>,
    outbox_id: &str,
    from: &[OutboxState],
    to: OutboxState,
    error: Option<&str>,
    extra: impl FnOnce(&rusqlite::Transaction<'_>) -> Result<()>,
) -> Result<OutboxRecord> {
    let current = load(tx, outbox_id)?;
    if !from.contains(&current.state) {
        return Err(LedgerError::InvalidTransition {
            from: text_of(&current.state)?,
            to: text_of(&to)?,
        });
    }
    extra(tx)?;
    tx.execute(
        "UPDATE durable_outbox SET status = ?2, last_error = COALESCE(?3, last_error) WHERE outbox_id = ?1",
        params![outbox_id, text_of(&to)?, error],
    )?;
    load(tx, outbox_id)
}

fn load(tx: &rusqlite::Transaction<'_>, id: &str) -> Result<OutboxRecord> {
    load_on(tx, id)
}

fn load_on(connection: &rusqlite::Connection, id: &str) -> Result<OutboxRecord> {
    let row = connection
        .query_row(
            "SELECT outbox_id, target, idempotency_key, payload_json, attempts, next_retry_utc, last_error, status
             FROM durable_outbox WHERE outbox_id = ?1",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, String>(7)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("outbox message {id}")))?;
    Ok(OutboxRecord {
        outbox_id: row.0,
        target: row.1,
        idempotency_key: row.2,
        payload: parse_stored(&row.3)?,
        attempts: row.4,
        next_retry_utc: row.5,
        last_error: row.6,
        state: enum_of(&row.7)?,
    })
}
