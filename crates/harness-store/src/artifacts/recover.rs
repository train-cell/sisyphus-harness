//! `recover()`: decides every open journal row by comparing it with the pointer and the live folder.
//!
//! The decision record (decision 0002): a new digest finalizes; an old digest reverts; anything else
//! is `needs_review`, and nothing is overwritten. A missing live folder is rebuilt from the immutable
//! version that the row names, because that version is never changed.

use std::fs;

use harness_protocol::contracts_generated::artifact_generated::PromotionJournal;

use super::ArtifactStore;
use super::drift::LiveState;
use super::swap::target_of;
use crate::error::{ErrorCode, StoreError};
use crate::fsx;

/// What recovery did with one open row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoveryAction {
    Finalized,
    Reverted,
    NeedsReview,
}

/// One decided row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecoveryEntry {
    pub journal_id: String,
    pub artifact_id: String,
    pub action: RecoveryAction,
}

/// Everything one recovery run did. `swept_temp_files` counts the temporary files that were removed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RecoveryReport {
    pub entries: Vec<RecoveryEntry>,
    pub swept_temp_files: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Decision {
    Finalize { rebuild: bool },
    Revert { rebuild: bool },
    NeedsReview,
}

/// The rule of the decision record, in one place. `None` is no version: the part is not there.
fn decide(
    new: Option<&str>,
    old: Option<&str>,
    current: Option<&str>,
    live: &LiveState,
) -> Decision {
    if current == new {
        return match (new, live) {
            (None, LiveState::Absent) => Decision::Finalize { rebuild: false },
            (Some(new), LiveState::Digest(digest)) if digest == new => {
                Decision::Finalize { rebuild: false }
            }
            (Some(_), LiveState::Absent) => Decision::Finalize { rebuild: true },
            (_, LiveState::Digest(_) | LiveState::Unsafe(_)) => Decision::NeedsReview,
        };
    }
    if current == old {
        return match (old, live) {
            (Some(previous), LiveState::Digest(digest)) if digest == previous => {
                Decision::Revert { rebuild: false }
            }
            (None, LiveState::Absent) => Decision::Revert { rebuild: false },
            (Some(_), LiveState::Absent) => Decision::Revert { rebuild: true },
            // The new version had been copied in and the pointer never moved: put the old one back.
            (_, LiveState::Digest(digest)) if Some(digest.as_str()) == new => {
                Decision::Revert { rebuild: true }
            }
            _ => Decision::NeedsReview,
        };
    }
    Decision::NeedsReview
}

impl ArtifactStore {
    /// Removes temporary folders and files that a crash left in one artifact folder. A live folder that a switch had
    /// moved aside goes back first, when nothing has taken its place: the crash came before it was compared, so it may
    /// hold the change of a person.
    fn sweep_artifact_temps(&self, id: &str) -> Result<usize, StoreError> {
        let mut removed = 0;
        if self.artifact_dir(id).is_dir() {
            for entry in fs::read_dir(self.artifact_dir(id))? {
                let name = entry?.file_name().to_string_lossy().into_owned();
                if let Some(tag) = name.strip_prefix("live.old-") {
                    self.put_back(id, tag)?;
                }
            }
        }
        for folder in [
            self.artifact_dir(id),
            self.versions_dir(id),
            self.manifests_dir(id),
            self.drift_dir(id),
        ] {
            if !folder.is_dir() {
                continue;
            }
            for entry in fs::read_dir(&folder)? {
                let entry = entry?;
                let name = entry.file_name().to_string_lossy().into_owned();
                let stale = name.starts_with(".tmp-")
                    || name.starts_with("live.next-")
                    || name.starts_with("live.old-");
                if stale {
                    fsx::remove_tree_if_exists(&entry.path())?;
                    removed += 1;
                }
            }
        }
        Ok(removed)
    }

    /// Decides one open row. The caller holds the lock of its artifact.
    pub(super) fn recover_row(&self, row: &PromotionJournal) -> Result<RecoveryAction, StoreError> {
        let id = row.artifact_id.0.as_str();
        let tag = row.journal_id.0.as_str();
        let new = target_of(row);
        let old = row.old_sha256.as_ref().map(|digest| digest.0.as_str());
        let current = self.read_pointer(id)?;
        let live = self.live_state(id)?;
        // A person who saves a file while recovery rebuilds the folder keeps it, and decides (`install_live`).
        let edited = |error: &StoreError| error.code() == ErrorCode::HumanDriftDetected;
        match decide(new, old, current.as_deref(), &live) {
            Decision::Finalize { rebuild } => {
                if rebuild {
                    match self.install_live(id, new, tag, &live) {
                        Err(error) if edited(&error) => return self.leave_to_review(tag),
                        other => other?,
                    }
                }
                self.finish_row(id, tag)?;
                Ok(RecoveryAction::Finalized)
            }
            Decision::Revert { rebuild } => {
                if rebuild {
                    match self.install_live(id, old, tag, &live) {
                        Err(error) if edited(&error) => return self.leave_to_review(tag),
                        other => other?,
                    }
                }
                self.remove_leftovers(id, tag)?;
                self.deps().journal.revert(tag, &self.now())?;
                Ok(RecoveryAction::Reverted)
            }
            Decision::NeedsReview => self.leave_to_review(tag),
        }
    }

    fn leave_to_review(&self, tag: &str) -> Result<RecoveryAction, StoreError> {
        self.deps().journal.needs_review(tag, &self.now())?;
        Ok(RecoveryAction::NeedsReview)
    }

    /// Sweeps crash leftovers, then decides every open journal row. Safe to run again: a decided row
    /// is no longer open.
    pub fn recover(&self) -> Result<RecoveryReport, StoreError> {
        let mut report = RecoveryReport {
            swept_temp_files: fsx::sweep_temps(self.archives_dir())?,
            ..RecoveryReport::default()
        };
        for id in self.list()? {
            let swept = self.with_artifact(&id, || self.sweep_artifact_temps(&id))?;
            report.swept_temp_files += swept;
        }
        for row in self.deps().journal.list_open()? {
            let id = row.artifact_id.0.clone();
            let action = self.with_artifact(&id, || self.recover_row(&row))?;
            report.entries.push(RecoveryEntry {
                journal_id: row.journal_id.0.clone(),
                artifact_id: id,
                action,
            });
        }
        Ok(report)
    }
}
