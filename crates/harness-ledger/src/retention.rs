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
use crate::ledger::Ledger;
use crate::spans::{self, RollUpReport};
use serde::{Deserialize, Serialize};

/// Seconds a completed stream frame keeps its text: 7 days.
pub const FRAME_SECONDS: i64 = 7 * 24 * 60 * 60;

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
    let before = utc_before(ledger.now_ms(), FRAME_SECONDS);
    let frames_pruned = crate::stream::prune_frames(ledger, &before)?;
    let spans = spans::roll_up(ledger, spans::DETAIL_SECONDS)?;
    Ok(PruneReport {
        frames_pruned,
        spans,
    })
}
