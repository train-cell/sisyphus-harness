//! The store's two ports over the ledger (decision 0002, "Blobs and projects"; plan Appendix A).
//!
//! * `LedgerBlobIndex`: the blob rows, the rights of projects and the references live in the ledger, so a
//!   reference and the row that names it commit in one transaction where the ledger allows it.
//! * `LedgerJournal`: the promotion journal is the ledger's journal. The store names a journal row with its own
//!   ID; the ledger names it with its own. The store's ID is kept for this process, and a row found after a
//!   restart is known by the ledger's ID, which is the one the store then uses.
//!
//! One limit is open: a journal row cannot be prepared under a given ID, which is why the two IDs are kept.

use crate::gate;
use crate::troubles::{Trouble, Troubles};
use harness_ledger::clock::utc_text;
use harness_ledger::journal::{self, JournalRow, JournalState, Settled};
use harness_ledger::{Ledger, LedgerError, blobs};
use harness_protocol::contracts_generated::artifact_generated::{
    BlobRef, PromotionJournal, PromotionState,
};
use harness_store::error::{ErrorCode, StoreError};
use harness_store::ports::{BlobIndex, BlobRow, Journal, RetentionClass};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// A ledger error as a store error. What a caller can act on keeps its code; the rest is internal, with no detail.
fn from_ledger(error: LedgerError) -> StoreError {
    match error.code() {
        "ERR_NOT_FOUND" => StoreError::new(ErrorCode::NotFound, "not found"),
        "ERR_LOCKED" => StoreError::new(ErrorCode::Locked, "the ledger is locked"),
        "ERR_LOW_DISK" => StoreError::new(ErrorCode::LowDisk, "the free disk space is low"),
        "ERR_FILE_CLOSED" => StoreError::new(ErrorCode::FileClosed, error.to_string()),
        // The store puts a switch back when its change may not come into use any more.
        "ERR_INVALID_TRANSITION" => StoreError::new(
            ErrorCode::InvalidTransition,
            "the ledger does not allow this step any more",
        ),
        _ => StoreError::new(ErrorCode::Internal, "the ledger could not do this"),
    }
}

impl LedgerBlobIndex {
    /// The row of a digest that must exist: the store asks for it only after `get_blob` found it.
    fn found(&self, sha256: &str) -> Result<blobs::FoundBlob, StoreError> {
        blobs::find(&self.ledger, sha256)
            .map_err(from_ledger)?
            .ok_or_else(|| StoreError::new(ErrorCode::NotFound, "no blob with this digest"))
    }
}

/// The store's row of a ledger row. A size the store cannot hold is refused, never cut.
fn blob_row(found: blobs::FoundBlob) -> Result<BlobRow, StoreError> {
    let bytes = u64::try_from(found.bytes)
        .map_err(|_| StoreError::new(ErrorCode::BlobCorrupt, "the ledger holds a negative size"))?;
    Ok(BlobRow {
        retention: retention_of(&found.retention_class)?,
        created_at: unix_of(&found.created_at)?,
        sha256: found.sha256,
        project_id: found.project_id,
        bytes,
    })
}

/// The Unix seconds of a UTC text of the ledger.
fn unix_of(text: &str) -> Result<i64, StoreError> {
    time::OffsetDateTime::parse(text, &time::format_description::well_known::Rfc3339)
        .map(|moment| moment.unix_timestamp())
        .map_err(|_| {
            StoreError::new(
                ErrorCode::BlobCorrupt,
                "the ledger holds a time that is not UTC",
            )
        })
}

fn retention_of(word: &str) -> Result<RetentionClass, StoreError> {
    match word {
        "temporary" => Ok(RetentionClass::Temporary),
        "session" => Ok(RetentionClass::Session),
        "evidence" => Ok(RetentionClass::Evidence),
        "permanent" => Ok(RetentionClass::Permanent),
        _ => Err(StoreError::new(
            ErrorCode::BlobCorrupt,
            "the ledger holds an unknown retention class",
        )),
    }
}

/// The blob index over the ledger's blob rows. It keeps nothing of its own: every answer is the ledger's, so a
/// blob stored by an earlier start is found, read and stored again like any other (decision 0002).
pub struct LedgerBlobIndex {
    ledger: Arc<Ledger>,
}

impl LedgerBlobIndex {
    pub fn new(ledger: Arc<Ledger>) -> Self {
        Self { ledger }
    }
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
        .map(|_| ())
        .map_err(from_ledger)
    }

    fn get_blob(&self, sha256: &str) -> Result<Option<BlobRow>, StoreError> {
        let found = blobs::find(&self.ledger, sha256).map_err(from_ledger)?;
        found.map(blob_row).transpose()
    }

    /// The project stored the content, so the ledger's put is the right change: it gives the project its row and starts
    /// a new grace period. (`blobs::grant_access` gives a right without a store, and extends nothing.) The ledger's
    /// clock names the moment.
    fn grant_access(&self, sha256: &str, project: &str, _at: i64) -> Result<(), StoreError> {
        let row = self.found(sha256)?;
        blobs::put(
            &self.ledger,
            sha256,
            project,
            row.bytes,
            &row.retention_class,
        )
        .map(|_| ())
        .map_err(from_ledger)
    }

    fn has_access(&self, sha256: &str, project: &str) -> Result<bool, StoreError> {
        blobs::has_access(&self.ledger, sha256, project).map_err(from_ledger)
    }

    fn raise_retention(&self, sha256: &str, retention: RetentionClass) -> Result<(), StoreError> {
        let row = self.found(sha256)?;
        let current = retention_of(&row.retention_class)?;
        if retention <= current {
            return Ok(());
        }
        // The ledger's put keeps the longer class of an existing row, and renews the storing project's access.
        blobs::put(
            &self.ledger,
            sha256,
            &row.project_id,
            row.bytes,
            retention.as_str(),
        )
        .map(|_| ())
        .map_err(from_ledger)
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
    troubles: Arc<Troubles>,
}

impl LedgerJournal {
    pub fn new(ledger: Arc<Ledger>, troubles: Arc<Troubles>) -> Self {
        Self {
            ledger,
            known: Mutex::new(HashMap::new()),
            troubles,
        }
    }

    fn ledger_id(&self, journal_id: &str) -> String {
        self.known
            .lock()
            .ok()
            .and_then(|known| known.get(journal_id).cloned())
            .unwrap_or_else(|| journal_id.to_owned())
    }

    /// The other way round: the store looks for a row that it has begun by the ID that it gave.
    fn store_id(&self, ledger_id: &str) -> String {
        let known = self.known.lock().ok();
        let found = known.and_then(|known| {
            let mut pairs = known.iter();
            pairs.find_map(|(store, ledger)| (ledger == ledger_id).then(|| store.clone()))
        });
        found.unwrap_or_else(|| ledger_id.to_owned())
    }
}

impl LedgerJournal {
    /// Three things about a switch have to be told, because nobody who asks for something else would hear of them.
    fn tell(&self, id: &str, to: PromotionState, settled: &harness_ledger::Result<Settled>) {
        let trouble = |code, row: &JournalRow, candidate_id: Option<&String>, detail| Trouble {
            code,
            artifact_id: Some(row.artifact_id.clone()),
            candidate_id: candidate_id.cloned(),
            detail,
        };
        match settled {
            Ok(settled) => {
                for id in &settled.unreadable {
                    let detail = "a part of its record is damaged; the change of versions was made with what still reads";
                    self.troubles.tell(trouble(
                        "ERR_LEDGER_CORRUPT",
                        &settled.row,
                        Some(id),
                        detail,
                    ));
                }
                if to == PromotionState::NeedsReview {
                    let detail = "a switch was cut off, and the files are neither the old version nor the new one";
                    let row = &settled.row;
                    let of = row.candidate_id.as_ref();
                    self.troubles
                        .tell(trouble("ERR_RECONCILE_REQUIRED", row, of, detail));
                }
            }
            Err(error @ LedgerError::InvalidTransition { .. })
                if to == PromotionState::Finalized =>
            {
                // A row that cannot be read now is told by whoever finds it open.
                if let Ok(row) = journal::get(&self.ledger, id) {
                    let detail = "it had ended before its switch did, so the version from before is put back";
                    let of = row.candidate_id.as_ref();
                    self.troubles.tell(trouble(error.code(), &row, of, detail));
                }
            }
            // intentionally ignored: the caller gets this error, and nothing about the switch is settled yet.
            Err(_) => {}
        }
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
        let to_state = to_journal_state(to);
        let settled = journal::settle(&self.ledger, &ledger_id, to_state, gate::watch());
        self.tell(&ledger_id, to, &settled);
        settled.map(drop).map_err(from_ledger)
    }

    fn let_go(&self, journal_id: &str) {
        journal::let_go(&self.ledger, &self.ledger_id(journal_id));
    }

    fn list_open(&self) -> Result<Vec<PromotionJournal>, StoreError> {
        let rows = journal::open_rows(&self.ledger).map_err(from_ledger)?;
        let rows = rows.into_iter().map(|row| {
            let journal_id = self.store_id(&row.journal_id);
            from_row(JournalRow { journal_id, ..row })
        });
        rows.collect()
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

#[cfg(test)]
mod tests {
    use super::*;

    /// The store asks the ledger for each content that it keeps, so this is the way of most writes. A person can open a closed file again.
    #[test]
    fn what_a_person_can_repair_keeps_its_code_and_words_on_the_way_through_the_store() {
        let closed = from_ledger(LedgerError::FileClosed("the ledger cannot be written"));
        assert_eq!(
            (closed.code(), closed.message()),
            (ErrorCode::FileClosed, "the ledger cannot be written")
        );
        let secret = from_ledger(LedgerError::Internal("SELECT one FROM two".into()));
        assert_eq!(
            (secret.code(), secret.message()),
            (ErrorCode::Internal, "the ledger could not do this")
        );
    }
}
