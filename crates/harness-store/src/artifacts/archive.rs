//! Archive and restore of one artifact. The folder moves as it is; an inventory beside it lists every
//! entry with its digest, length and mode, so that a restore can prove the bytes did not change.
//!
//! An organ that the owner turned off is an archived one with a sign beside it. Only `enable` brings it back: not the review of the skills,
//! not a way back to an older state.

use std::fs;
use std::path::Path;

use harness_protocol::canonical::{canonical_json, canonical_sha256};
use harness_protocol::parse_strict;
use serde_json::{Value, json};

use super::tree::make_dirs;
use super::{ArtifactStore, check_id};
use crate::error::{ErrorCode, StoreError};
use crate::fsx::{self, PRIVATE_FILE};
use crate::hash::sha256_file;

const MAX_INVENTORY_BYTES: usize = 64 * 1024 * 1024;

fn refuse(message: &str) -> StoreError {
    StoreError::new(ErrorCode::ArtifactPath, message)
}

/// Every entry below `root`, sorted by path: folders, and files with digest, length and mode.
fn inventory_of(root: &Path) -> Result<Value, StoreError> {
    let mut items: Vec<(String, Value)> = Vec::new();
    walk(root, "", &mut items)?;
    items.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(Value::Array(
        items.into_iter().map(|(_, value)| value).collect(),
    ))
}

fn walk(dir: &Path, prefix: &str, items: &mut Vec<(String, Value)>) -> Result<(), StoreError> {
    let mut entries = fs::read_dir(dir)?.collect::<Result<Vec<_>, std::io::Error>>()?;
    entries.sort_by_key(fs::DirEntry::file_name);
    for entry in entries {
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| refuse("a name is not UTF-8"))?;
        let path = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}/{name}")
        };
        let meta = fs::symlink_metadata(entry.path())?;
        let mode = std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o7777;
        if meta.file_type().is_symlink() {
            return Err(refuse("a link is refused"));
        } else if meta.is_dir() {
            items.push((
                path.clone(),
                json!({"kind": "dir", "path": path, "mode": mode}),
            ));
            walk(&entry.path(), &path, items)?;
        } else if meta.is_file() {
            let (sha256, bytes) = sha256_file(&entry.path())?;
            items.push((
                path.clone(),
                json!({"kind": "file", "path": path, "mode": mode, "sha256": sha256, "bytes": bytes}),
            ));
        } else {
            return Err(refuse("a device, pipe or socket is refused"));
        }
    }
    Ok(())
}

/// Where an organ is: in its live folder, archived with its inventory digest, or in no known state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OrganState {
    Live,
    Archived { inventory_sha256: String },
    Other,
}

impl ArtifactStore {
    /// The digest that `archive` gives for the live folder of `artifact_id` now: the digest of its inventory.
    pub fn planned_archive_digest(&self, artifact_id: &str) -> Result<String, StoreError> {
        check_id(artifact_id)?;
        let source = self.artifact_dir(artifact_id);
        if !source.is_dir() {
            return Err(StoreError::new(ErrorCode::NotFound, "no such artifact"));
        }
        Ok(canonical_sha256(&inventory_of(&source)?))
    }

    /// Where an organ is now, for the recovery of a store intent: in its live folder, in the archive with an
    /// inventory, or in neither place or both (`Other`, which no act of this store leaves behind).
    pub fn organ_state(&self, artifact_id: &str) -> Result<OrganState, StoreError> {
        check_id(artifact_id)?;
        let live =
            fs::symlink_metadata(self.artifact_dir(artifact_id)).is_ok_and(|meta| meta.is_dir());
        let archived =
            fs::symlink_metadata(self.archived_dir(artifact_id)).is_ok_and(|meta| meta.is_dir());
        Ok(match (live, archived) {
            (true, false) => OrganState::Live,
            (false, true) => match fs::read_to_string(self.inventory_path(artifact_id)) {
                Ok(text) => match parse_strict(&text, MAX_INVENTORY_BYTES) {
                    Ok(inventory) => OrganState::Archived {
                        inventory_sha256: canonical_sha256(&inventory),
                    },
                    Err(_) => OrganState::Other,
                },
                Err(_) => OrganState::Other,
            },
            _ => OrganState::Other,
        })
    }

    /// Moves an artifact folder to the archive and returns the digest of its inventory.
    /// Refused while a switch of the artifact is open.
    pub fn archive(&self, artifact_id: &str) -> Result<String, StoreError> {
        self.with_artifact(artifact_id, || self.archive_now(artifact_id))
    }

    fn archive_now(&self, artifact_id: &str) -> Result<String, StoreError> {
        let source = self.artifact_dir(artifact_id);
        if !source.is_dir() {
            return Err(StoreError::new(ErrorCode::NotFound, "no such artifact"));
        }
        if !self.open_rows(artifact_id)?.is_empty() {
            return Err(StoreError::new(
                ErrorCode::ReconcileRequired,
                "a switch of this artifact is still open; run recovery first",
            ));
        }
        if fsx::exists_no_follow(&self.archived_dir(artifact_id)) {
            return Err(StoreError::new(
                ErrorCode::InvalidTransition,
                "the artifact is already archived",
            ));
        }
        make_dirs(self.archives_dir())?;
        let inventory = inventory_of(&source)?;
        let text = canonical_json(&inventory);
        fsx::atomic_write(
            &self.inventory_path(artifact_id),
            text.as_bytes(),
            PRIVATE_FILE,
        )?;
        // One that an `enable` left behind when it was cut off says nothing about this archive.
        fsx::remove_file_if_exists(&self.off_path(artifact_id))?;
        fs::rename(&source, self.archived_dir(artifact_id))?;
        fsx::fsync_dir(self.archives_dir())?;
        fsx::fsync_dir(&self.root)?;
        Ok(canonical_sha256(&inventory))
    }

    /// Turns an organ off: it goes to the archive if it is not there, and stays until the owner turns it on. Returns the digest of its
    /// inventory. One that is off already stays as it is.
    pub fn disable(&self, artifact_id: &str) -> Result<String, StoreError> {
        self.with_artifact(artifact_id, || {
            let digest = match self.organ_state(artifact_id)? {
                OrganState::Archived { inventory_sha256 } => inventory_sha256,
                _ => self.archive_now(artifact_id)?,
            };
            crate::fault::point("store.disable.after_archive");
            fsx::atomic_write(&self.off_path(artifact_id), b"", PRIVATE_FILE)?;
            Ok(digest)
        })
    }

    /// Whether the owner turned it off.
    pub fn is_off(&self, artifact_id: &str) -> Result<bool, StoreError> {
        check_id(artifact_id)?;
        Ok(fsx::exists_no_follow(&self.archived_dir(artifact_id))
            && fsx::exists_no_follow(&self.off_path(artifact_id)))
    }

    /// Turns an organ on again. The folder must match its inventory byte for byte.
    pub fn enable(&self, artifact_id: &str) -> Result<(), StoreError> {
        self.with_artifact(artifact_id, || {
            self.enable_checks(artifact_id)?;
            self.restore_now(artifact_id)?;
            crate::fault::point("store.enable.after_restore");
            fsx::remove_file_if_exists(&self.off_path(artifact_id))?;
            fsx::fsync_dir(self.archives_dir())
        })
    }

    /// The refusals of `enable`, for the kernel, before it writes the intent.
    pub fn check_enable(&self, artifact_id: &str) -> Result<(), StoreError> {
        self.with_artifact(artifact_id, || self.enable_checks(artifact_id))
    }

    fn enable_checks(&self, artifact_id: &str) -> Result<(), StoreError> {
        self.archive_checks(artifact_id)?;
        if self.is_off(artifact_id)? {
            Ok(())
        } else {
            Err(StoreError::new(
                ErrorCode::InvalidTransition,
                "the artifact was put away, not turned off; restore it",
            ))
        }
    }

    /// Moves an archived artifact back. The folder must match its inventory byte for byte.
    pub fn restore(&self, artifact_id: &str) -> Result<(), StoreError> {
        self.with_artifact(artifact_id, || {
            self.restore_checks(artifact_id)?;
            self.restore_now(artifact_id)
        })
    }

    fn restore_now(&self, artifact_id: &str) -> Result<(), StoreError> {
        fs::rename(
            self.archived_dir(artifact_id),
            self.artifact_dir(artifact_id),
        )?;
        fsx::fsync_dir(self.archives_dir())?;
        fsx::fsync_dir(&self.root)?;
        fsx::remove_file_if_exists(&self.inventory_path(artifact_id))?;
        fsx::fsync_dir(self.archives_dir())
    }

    /// The refusals of a restore, which come before its effect. The kernel calls this before it writes the intent
    /// of a restore, so that a refused restore leaves no intent.
    pub fn check_restore(&self, artifact_id: &str) -> Result<(), StoreError> {
        check_id(artifact_id)?;
        self.with_artifact(artifact_id, || self.restore_checks(artifact_id))
    }

    fn restore_checks(&self, artifact_id: &str) -> Result<(), StoreError> {
        if self.is_off(artifact_id)? {
            return Err(StoreError::new(
                ErrorCode::InvalidTransition,
                "the owner turned this off, so only the owner turns it on",
            ));
        }
        self.archive_checks(artifact_id)
    }

    /// Whether what is in the archive is whole and has a place to go to.
    fn archive_checks(&self, artifact_id: &str) -> Result<(), StoreError> {
        if fsx::exists_no_follow(&self.artifact_dir(artifact_id)) {
            return Err(StoreError::new(
                ErrorCode::InvalidTransition,
                "the artifact is active, not archived",
            ));
        }
        let archived = self.archived_dir(artifact_id);
        if !archived.is_dir() {
            return Err(StoreError::new(
                ErrorCode::NotFound,
                "no archive of this artifact",
            ));
        }
        let text = fs::read_to_string(self.inventory_path(artifact_id)).map_err(|_| {
            StoreError::new(
                ErrorCode::ArtifactCorrupt,
                "the archive inventory is missing",
            )
        })?;
        if text.len() > MAX_INVENTORY_BYTES {
            return Err(StoreError::new(
                ErrorCode::ArtifactCorrupt,
                "the archive inventory is too large",
            ));
        }
        let recorded = parse_strict(&text, MAX_INVENTORY_BYTES).map_err(|_| {
            StoreError::new(
                ErrorCode::ArtifactCorrupt,
                "the archive inventory is damaged",
            )
        })?;
        let actual = inventory_of(&archived)?;
        if canonical_json(&actual) != canonical_json(&recorded) {
            return Err(StoreError::new(
                ErrorCode::ArtifactCorrupt,
                "the archive does not match its inventory",
            ));
        }
        Ok(())
    }
}
