//! Stable refusal codes of the store (plan H1, Appendix B) and the error that carries them.

use std::io;
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Every refusal the store gives. `as_str` is the code the kernel sends as `data.code`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ErrorCode {
    BlobCorrupt,
    BlobTooLarge,
    RingTooLow,
    HumanDriftDetected,
    LowDisk,
    Locked,
    NotFound,
    ArtifactPath,
    ArtifactCorrupt,
    ManifestMismatch,
    ReconcileRequired,
    InvalidTransition,
    InvalidInput,
    Internal,
}

impl ErrorCode {
    /// The code as it appears on the wire and in the decision record.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::BlobCorrupt => "ERR_BLOB_CORRUPT",
            Self::BlobTooLarge => "ERR_BLOB_TOO_LARGE",
            Self::RingTooLow => "ERR_RING_TOO_LOW",
            Self::HumanDriftDetected => "ERR_HUMAN_DRIFT_DETECTED",
            Self::LowDisk => "ERR_LOW_DISK",
            Self::Locked => "ERR_LOCKED",
            Self::NotFound => "ERR_NOT_FOUND",
            Self::ArtifactPath => "ERR_ARTIFACT_PATH",
            Self::ArtifactCorrupt => "ERR_ARTIFACT_CORRUPT",
            Self::ManifestMismatch => "ERR_MANIFEST_MISMATCH",
            Self::ReconcileRequired => "ERR_RECONCILE_REQUIRED",
            Self::InvalidTransition => "ERR_INVALID_TRANSITION",
            Self::InvalidInput => "ERR_INVALID_INPUT",
            Self::Internal => "ERR_INTERNAL",
        }
    }
}

/// A refusal with its stable code and a short message. Messages never carry secrets or home paths.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{}: {message}", code.as_str())]
pub struct StoreError {
    code: ErrorCode,
    message: String,
}

impl StoreError {
    #[must_use]
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    #[must_use]
    pub const fn code(&self) -> ErrorCode {
        self.code
    }

    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

/// A full disk is `ERR_LOW_DISK` (plan Appendix A, storage limits), and a name that the disk cannot hold is
/// `ERR_ARTIFACT_PATH`. Other failures are internal.
impl From<io::Error> for StoreError {
    fn from(error: io::Error) -> Self {
        // 28 is ENOSPC on every Unix; 69 (macOS) and 122 (Linux) are EDQUOT.
        let full = matches!(error.raw_os_error(), Some(28 | 69 | 122))
            || error.kind() == io::ErrorKind::StorageFull;
        if full {
            Self::new(ErrorCode::LowDisk, "the disk is full or over its quota")
        } else if error.kind() == io::ErrorKind::InvalidFilename {
            Self::new(ErrorCode::ArtifactPath, "a name is too long for this disk")
        } else {
            Self::new(
                ErrorCode::Internal,
                format!("file operation failed: {:?}", error.kind()),
            )
        }
    }
}

/// Takes a lock. The locks of the store only order the work: the state is on the disk, where recovery decides it. So a
/// panic in an earlier call does not take the store from everybody else.
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
