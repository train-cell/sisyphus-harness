//! Durable file operations: private folders, fsync, atomic replace and removal that never follows a link.

use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{ErrorKind, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::Path;

use crate::clock::IdSource;
use crate::clock::RandomIds;
use crate::error::StoreError;

/// Mode of every folder the store creates (plan Appendix B: folders 0700).
pub const PRIVATE_DIR: u32 = 0o700;
/// Mode of every file the store writes by itself, such as blobs and pointers (plan decision 0002).
pub const PRIVATE_FILE: u32 = 0o600;

/// Creates a folder and its parents with mode 0700. An existing folder is left as it is.
pub fn create_private_dir(path: &Path) -> Result<(), StoreError> {
    let mut builder = DirBuilder::new();
    builder.recursive(true).mode(PRIVATE_DIR);
    builder.create(path)?;
    Ok(())
}

/// Flushes a folder entry to disk. A rename or a new file is durable only after this call.
pub fn fsync_dir(path: &Path) -> Result<(), StoreError> {
    File::open(path)?.sync_all()?;
    Ok(())
}

/// Gives the content of a file to the drive without waiting until the drive has written it. A later full flush on the same
/// drive (`File::sync_all`, `fsync_dir`) waits for this content too; until then a loss of power may take it. This is so on macOS;
/// on Linux `fsync` itself waits.
pub fn hand_over(file: &File) -> Result<(), StoreError> {
    loop {
        match nix::unistd::fsync(file) {
            // A signal came in between. `File::sync_all` tries again as well.
            Err(nix::errno::Errno::EINTR) => {}
            other => return other.map_err(|errno| std::io::Error::from(errno).into()),
        }
    }
}

/// A new temporary name inside `dir`. The name starts with `.tmp-`, which recovery sweeps.
#[must_use]
pub fn temp_name(dir: &Path, stem: &str) -> std::path::PathBuf {
    let random = RandomIds.next_id(stem);
    dir.join(format!(".tmp-{random}"))
}

/// Removes the temporary files that a crash left directly inside `folder`, and returns how many there were. Only the
/// owner of the folder calls this, at a moment when nothing is being written there.
pub fn sweep_temps(folder: &Path) -> Result<usize, StoreError> {
    let mut removed = 0;
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with(".tmp-") {
            remove_tree_if_exists(&entry.path())?;
            removed += 1;
        }
    }
    Ok(removed)
}

/// Writes bytes to a new file that is created with `mode`. Refuses to overwrite an existing file.
pub fn write_new_file(path: &Path, bytes: &[u8], mode: u32) -> Result<(), StoreError> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

/// Replaces `target` with `bytes`: a temporary file in the same folder is written, fsynced, renamed
/// over the target, and the folder is fsynced. A crash leaves either the old or the new content.
pub fn atomic_write(target: &Path, bytes: &[u8], mode: u32) -> Result<(), StoreError> {
    let dir = target.parent().ok_or_else(|| {
        StoreError::new(crate::error::ErrorCode::Internal, "a file has no folder")
    })?;
    let temp = temp_name(dir, "replace");
    let written = write_new_file(&temp, bytes, mode);
    if let Err(error) = written {
        remove_file_if_exists(&temp)?;
        return Err(error);
    }
    fs::rename(&temp, target)?;
    fsync_dir(dir)
}

/// Removes a file. A file that is already gone is not an error.
pub fn remove_file_if_exists(path: &Path) -> Result<(), StoreError> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

/// Removes a file or a folder tree. Links are removed as links, never followed.
pub fn remove_tree_if_exists(path: &Path) -> Result<(), StoreError> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    if meta.is_dir() {
        fs::remove_dir_all(path)?;
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}

/// True when the path exists as itself, a link included. Never follows a link.
#[must_use]
pub fn exists_no_follow(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}
