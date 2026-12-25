//! In-memory journal and blob index for tests and for callers that keep no state across runs.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;

use harness_protocol::contracts_generated::artifact_generated::{
    BlobRef, PromotionJournal, PromotionState,
};

use crate::error::{ErrorCode, StoreError, lock};
use crate::ports::{BlobIndex, BlobRow, Journal, RetentionClass, transition};

/// A journal that keeps its rows in memory. A new instance starts empty.
#[derive(Debug, Default)]
pub struct MemoryJournal {
    rows: Mutex<BTreeMap<String, PromotionJournal>>,
    under_way: Mutex<BTreeSet<String>>,
}

impl MemoryJournal {
    /// Whether somebody works on the switch of this row now.
    #[must_use]
    pub fn is_under_way(&self, journal_id: &str) -> bool {
        lock(&self.under_way).contains(journal_id)
    }
}

impl Journal for MemoryJournal {
    fn prepare(&self, row: &PromotionJournal) -> Result<(), StoreError> {
        let mut rows = lock(&self.rows);
        if row.state != PromotionState::Prepared {
            return Err(StoreError::new(
                ErrorCode::InvalidTransition,
                "a new row must be prepared",
            ));
        }
        if rows.contains_key(&row.journal_id.0) {
            return Err(StoreError::new(
                ErrorCode::InvalidTransition,
                "the journal row exists",
            ));
        }
        rows.insert(row.journal_id.0.clone(), row.clone());
        lock(&self.under_way).insert(row.journal_id.0.clone());
        Ok(())
    }

    fn let_go(&self, journal_id: &str) {
        lock(&self.under_way).remove(journal_id);
    }

    fn move_to(&self, journal_id: &str, to: PromotionState, at: &str) -> Result<(), StoreError> {
        let mut rows = lock(&self.rows);
        let row = rows
            .get_mut(journal_id)
            .ok_or_else(|| StoreError::new(ErrorCode::NotFound, "no such journal row"))?;
        transition(row.state, to)?;
        row.state = to;
        row.updated_at =
            harness_protocol::contracts_generated::rpc_generated::UtcTime(at.to_string());
        Ok(())
    }

    fn list_open(&self) -> Result<Vec<PromotionJournal>, StoreError> {
        let rows = lock(&self.rows);
        Ok(rows
            .values()
            .filter(|row| {
                !matches!(
                    row.state,
                    PromotionState::Finalized | PromotionState::Reverted
                )
            })
            .cloned()
            .collect())
    }
}

#[derive(Debug, Default)]
struct IndexState {
    rows: BTreeMap<String, BlobRow>,
    /// (digest, project) → the time the project was given the right to read the blob.
    access: BTreeMap<(String, String), i64>,
    references: BTreeSet<(String, String, String)>,
}

fn access_key(sha256: &str, project: &str) -> (String, String) {
    (sha256.to_string(), project.to_string())
}

fn no_row() -> StoreError {
    StoreError::new(ErrorCode::NotFound, "no blob row for this digest")
}

/// A blob index that keeps its rows in memory.
#[derive(Debug, Default)]
pub struct MemoryBlobIndex {
    state: Mutex<IndexState>,
}

impl BlobIndex for MemoryBlobIndex {
    fn insert_blob(&self, row: &BlobRow) -> Result<(), StoreError> {
        let mut state = lock(&self.state);
        if state.rows.contains_key(&row.sha256) {
            return Err(StoreError::new(
                ErrorCode::InvalidTransition,
                "the blob row exists",
            ));
        }
        state
            .access
            .insert(access_key(&row.sha256, &row.project_id), row.created_at);
        state.rows.insert(row.sha256.clone(), row.clone());
        Ok(())
    }

    fn get_blob(&self, sha256: &str) -> Result<Option<BlobRow>, StoreError> {
        Ok(lock(&self.state).rows.get(sha256).cloned())
    }

    fn grant_access(&self, sha256: &str, project: &str, at: i64) -> Result<(), StoreError> {
        let mut state = lock(&self.state);
        if !state.rows.contains_key(sha256) {
            return Err(no_row());
        }
        state.access.insert(access_key(sha256, project), at);
        Ok(())
    }

    fn has_access(&self, sha256: &str, project: &str) -> Result<bool, StoreError> {
        Ok(lock(&self.state)
            .access
            .contains_key(&access_key(sha256, project)))
    }

    fn raise_retention(&self, sha256: &str, retention: RetentionClass) -> Result<(), StoreError> {
        let mut state = lock(&self.state);
        let row = state.rows.get_mut(sha256).ok_or_else(no_row)?;
        row.retention = row.retention.longer(retention);
        Ok(())
    }

    fn add_reference(&self, sha256: &str, reference: &BlobRef) -> Result<(), StoreError> {
        let mut state = lock(&self.state);
        if !state.rows.contains_key(sha256) {
            return Err(no_row());
        }
        state.references.insert((
            sha256.to_string(),
            format!("{:?}", reference.owner_kind),
            reference.owner_id.0.clone(),
        ));
        Ok(())
    }

    fn drop_reference(&self, sha256: &str, reference: &BlobRef) -> Result<(), StoreError> {
        let mut state = lock(&self.state);
        state.references.remove(&(
            sha256.to_string(),
            format!("{:?}", reference.owner_kind),
            reference.owner_id.0.clone(),
        ));
        Ok(())
    }

    fn take_unreferenced(&self, cutoff: i64) -> Result<Vec<String>, StoreError> {
        let mut state = lock(&self.state);
        let taken: Vec<String> = state
            .rows
            .values()
            .filter(|row| row.retention < RetentionClass::Evidence)
            .filter(|row| {
                !state
                    .references
                    .iter()
                    .any(|(sha, _, _)| sha == &row.sha256)
            })
            .filter(|row| {
                state
                    .access
                    .iter()
                    .filter(|((digest, _), _)| digest == &row.sha256)
                    .all(|(_, stored_at)| *stored_at < cutoff)
            })
            .map(|row| row.sha256.clone())
            .collect();
        for digest in &taken {
            state.rows.remove(digest);
            state.access.retain(|(sha, _), _| sha != digest);
        }
        Ok(taken)
    }
}
