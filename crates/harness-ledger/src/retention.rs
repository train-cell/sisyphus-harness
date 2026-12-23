//! Retention: one pass that prunes what the plan says expires. Completed stream frames older than 7 days
//! lose their text (the rows stay, so the run sequence has no gaps). Unreferenced blobs past the grace period
//! are reclaimed. Span pruning is not here: it needs a roll-up into telemetry, and no telemetry kind fits yet.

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
    /// Digests of blob rows removed. The store deletes their files.
    pub blobs_reclaimed: Vec<String>,
}

/// Runs one retention pass.
pub fn prune_expired(ledger: &Ledger) -> Result<PruneReport> {
    let before = utc_before(ledger.now_ms(), FRAME_SECONDS);
    let frames_pruned = crate::stream::prune_frames(ledger, &before)?;
    let blobs_reclaimed = crate::blobs::reclaim(ledger, crate::blobs::GRACE_SECONDS)?;
    Ok(PruneReport {
        frames_pruned,
        blobs_reclaimed,
    })
}
