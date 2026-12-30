//! Files of an artifact version or of the live folder: scanning them, digesting them and copying them.
//!
//! A scan never follows a link and refuses devices, pipes, sockets and empty folders. A version
//! digest is the canonical SHA-256 of the sorted file list (path, SHA-256, length, executable flag).

use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use harness_protocol::canonical::canonical_sha256;
use harness_protocol::contracts_generated::artifact_generated::ArtifactFile;
use harness_protocol::contracts_generated::rpc_generated::{RelPath, Sha256 as DigestText};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::error::{ErrorCode, StoreError};
use crate::fsx::PRIVATE_DIR;
use crate::hash::{sha256_file, to_hex};
use crate::names::nfc;

/// Mode of an immutable version file, and of an executable one.
pub const VERSION_FILE_MODE: u32 = 0o444;
pub const VERSION_EXEC_MODE: u32 = 0o555;
/// Mode of a live file, which the owner may edit (and a human edit is then drift).
pub const LIVE_FILE_MODE: u32 = 0o644;
pub const LIVE_EXEC_MODE: u32 = 0o755;

/// One scanned file with the permission bits it has on disk.
#[derive(Debug, Clone, PartialEq)]
pub struct Scanned {
    pub file: ArtifactFile,
    pub mode: u32,
}

fn refuse(message: impl Into<String>) -> StoreError {
    StoreError::new(ErrorCode::ArtifactPath, message)
}

/// The mode of a file the store wrote: immutable (versions) or editable (live).
#[must_use]
pub const fn canonical_mode(executable: bool, immutable: bool) -> u32 {
    match (executable, immutable) {
        (true, true) => VERSION_EXEC_MODE,
        (false, true) => VERSION_FILE_MODE,
        (true, false) => LIVE_EXEC_MODE,
        (false, false) => LIVE_FILE_MODE,
    }
}

/// Lists every file below `root`, sorted by path. Links, devices and empty folders are refused. Two names that a Mac takes for one are refused in
/// the manifest of a new version (`stage`) and not here: a disk that keeps them apart can hold both in a version from before they were one name,
/// and the way out of that version has to stay open.
pub fn scan(root: &Path) -> Result<Vec<Scanned>, StoreError> {
    let mut found = Vec::new();
    walk(root, "", &mut found)?;
    found.sort_by(|a, b| a.file.path.0.cmp(&b.file.path.0));
    Ok(found)
}

fn walk(dir: &Path, prefix: &str, found: &mut Vec<Scanned>) -> Result<(), StoreError> {
    let mut entries = fs::read_dir(dir)?.collect::<Result<Vec<_>, io::Error>>()?;
    entries.sort_by_key(fs::DirEntry::file_name);
    if entries.is_empty() && !prefix.is_empty() {
        return Err(refuse("an empty folder is not part of an artifact"));
    }
    for entry in entries {
        let raw = entry
            .file_name()
            .into_string()
            .map_err(|_| refuse("a name is not UTF-8"))?;
        // A name may come back decomposed (NFD) from some file systems; the store keeps NFC.
        let name = nfc(&raw);
        let path = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}/{name}")
        };
        let kind = fs::symlink_metadata(entry.path())?.file_type();
        if kind.is_symlink() {
            return Err(refuse("a link is refused"));
        } else if kind.is_dir() {
            walk(&entry.path(), &path, found)?;
        } else if kind.is_file() {
            let mode = fs::symlink_metadata(entry.path())?.permissions().mode() & 0o7777;
            let (sha256, bytes) = sha256_file(&entry.path())?;
            let bytes = i64::try_from(bytes).map_err(|_| refuse("a file is too large"))?;
            found.push(Scanned {
                file: ArtifactFile {
                    path: RelPath(path),
                    sha256: DigestText(sha256),
                    bytes,
                    executable: mode & 0o111 != 0,
                },
                mode,
            });
        } else {
            return Err(refuse("a device, pipe or socket is refused"));
        }
    }
    Ok(())
}

/// The version digest: canonical SHA-256 of the file list sorted by path.
#[must_use]
pub fn version_digest(files: &[ArtifactFile]) -> String {
    let mut sorted: Vec<&ArtifactFile> = files.iter().collect();
    sorted.sort_by(|a, b| a.path.0.cmp(&b.path.0));
    let list = Value::Array(
        sorted
            .iter()
            .map(|file| {
                json!({
                    "path": file.path.0,
                    "sha256": file.sha256.0,
                    "bytes": file.bytes,
                    "executable": file.executable,
                })
            })
            .collect(),
    );
    canonical_sha256(&list)
}

/// Creates a folder and its parents with mode 0700. Existing folders are left as they are.
pub fn make_dirs(path: &Path) -> Result<(), StoreError> {
    DirBuilder::new()
        .recursive(true)
        .mode(PRIVATE_DIR)
        .create(path)?;
    Ok(())
}

/// Copies one file to a new path, checks its digest and length as it goes, and sets its mode.
pub fn copy_verified(
    from: &Path,
    to: &Path,
    expected: &ArtifactFile,
    mode: u32,
) -> Result<(), StoreError> {
    if let Some(parent) = to.parent() {
        make_dirs(parent)?;
    }
    let mut source = File::open(from)?;
    let mut target = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(to)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    let mut total: u64 = 0;
    loop {
        let read = match source.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error.into()),
        };
        target.write_all(&buffer[..read])?;
        hasher.update(&buffer[..read]);
        total += read as u64;
    }
    target.sync_all()?;
    target.set_permissions(fs::Permissions::from_mode(mode))?;
    let copied_sha = to_hex(&hasher.finalize());
    let copied_bytes = i64::try_from(total).unwrap_or(-1);
    if copied_sha != expected.sha256.0 || copied_bytes != expected.bytes {
        return Err(StoreError::new(
            ErrorCode::ArtifactCorrupt,
            "a file changed while it was copied",
        ));
    }
    Ok(())
}

/// Resolves `relative` below `base` without following any link on the way.
pub fn resolve_inside(base: &Path, relative: &str) -> Result<PathBuf, StoreError> {
    let mut current = base.to_path_buf();
    for segment in relative.split('/') {
        current.push(segment);
        let meta = fs::symlink_metadata(&current)?;
        if meta.file_type().is_symlink() {
            return Err(refuse("a link is refused"));
        }
    }
    Ok(current)
}
