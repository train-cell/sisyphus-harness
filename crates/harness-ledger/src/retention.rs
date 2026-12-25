//! Retention: the pass that prunes what the plan says expires. Completed stream frames older than 7 days lose
//! their text; the rows stay, so the run sequence has no gap. Blobs are not pruned here: the kernel starts their
//! cleanup through the store, which asks the ledger for the unreferenced ones (`blobs::reclaim`) while it holds
//! its own lock.
//!
//! Span detail: spans older than 30 days move to the daily totals of `otel_span_days` (decision D12, not the
//! `telemetry_events` roll-up that Appendix A names: no event kind fits and its rows need a session). The move is
//! `spans::roll_up`, run by the same pass.

use crate::clock::utc_before;
use crate::error::Result;
use crate::ledger::{Ledger, Space};
use crate::spans::{self, RollUpReport};
use rusqlite::{Connection, Transaction};
use serde::{Deserialize, Serialize};

/// Seconds a completed stream frame keeps its text: 7 days.
pub const FRAME_SECONDS: i64 = 7 * 24 * 60 * 60;

/// Seconds a command keeps its answer: 30 days, longer than any client repeats (decision 0002, "Repeats").
pub const COMMAND_SECONDS: i64 = 30 * 24 * 60 * 60;

/// Seconds a message of the outbox stays after it was delivered or given up: 30 days, as long as the command that sent it. So long the same
/// message is known when it comes again.
pub const MESSAGE_SECONDS: i64 = COMMAND_SECONDS;

/// What one pass did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PruneReport {
    /// Frames whose text was removed.
    pub frames_pruned: usize,
    /// The span detail moved to the daily totals in the same pass.
    pub spans: RollUpReport,
}

/// Runs one retention pass over the stream frames.
pub fn prune_expired(ledger: &Ledger) -> Result<PruneReport> {
    ledger.write_with(Space::Reserve, |tx| prune_expired_in(ledger, tx))
}

/// The change of `prune_expired`: the frames and the span roll-up, in one transaction that the caller holds.
pub fn prune_expired_in(ledger: &Ledger, tx: &Transaction<'_>) -> Result<PruneReport> {
    let before = utc_before(ledger.now_ms(), FRAME_SECONDS);
    let frames_pruned = crate::stream::prune_frames_in(tx, &before)?;
    let spans = spans::roll_up_in(ledger, tx, spans::DETAIL_SECONDS)?;
    Ok(PruneReport {
        frames_pruned,
        spans,
    })
}

/// Removes the command rows that are done or reviewed and older than their retention. Intents are never pruned: a
/// start decides them first. Returns how many rows went.
pub fn prune_commands(ledger: &Ledger) -> Result<usize> {
    let before = utc_before(ledger.now_ms(), COMMAND_SECONDS);
    // A read first: a cleanup with nothing due writes nothing, so a start that has no old command commits no transaction.
    let due: i64 = ledger.read(|connection| {
        Ok(connection.query_row(
            "SELECT count(*) FROM commands WHERE status IN ('done', 'review') AND created_utc < ?1",
            [&before],
            |row| row.get(0),
        )?)
    })?;
    if due == 0 {
        return Ok(0);
    }
    ledger.write_with(Space::Reserve, |tx| {
        Ok(tx.execute(
            "DELETE FROM commands WHERE status IN ('done', 'review') AND created_utc < ?1",
            [before],
        )?)
    })
}

/// Removes the uses of flags that no figure of the last 30 days reads any more. Returns how many rows went.
pub fn prune_uses(ledger: &Ledger) -> Result<usize> {
    let now_ms = ledger.now_ms();
    // A read first, as for the commands.
    if !ledger.read(|connection| crate::used::has_old_days(connection, now_ms))? {
        return Ok(0);
    }
    ledger.write_with(Space::Reserve, |tx| crate::used::forget_in(tx, now_ms))
}

/// Removes the messages of the outbox that were delivered or given up longer ago than their retention, with the content that only they held.
/// The time of such a message is the moment when it was done, not when it was written: one can wait for weeks before that. One that waits, or
/// of which nobody knows what became of it, stays however old it is. Returns how many went.
pub fn prune_outbox(ledger: &Ledger) -> Result<usize> {
    const DONE: &str = "status IN ('acked', 'dead_letter') AND next_retry_utc < ?1";
    let before = utc_before(ledger.now_ms(), MESSAGE_SECONDS);
    let ids = |connection: &Connection| -> Result<Vec<String>> {
        let mut done = connection.prepare(&format!(
            "SELECT outbox_id FROM durable_outbox WHERE {DONE}"
        ))?;
        let rows = done.query_map([&before], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    };
    // A read first, as for the commands.
    if ledger.read(ids)?.is_empty() {
        return Ok(0);
    }
    ledger.write_with(Space::Reserve, |tx| {
        for id in ids(tx)? {
            crate::blobs::forget(tx, "evidence", &id)?;
        }
        let sql = format!("DELETE FROM durable_outbox WHERE {DONE}");
        Ok(tx.execute(&sql, [&before])?)
    })
}
