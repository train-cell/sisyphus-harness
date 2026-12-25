//! Human drift: a change that a person made in the live folder. The store never overwrites it silently.

use std::fs;
use std::path::Path;

use super::tree::{canonical_mode, scan, version_digest};
use super::{ArtifactStore, check_id, nothing_digest};
use crate::error::{ErrorCode, StoreError};
use crate::fsx;
use harness_protocol::contracts_generated::artifact_generated::{PromotionJournal, PromotionState};
use harness_protocol::contracts_generated::rpc_generated::{Id, Sha256 as DigestText, UtcTime};

/// What the live folder holds now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum LiveState {
    /// No live folder.
    Absent,
    /// A folder whose files give this version digest, with canonical modes.
    Digest(String),
    /// A folder the store cannot read as an artifact (a link, a device, a changed mode, a bad name).
    Unsafe(String),
}

impl LiveState {
    /// True when the live folder is exactly the promoted version (or both are absent).
    pub(super) fn matches(&self, current: Option<&str>) -> bool {
        match (current, self) {
            (None, Self::Absent) => true,
            (Some(digest), Self::Digest(live)) => digest == live,
            _ => false,
        }
    }
}

/// The result of [`ArtifactStore::check_drift`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriftReport {
    pub artifact_id: String,
    pub promoted: Option<String>,
    pub live: Option<String>,
    pub drifted: bool,
    pub detail: Option<String>,
}

/// The state of a live folder at `folder`, read without following links.
pub(super) fn folder_state(folder: &Path) -> Result<LiveState, StoreError> {
    match fs::symlink_metadata(folder) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => {
            return Ok(LiveState::Unsafe(
                "the live folder is not a folder".to_string(),
            ));
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(LiveState::Absent);
        }
        Err(error) => return Err(error.into()),
    }
    let found = match scan(folder) {
        Ok(found) => found,
        Err(error) => return Ok(LiveState::Unsafe(error.message().to_string())),
    };
    if found
        .iter()
        .any(|item| item.mode != canonical_mode(item.file.executable, false))
    {
        return Ok(LiveState::Unsafe(
            "a live file has a changed mode".to_string(),
        ));
    }
    let files: Vec<_> = found.into_iter().map(|item| item.file).collect();
    Ok(LiveState::Digest(version_digest(&files)))
}

impl ArtifactStore {
    /// The state of the live folder of an artifact.
    pub(super) fn live_state(&self, id: &str) -> Result<LiveState, StoreError> {
        folder_state(&self.live_dir(id))
    }

    /// The active version, and the one whose files lie in the live folder: `nothing_digest` when there is no folder, and `None` when they are
    /// not the ones of a stored version.
    pub fn pointer_and_files(
        &self,
        artifact_id: &str,
    ) -> Result<(Option<String>, Option<String>), StoreError> {
        self.with_artifact(artifact_id, || {
            let files = match self.live_state(artifact_id)? {
                LiveState::Absent => Some(nothing_digest()),
                LiveState::Digest(digest) if self.is_whole(artifact_id, &digest)? => Some(digest),
                LiveState::Digest(_) | LiveState::Unsafe(_) => None,
            };
            Ok((self.read_pointer(artifact_id)?, files))
        })
    }

    /// Compares the live folder with the promoted digest.
    pub fn check_drift(&self, artifact_id: &str) -> Result<DriftReport, StoreError> {
        check_id(artifact_id)?;
        self.with_artifact(artifact_id, || {
            let promoted = self.read_pointer(artifact_id)?;
            let live = self.live_state(artifact_id)?;
            let drifted = !live.matches(promoted.as_deref());
            let (live_digest, detail) = match &live {
                LiveState::Digest(digest) => (Some(digest.clone()), None),
                LiveState::Absent => (None, None),
                LiveState::Unsafe(reason) => (None, Some(reason.clone())),
            };
            let detail = match detail {
                Some(reason) => Some(reason),
                None if drifted => {
                    Some("the live files differ from the promoted version".to_string())
                }
                None => None,
            };
            Ok(DriftReport {
                artifact_id: artifact_id.to_string(),
                promoted,
                live: live_digest,
                drifted,
                detail,
            })
        })
    }

    /// Keeps a copy of the person's live folder under `drift/<digest>` and returns the digest. Then the
    /// live folder is rebuilt from the promoted version, so promotion and rollback can go on.
    /// Returns `None` when there was no drift to overwrite.
    pub fn force_overwrite_drift(&self, artifact_id: &str) -> Result<Option<String>, StoreError> {
        check_id(artifact_id)?;
        self.with_artifact(artifact_id, || {
            if !self.open_rows(artifact_id)?.is_empty() {
                return Err(StoreError::new(
                    ErrorCode::ReconcileRequired,
                    "an earlier switch of this artifact is still open; run recovery first",
                ));
            }
            let promoted = self.read_pointer(artifact_id)?;
            let live = self.live_state(artifact_id)?;
            if live.matches(promoted.as_deref()) {
                return Ok(None);
            }
            let kept = match &live {
                LiveState::Digest(digest) => Some(self.keep_copy(artifact_id, digest)?),
                LiveState::Absent => None,
                LiveState::Unsafe(reason) => {
                    return Err(StoreError::new(
                        ErrorCode::ArtifactPath,
                        format!("the live folder cannot be copied: {reason}"),
                    ));
                }
            };
            match &promoted {
                Some(digest) => {
                    let tag = self.deps().ids.next_id("j");
                    let row = PromotionJournal {
                        journal_id: Id(tag.clone()),
                        artifact_id: Id(artifact_id.to_string()),
                        candidate_id: None,
                        old_sha256: Some(DigestText(digest.clone())),
                        new_sha256: DigestText(digest.clone()),
                        state: PromotionState::Prepared,
                        updated_at: UtcTime(self.now()),
                    };
                    let _under_way = self.begin(&row)?;
                    let done = self
                        .install_live(artifact_id, Some(digest), &tag, &live)
                        .and_then(|()| self.finish_row(artifact_id, &tag));
                    if let Err(failure) = done {
                        self.settle_failure(&row, &live, failure)?;
                    }
                }
                None => {
                    let tag = self.deps().ids.next_id("drop");
                    self.install_live(artifact_id, None, &tag, &live)?;
                }
            }
            Ok(kept)
        })
    }

    /// Copies the live folder to `drift/<digest>`, checks the copy, and returns the digest.
    fn keep_copy(&self, id: &str, digest: &str) -> Result<String, StoreError> {
        let folder = self.drift_dir(id);
        let target = folder.join(digest);
        super::tree::make_dirs(&folder)?;
        if fsx::exists_no_follow(&target) {
            return Ok(digest.to_string());
        }
        let staging = fsx::temp_name(&folder, "copy");
        super::tree::make_dirs(&staging)?;
        let copied = (|| -> Result<(), StoreError> {
            for item in scan(&self.live_dir(id))? {
                let source = self.live_dir(id).join(&item.file.path.0);
                let target_file = staging.join(&item.file.path.0);
                super::tree::copy_verified(&source, &target_file, &item.file, item.mode & 0o7777)?;
            }
            let files: Vec<_> = scan(&staging)?.into_iter().map(|item| item.file).collect();
            if version_digest(&files) != digest {
                return Err(StoreError::new(
                    ErrorCode::ArtifactCorrupt,
                    "the copy does not give the digest",
                ));
            }
            Ok(())
        })();
        if let Err(error) = copied {
            fsx::remove_tree_if_exists(&staging)?;
            return Err(error);
        }
        fs::rename(&staging, &target)?;
        fsx::fsync_dir(&folder)?;
        Ok(digest.to_string())
    }
}
