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
use rusqlite::Transaction;
use serde::{Deserialize, Serialize};

/// Seconds a completed stream frame keeps its text: 7 days.
pub const FRAME_SECONDS: i64 = 7 * 24 * 60 * 60;

/// Seconds a command keeps its answer: 30 days, longer than any client repeats (decision 0002, "Repeats").
pub const COMMAND_SECONDS: i64 = 30 * 24 * 60 * 60;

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
