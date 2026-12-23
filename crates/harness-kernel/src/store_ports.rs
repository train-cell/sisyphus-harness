//! The store's two ports over the ledger (decision 0002, "Blobs and projects"; plan Appendix A).
//!
//! * `LedgerBlobIndex`: the blob rows, the rights of projects and the references live in the ledger, so a
//!   reference and the row that names it commit in one transaction where the ledger allows it.
//! * `LedgerJournal`: the promotion journal is the ledger's journal. The store names a journal row with its own
//!   ID; the ledger names it with its own. The store's ID is kept for this process, and a row found after a
//!   restart is known by the ledger's ID, which is the one the store then uses.
//!
//! Two limits are open, and both are written to the report: the ledger has no way to find a blob by its digest
//! alone (`get_blob` answers "absent" for an existing blob, so the store never reclaims), and the journal cannot
//! be prepared under a given ID.

use harness_ledger::clock::utc_text;
use harness_ledger::journal::{self, JournalRow, JournalState};
use harness_ledger::{Ledger, LedgerError, blobs};
use harness_protocol::contracts_generated::artifact_generated::{
    BlobRef, PromotionJournal, PromotionState,
};
use harness_store::error::{ErrorCode, StoreError};
use harness_store::ports::{BlobIndex, BlobRow, Journal, RetentionClass};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// A ledger error as a store error. Only "not found" keeps its meaning; the rest is internal, with no detail.
fn from_ledger(error: LedgerError) -> StoreError {
    match error.code() {
        "ERR_NOT_FOUND" => StoreError::new(ErrorCode::NotFound, "not found"),
        "ERR_LOCKED" => StoreError::new(ErrorCode::Locked, "the store is locked"),
        _ => StoreError::new(ErrorCode::Internal, "the ledger could not do this"),
    }
}

/// The blob index of the store, over the ledger.
pub struct LedgerBlobIndex {
    ledger: Arc<Ledger>,
    known: Mutex<HashMap<String, BlobRow>>,
}

impl LedgerBlobIndex {
    pub fn new(ledger: Arc<Ledger>) -> Self {
        Self {
            ledger,
            known: Mutex::new(HashMap::new()),
        }
    }
}

impl LedgerBlobIndex {
    /// The row of a blob this start stored. A blob from an earlier start is not known here: the ledger cannot
    /// find a blob by digest alone yet (`blobs::find` is requested), so the call is refused, not guessed.
    fn known_row(&self, sha256: &str) -> Result<BlobRow, StoreError> {
        let known = self.known.lock().map_err(|_| poisoned())?;
        known.get(sha256).cloned().ok_or_else(|| {
            StoreError::new(
                ErrorCode::Internal,
                "the blob was stored before this start, and the ledger cannot find a blob by digest yet",
            )
        })
    }
}

fn poisoned() -> StoreError {
    StoreError::new(
        ErrorCode::Internal,
        "the blob index was left by a failed call",
    )
}

impl BlobIndex for LedgerBlobIndex {
    fn insert_blob(&self, row: &BlobRow) -> Result<(), StoreError> {
        let bytes = i64::try_from(row.bytes)
            .map_err(|_| StoreError::new(ErrorCode::BlobTooLarge, "the blob is too large"))?;
        blobs::put(
            &self.ledger,
            &row.sha256,
            &row.project_id,
            bytes,
            row.retention.as_str(),
        )
        .map_err(from_ledger)?;
        let mut known = self.known.lock().map_err(|_| poisoned())?;
        known.insert(row.sha256.clone(), row.clone());
        Ok(())
    }

    /// The blobs this process stored. A blob stored before a restart reads as absent until the ledger can find
    /// a blob by digest alone (requested: `blobs::find`). The store then treats the content as new, which keeps
    /// the file it has, and the ledger's `put` names it again. The kernel never reclaims, so no file is
    /// removed on this answer.
    fn get_blob(&self, sha256: &str) -> Result<Option<BlobRow>, StoreError> {
        let known = self.known.lock().map_err(|_| poisoned())?;
        Ok(known.get(sha256).cloned())
    }

    fn grant_access(&self, sha256: &str, project: &str, _at: i64) -> Result<(), StoreError> {
        let row = self.known_row(sha256)?;
        if row.project_id == project {
            return Ok(());
        }
        // The granting project is the one that stored the blob in this start, so it has access to grant from.
        blobs::grant_access(&self.ledger, sha256, &row.project_id, project).map_err(from_ledger)
    }

    fn has_access(&self, sha256: &str, project: &str) -> Result<bool, StoreError> {
        blobs::has_access(&self.ledger, sha256, project).map_err(from_ledger)
    }

    fn raise_retention(&self, sha256: &str, retention: RetentionClass) -> Result<(), StoreError> {
        let row = self.known_row(sha256)?;
        if retention <= row.retention {
            return Ok(());
        }
        // The ledger's put keeps the longer class of an existing row, and it renews the storing project's access.
        let bytes = i64::try_from(row.bytes)
            .map_err(|_| StoreError::new(ErrorCode::BlobTooLarge, "the blob is too large"))?;
        blobs::put(
            &self.ledger,
            sha256,
            &row.project_id,
            bytes,
            retention.as_str(),
        )
        .map_err(from_ledger)?;
        let mut known = self.known.lock().map_err(|_| poisoned())?;
        if let Some(stored) = known.get_mut(sha256) {
            stored.retention = retention;
        }
        Ok(())
    }

    fn add_reference(&self, sha256: &str, reference: &BlobRef) -> Result<(), StoreError> {
        let (kind, id) = reference_parts(reference)?;
        blobs::add_ref(&self.ledger, sha256, &kind, &id).map_err(from_ledger)
    }

    fn drop_reference(&self, sha256: &str, reference: &BlobRef) -> Result<(), StoreError> {
        let (kind, id) = reference_parts(reference)?;
        blobs::remove_ref(&self.ledger, sha256, &kind, &id)
            .map(|_| ())
            .map_err(from_ledger)
    }

    fn take_unreferenced(&self, cutoff: i64) -> Result<Vec<String>, StoreError> {
        let text = utc_text(cutoff.saturating_mul(1000));
        blobs::reclaim(&self.ledger, &text).map_err(from_ledger)
    }
}

/// The kind and the ID of a reference, as the ledger stores them.
fn reference_parts(reference: &BlobRef) -> Result<(String, String), StoreError> {
    let kind = serde_json::to_value(reference.owner_kind)
        .ok()
        .and_then(|value| value.as_str().map(str::to_owned))
        .ok_or_else(|| StoreError::new(ErrorCode::InvalidInput, "the reference has no kind"))?;
    Ok((kind, reference.owner_id.0.clone()))
}

/// The promotion journal of the store, over the ledger's journal.
pub struct LedgerJournal {
    ledger: Arc<Ledger>,
    /// The ledger's ID of each row that this process prepared, by the store's ID.
    known: Mutex<HashMap<String, String>>,
}

impl LedgerJournal {
    pub fn new(ledger: Arc<Ledger>) -> Self {
        Self {
            ledger,
            known: Mutex::new(HashMap::new()),
        }
    }

    fn ledger_id(&self, journal_id: &str) -> String {
        self.known
            .lock()
            .ok()
            .and_then(|known| known.get(journal_id).cloned())
            .unwrap_or_else(|| journal_id.to_owned())
    }
}

impl Journal for LedgerJournal {
    fn prepare(&self, row: &PromotionJournal) -> Result<(), StoreError> {
        let made = journal::prepare(
            &self.ledger,
            &row.artifact_id.0,
            row.candidate_id.as_ref().map(|id| id.0.as_str()),
            row.old_sha256.as_ref().map(|digest| digest.0.as_str()),
            &row.new_sha256.0,
        )
        .map_err(from_ledger)?;
        if let Ok(mut known) = self.known.lock() {
            known.insert(row.journal_id.0.clone(), made.journal_id);
        }
        Ok(())
    }

    fn move_to(&self, journal_id: &str, to: PromotionState, _at: &str) -> Result<(), StoreError> {
        let ledger_id = self.ledger_id(journal_id);
        journal::move_to(&self.ledger, &ledger_id, to_journal_state(to))
            .map(|_| ())
            .map_err(from_ledger)
    }

    fn list_open(&self) -> Result<Vec<PromotionJournal>, StoreError> {
        let rows = journal::open_rows(&self.ledger).map_err(from_ledger)?;
        rows.into_iter().map(from_row).collect()
    }
}

fn to_journal_state(state: PromotionState) -> JournalState {
    match state {
        PromotionState::Prepared => JournalState::Prepared,
        PromotionState::Switched => JournalState::Switched,
        PromotionState::Finalized => JournalState::Finalized,
        PromotionState::Reverted => JournalState::Reverted,
        PromotionState::NeedsReview => JournalState::NeedsReview,
    }
}

/// A ledger row as the store's journal row. The ledger does not give the time of the last change of a row, so
/// `updated_at` is the time of this listing.
fn from_row(row: JournalRow) -> Result<PromotionJournal, StoreError> {
    let state = match row.state {
        JournalState::Prepared => PromotionState::Prepared,
        JournalState::Switched => PromotionState::Switched,
        JournalState::Finalized => PromotionState::Finalized,
        JournalState::Reverted => PromotionState::Reverted,
        JournalState::NeedsReview => PromotionState::NeedsReview,
    };
    let now = utc_text(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| i64::try_from(elapsed.as_millis()).unwrap_or(0)),
    );
    serde_json::from_value(serde_json::json!({
        "journal_id": row.journal_id,
        "artifact_id": row.artifact_id,
        "candidate_id": row.candidate_id,
        "old_sha256": row.old_sha256,
        "new_sha256": row.new_sha256,
        "state": state,
        "updated_at": now,
    }))
    .map_err(|_| {
        StoreError::new(
            ErrorCode::Internal,
            "a journal row does not have the store's shape",
        )
    })
}
