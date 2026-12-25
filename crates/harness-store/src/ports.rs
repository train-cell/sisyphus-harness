//! The two ports of the store: its journal and its blob rows. The kernel connects them to the ledger.
//!
//! The traits are small on purpose. Implementations enforce the transitions of [`transition`], so
//! every journal, in memory or in SQLite, follows the same rules.

use harness_protocol::contracts_generated::artifact_generated::{
    BlobRef, PromotionJournal, PromotionState,
};

use crate::error::{ErrorCode, StoreError};

/// The promotion journal: one row for every pointer switch, from prepared to finalized or reverted.
pub trait Journal: Send + Sync {
    /// Stores a new row. The row must be in state `prepared`, before anything on disk changes.
    fn prepare(&self, row: &PromotionJournal) -> Result<(), StoreError>;

    /// Moves a row to `to` if the transition is allowed, and stamps it with `at` (UTC text).
    fn move_to(&self, journal_id: &str, to: PromotionState, at: &str) -> Result<(), StoreError>;

    /// Rows that are not yet finalized or reverted, including rows that need a person.
    fn list_open(&self) -> Result<Vec<PromotionJournal>, StoreError>;

    /// The switch of this row, which began with `prepare`, is no longer under way in this process. A row that is still open then was cut off.
    fn let_go(&self, journal_id: &str);

    fn mark_switched(&self, journal_id: &str, at: &str) -> Result<(), StoreError> {
        self.move_to(journal_id, PromotionState::Switched, at)
    }

    fn finalize(&self, journal_id: &str, at: &str) -> Result<(), StoreError> {
        self.move_to(journal_id, PromotionState::Finalized, at)
    }

    fn revert(&self, journal_id: &str, at: &str) -> Result<(), StoreError> {
        self.move_to(journal_id, PromotionState::Reverted, at)
    }

    fn needs_review(&self, journal_id: &str, at: &str) -> Result<(), StoreError> {
        self.move_to(journal_id, PromotionState::NeedsReview, at)
    }
}

/// Allowed moves of a promotion row. Finalized and reverted rows never change again.
pub fn transition(from: PromotionState, to: PromotionState) -> Result<(), StoreError> {
    use PromotionState::{Finalized, NeedsReview, Prepared, Reverted, Switched};
    let allowed = match from {
        Prepared => matches!(to, Switched | Finalized | Reverted | NeedsReview),
        Switched => matches!(to, Finalized | Reverted | NeedsReview),
        NeedsReview => matches!(to, Finalized | Reverted | NeedsReview),
        Finalized | Reverted => false,
    };
    if allowed {
        Ok(())
    } else {
        Err(StoreError::new(
            ErrorCode::InvalidTransition,
            format!("a promotion row cannot move from {from:?} to {to:?}"),
        ))
    }
}

/// How long a blob is kept, from the shortest to the longest. The ledger uses the same four words.
/// A blob keeps the longest class that any project gave it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum RetentionClass {
    /// Diagnostics: the first to go on low disk.
    Temporary,
    /// Kept for one session.
    Session,
    /// Evidence: kept until a person removes it. No cleanup takes it.
    Evidence,
    /// Versions of artifacts: never taken by a cleanup.
    Permanent,
}

impl RetentionClass {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Temporary => "temporary",
            Self::Session => "session",
            Self::Evidence => "evidence",
            Self::Permanent => "permanent",
        }
    }

    /// The longer of two classes. A blob stored by several projects keeps the longer one.
    #[must_use]
    pub fn longer(self, other: Self) -> Self {
        self.max(other)
    }
}

/// One blob as the index knows it: its digest, its project, its size and its retention class.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlobRow {
    pub sha256: String,
    pub project_id: String,
    pub bytes: u64,
    pub retention: RetentionClass,
    pub created_at: i64,
}

/// The blob rows, the rights of projects to read them, and their references (plan Appendix A:
/// `blobs`, `blob_access` and `blob_refs`).
pub trait BlobIndex: Send + Sync {
    /// Stores a new row. The row's project gets the right to read it, with the row's creation time as
    /// its last store, in the same step. Fails when the digest already has a row.
    fn insert_blob(&self, row: &BlobRow) -> Result<(), StoreError>;

    /// The row of a digest, whatever its project. Callers that serve the bytes check
    /// [`has_access`](Self::has_access) first.
    fn get_blob(&self, sha256: &str) -> Result<Option<BlobRow>, StoreError>;

    /// Records that a project stored the blob at `at` (Unix seconds). A project that had no right to
    /// read the blob gets one. A project that stored it before has its last store time moved to `at`,
    /// which starts a new grace period.
    fn grant_access(&self, sha256: &str, project: &str, at: i64) -> Result<(), StoreError>;

    /// True when the project may read the blob.
    fn has_access(&self, sha256: &str, project: &str) -> Result<bool, StoreError>;

    /// Raises the retention class of a row to `retention` when that class is longer. Never shortens.
    fn raise_retention(&self, sha256: &str, retention: RetentionClass) -> Result<(), StoreError>;

    /// Adds a reference. Adding the same reference twice changes nothing.
    fn add_reference(&self, sha256: &str, reference: &BlobRef) -> Result<(), StoreError>;

    /// Removes a reference. Removing a missing reference changes nothing.
    fn drop_reference(&self, sha256: &str, reference: &BlobRef) -> Result<(), StoreError>;

    /// In one atomic step: finds the rows that have no reference, that are neither `evidence` nor `permanent`, and that
    /// no project has stored at or after `cutoff` (Unix seconds). Deletes those rows and their rights
    /// to read, and returns their digests. The files are the store's job, and come after this call.
    fn take_unreferenced(&self, cutoff: i64) -> Result<Vec<String>, StoreError>;
}
