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
    FileClosed,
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
            Self::FileClosed => "ERR_FILE_CLOSED",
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
/// `ERR_ARTIFACT_PATH`. What the system does not let this program read or write is `ERR_FILE_CLOSED`: a person opens it. Other failures are internal.
impl From<io::Error> for StoreError {
    fn from(error: io::Error) -> Self {
        // 28 is ENOSPC on every Unix; 69 (macOS) and 122 (Linux) are EDQUOT.
        let full = matches!(error.raw_os_error(), Some(28 | 69 | 122))
            || error.kind() == io::ErrorKind::StorageFull;
        if full {
            Self::new(ErrorCode::LowDisk, "the disk is full or over its quota")
        } else if error.kind() == io::ErrorKind::InvalidFilename {
            Self::new(ErrorCode::ArtifactPath, "a name is too long for this disk")
        } else if error.kind() == io::ErrorKind::PermissionDenied {
            Self::new(
                ErrorCode::FileClosed,
                "a file or a folder is closed for this program",
            )
        } else if error.kind() == io::ErrorKind::ReadOnlyFilesystem {
            Self::new(ErrorCode::FileClosed, "the disk is open for reading only")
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

#[cfg(test)]
mod tests {
    use super::*;

    /// These words reach a person, so they say what to look at. The name of the kind alone says it only to a programmer.
    #[test]
    fn a_file_that_is_closed_and_a_disk_that_only_reads_have_words_and_a_code() {
        for (kind, words) in [
            (
                io::ErrorKind::PermissionDenied,
                "a file or a folder is closed for this program",
            ),
            (
                io::ErrorKind::ReadOnlyFilesystem,
                "the disk is open for reading only",
            ),
        ] {
            let error = StoreError::from(io::Error::from(kind));
            assert_eq!(
                (error.code().as_str(), error.message()),
                ("ERR_FILE_CLOSED", words)
            );
        }
        let other = StoreError::from(io::Error::from(io::ErrorKind::IsADirectory));
        assert_eq!(other.code(), ErrorCode::Internal);
    }
}
