//! Puts the new bytes in the place of the old ones in one step. A reader sees the old file or the new one, and never half of it.

use crate::error::{Code, EditError, Result};
use crate::text::digest;
use std::fs::{self, File, OpenOptions};
use std::io::Write as _;
use std::path::Path;

/// Writes `bytes` to a file that has the version `base` now. Its rights and its other marks stay. The caller has asked before whether
/// this path may be written, and it is no link.
pub fn write(path: &Path, base: &str, bytes: &[u8]) -> Result<()> {
    let failed = |error: std::io::Error| {
        EditError::new(Code::Io, format!("the file was not written: {error}"))
    };
    let folder = path
        .parent()
        .filter(|folder| !folder.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    if !fs::symlink_metadata(path).map_err(failed)?.is_file() {
        return Err(EditError::new(Code::Io, "this is no ordinary file"));
    }
    let beside = tempfile::Builder::new()
        .prefix(".harness-edit-")
        .tempfile_in(folder)
        .map_err(failed)?
        .into_temp_path();
    // A copy takes the rights, the owner's marks and the extended attributes along. The content is replaced after that.
    fs::copy(path, &beside).map_err(failed)?;
    let mut file = OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(&beside)
        .map_err(failed)?;
    file.write_all(bytes).map_err(failed)?;
    file.sync_all().map_err(failed)?;
    // The last look, right before the one step that changes something.
    if digest(&fs::read(path).map_err(failed)?) != base {
        return Err(EditError::new(
            Code::StaleBase,
            "the file was changed since it was read, so nothing was written. Read it again",
        ));
    }
    beside.persist(path).map_err(|error| failed(error.error))?;
    File::open(folder)
        .and_then(|folder| folder.sync_all())
        .map_err(failed)
}
