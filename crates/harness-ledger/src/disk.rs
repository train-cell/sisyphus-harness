//! Free space on the disk that holds a folder (decision 0002, "Low disk").

use crate::error::{LedgerError, Result};
use std::path::Path;

/// Bytes that unprivileged users may still write on the file system of `folder`.
pub fn available_bytes(folder: &Path) -> Result<u64> {
    let stats = nix::sys::statvfs::statvfs(folder).map_err(|error| {
        LedgerError::Internal(format!("cannot read the free space: {error}"))
    })?;
    let blocks = u64::from(stats.blocks_available());
    Ok(blocks.saturating_mul(stats.fragment_size()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_that_exists_reports_some_space() {
        let folder = tempfile::tempdir().unwrap();
        assert!(available_bytes(folder.path()).unwrap() > 0);
    }

    #[test]
    fn a_missing_folder_is_an_internal_error_not_zero() {
        let error = available_bytes(Path::new("/definitely/not/here/ledger")).unwrap_err();
        assert_eq!(error.code(), "ERR_INTERNAL");
    }
}
