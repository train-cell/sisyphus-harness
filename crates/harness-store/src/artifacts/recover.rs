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
    /// The new version was there already, and its journal does not let it stay: the change that brought it has ended. The old one is back.
    PutBack,
    NeedsReview,
    /// It could not be decided now, and the row stays open. The next start tries again.
    Failed(ErrorCode),
}

/// One decided row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecoveryEntry {
    pub journal_id: String,
    pub artifact_id: String,
    pub candidate_id: Option<String>,
    pub action: RecoveryAction,
}

/// Everything one recovery run did. `swept_temp_files` counts the temporary files that were removed. `unswept` names the artifacts in whose
/// folder that did not work.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RecoveryReport {
    pub entries: Vec<RecoveryEntry>,
    pub swept_temp_files: usize,
    pub unswept: Vec<(String, ErrorCode)>,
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
                match self.finish_row(id, tag) {
                    Err(error) if self.is_refused(id, tag, &error)? => {
                        self.undo_switch(id, old, tag)?;
                        Ok(RecoveryAction::PutBack)
                    }
                    other => other.map(|()| RecoveryAction::Finalized),
                }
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

    /// Whether the journal has said that this version may not come into use. A row that is closed already was not refused.
    fn is_refused(&self, id: &str, tag: &str, error: &StoreError) -> Result<bool, StoreError> {
        let is_open = || -> Result<bool, StoreError> {
            let open = self.open_rows(id)?;
            Ok(open.iter().any(|row| row.journal_id.0 == tag))
        };
        Ok(error.code() == ErrorCode::InvalidTransition && is_open()?)
    }

    /// Puts the version from before back after a switch that was complete. The pointer goes first: whoever is stopped in between leaves the
    /// new files under the old pointer, and `decide` puts the old ones back then.
    fn undo_switch(&self, id: &str, old: Option<&str>, tag: &str) -> Result<(), StoreError> {
        let live = self.live_state(id)?;
        match old {
            Some(digest) => self.write_pointer(id, digest)?,
            None => self.remove_pointer(id)?,
        }
        self.install_live(id, old, tag, &live)?;
        self.remove_leftovers(id, tag)?;
        self.deps().journal.revert(tag, &self.now())
    }

    /// Ends the switches of a part that were cut off, for whoever does not want the new version. The version from before is the live one again,
    /// and a way back that had begun is at its end. What a person has written into the live folder stays there, as an edited file like every
    /// other one. A version whose bytes are not the ones of its digest is not copied: then the part has no live files.
    pub fn give_up_switches(&self, artifact_id: &str) -> Result<(), StoreError> {
        self.with_artifact(artifact_id, || {
            let open = self.open_rows(artifact_id)?;
            if !open.is_empty() {
                // The live folder can still lie beside its place.
                self.sweep_artifact_temps(artifact_id)?;
            }
            open.iter().try_for_each(|row| self.give_up(row))
        })
    }

    /// The pointer goes first, as in `undo_switch`: whoever is stopped in between leaves what `decide` or the next call puts in order.
    fn give_up(&self, row: &PromotionJournal) -> Result<(), StoreError> {
        let (id, tag) = (row.artifact_id.0.as_str(), row.journal_id.0.as_str());
        let (new, old) = (target_of(row), row.old_sha256.as_ref());
        let old = old.map(|digest| digest.0.as_str());
        let is_way_back = row.candidate_id.is_none();
        let safe = if is_way_back { new } else { old };
        let live = self.live_state(id)?;
        match safe {
            Some(digest) => self.write_pointer(id, digest)?,
            None => self.remove_pointer(id)?,
        }
        let is_ours = match &live {
            LiveState::Absent => true,
            LiveState::Digest(digest) => [new, old].contains(&Some(digest.as_str())),
            LiveState::Unsafe(_) => false,
        };
        if is_ours && !live.matches(safe) {
            let is_whole = safe.map_or(Ok(false), |digest| self.is_whole(id, digest))?;
            self.install_live(id, safe.filter(|_| is_whole), tag, &live)?;
        }
        self.remove_leftovers(id, tag)?;
        if is_way_back {
            self.deps().journal.finalize(tag, &self.now())
        } else {
            self.deps().journal.revert(tag, &self.now())
        }
    }

    fn leave_to_review(&self, tag: &str) -> Result<RecoveryAction, StoreError> {
        self.deps().journal.needs_review(tag, &self.now())?;
        Ok(RecoveryAction::NeedsReview)
    }

    /// Sweeps crash leftovers, then decides every open journal row. Safe to run again: a decided row
    /// is no longer open. What cannot be done for one artifact is told and keeps no other one from its turn.
    pub fn recover(&self) -> Result<RecoveryReport, StoreError> {
        let mut report = RecoveryReport {
            swept_temp_files: fsx::sweep_temps(self.archives_dir())?,
            ..RecoveryReport::default()
        };
        for id in self.list()? {
            match self.with_artifact(&id, || self.sweep_artifact_temps(&id)) {
                Ok(swept) => report.swept_temp_files += swept,
                Err(error) => report.unswept.push((id, error.code())),
            }
        }
        for row in self.deps().journal.list_open()? {
            let id = row.artifact_id.0.clone();
            let action = self
                .with_artifact(&id, || self.recover_row(&row))
                .unwrap_or_else(|error| RecoveryAction::Failed(error.code()));
            report.entries.push(RecoveryEntry {
                journal_id: row.journal_id.0,
                artifact_id: id,
                candidate_id: row.candidate_id.map(|id| id.0),
                action,
            });
        }
        Ok(report)
    }
}
