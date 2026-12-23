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

/// What a retention class means for the blob. The kernel decides how long each class is kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RetentionClass {
    /// Diagnostics: shed first on low disk.
    Diagnostic,
    /// Evidence: kept until the user removes it.
    Evidence,
    /// Versions of artifacts and their inputs.
    Artifact,
}

impl RetentionClass {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Diagnostic => "diagnostic",
            Self::Evidence => "evidence",
            Self::Artifact => "artifact",
        }
    }

    /// How long a class keeps its blob, as a rank: diagnostics first, then artifact versions, then
    /// evidence, which is kept until a person removes it.
    const fn rank(self) -> u8 {
        match self {
            Self::Diagnostic => 0,
            Self::Artifact => 1,
            Self::Evidence => 2,
        }
    }

    /// The longer of two classes. A blob stored twice by several projects keeps the longer one.
    #[must_use]
    pub const fn longer(self, other: Self) -> Self {
        if other.rank() > self.rank() {
            other
        } else {
            self
        }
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
    /// Stores a new row and gives the row's project the right to read it, in one step. Fails when the
    /// digest already has a row.
    fn insert_blob(&self, row: &BlobRow) -> Result<(), StoreError>;

    /// The row of a digest, whatever its project. Callers that serve the bytes check
    /// [`has_access`](Self::has_access) first.
    fn get_blob(&self, sha256: &str) -> Result<Option<BlobRow>, StoreError>;

    /// Gives a project the right to read a blob. Granting it again keeps the first time.
    fn grant_access(&self, sha256: &str, project: &str, at: i64) -> Result<(), StoreError>;

    /// True when the project may read the blob.
    fn has_access(&self, sha256: &str, project: &str) -> Result<bool, StoreError>;

    /// Raises the retention class of a row to `retention` when that class is longer. Never shortens.
    fn raise_retention(&self, sha256: &str, retention: RetentionClass) -> Result<(), StoreError>;

    /// Adds a reference. Adding the same reference twice changes nothing.
    fn add_reference(&self, sha256: &str, reference: &BlobRef) -> Result<(), StoreError>;

    /// Removes a reference. Removing a missing reference changes nothing.
    fn drop_reference(&self, sha256: &str, reference: &BlobRef) -> Result<(), StoreError>;

    /// Rows with no reference at all that were created before `cutoff` (Unix seconds).
    fn list_unreferenced_older_than(&self, cutoff: i64) -> Result<Vec<BlobRow>, StoreError>;

    /// Removes a row and every right to read it. Removing a missing row changes nothing.
    fn delete_blob(&self, sha256: &str) -> Result<(), StoreError>;
}
