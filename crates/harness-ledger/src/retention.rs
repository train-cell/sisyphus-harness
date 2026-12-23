//! Retention: the pass that prunes what the plan says expires. Completed stream frames older than 7 days lose
//! their text; the rows stay, so the run sequence has no gap. Blobs are not pruned here: the kernel starts their
//! cleanup through the store, which asks the ledger for the unreferenced ones (`blobs::reclaim`) while it holds
//! its own lock.
//!
//! Span detail is not pruned yet. The plan asks for 30 days of raw `otel_spans` with a daily roll-up into
//! `telemetry_events` first. That roll-up does not fit the contract: `telemetry_events.event_kind` is a CHECK
//! over nine values that have no span roll-up, and `telemetry_events.session_hash` is NOT NULL, while a daily
//! roll-up has no session. The gap is open until one of those is decided.

use crate::clock::utc_before;
use crate::error::Result;
use crate::ledger::Ledger;
use serde::{Deserialize, Serialize};

/// Seconds a completed stream frame keeps its text: 7 days.
pub const FRAME_SECONDS: i64 = 7 * 24 * 60 * 60;

/// What one pass did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PruneReport {
    /// Frames whose text was removed.
    pub frames_pruned: usize,
}

/// Runs one retention pass over the stream frames.
pub fn prune_expired(ledger: &Ledger) -> Result<PruneReport> {
    let before = utc_before(ledger.now_ms(), FRAME_SECONDS);
    let frames_pruned = crate::stream::prune_frames(ledger, &before)?;
    Ok(PruneReport { frames_pruned })
}
