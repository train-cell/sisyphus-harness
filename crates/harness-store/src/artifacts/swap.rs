//! The pointer switch: promote, rollback and withdraw, with the journal steps of decision 0002.
//!
//! Order of one switch: the journal row is prepared; the live folder is rebuilt from the immutable
//! target version; the pointer file is replaced atomically; the row is switched and then finalized.
//! Each step leaves a state that `recover()` can decide from the pointer and the live folder.
//!
//! A part that was not there before its first promotion goes away again with `withdraw`: the same switch, to no version. Its row names the
//! digest of an empty list of files. No version can have it, because a manifest names at least one file.

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use harness_protocol::contracts_generated::artifact_generated::{
    ArtifactFile, PromotionJournal, PromotionState,
};
use harness_protocol::contracts_generated::eval_generated::{
    RollbackReceipt, RollbackReceiptOutcome,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, Sha256 as DigestText, UtcTime};

use super::drift::{LiveState, folder_state};
use super::recover::RecoveryAction;
use super::tree::{canonical_mode, copy_verified, make_dirs, resolve_inside, version_digest};
use super::{ArtifactStore, StagedState, check_digest, check_id};
use crate::clock::utc_text;
use crate::error::{ErrorCode, StoreError};
use crate::fault;
use crate::fsx;
use crate::ports::Journal;

/// The IDs and the time of a rollback receipt, chosen before the switch (see `ArtifactStore::plan_rollback`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RollbackPlan {
    pub receipt_id: String,
    pub created_utc: String,
}

/// The result of a promotion. `journal_id` is `None` when the target was already active.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromotionReceipt {
    pub artifact_id: String,
    pub previous: Option<String>,
    pub current: String,
    pub journal_id: Option<String>,
}

/// Where a switch goes.
#[derive(Clone, Copy)]
enum Target<'a> {
    /// A version becomes the active one, for the change that brought it when one did.
    Promote(&'a str, Option<&'a str>),
    Rollback(&'a str),
    /// The part is no longer there.
    Withdraw,
}

impl<'a> Target<'a> {
    const fn digest(self) -> Option<&'a str> {
        match self {
            Self::Promote(digest, _) | Self::Rollback(digest) => Some(digest),
            Self::Withdraw => None,
        }
    }
}

/// The digest in the row of a switch to no version.
#[must_use]
pub fn nothing_digest() -> String {
    version_digest(&[])
}

/// The version that a row switches to, `None` for no version.
pub(super) fn target_of(row: &PromotionJournal) -> Option<&str> {
    let digest = row.new_sha256.0.as_str();
    (digest != nothing_digest()).then_some(digest)
}

/// What a switch found and did.
pub(super) struct Switch {
    pub(super) previous: Option<String>,
    pub(super) live: Option<String>,
    pub(super) journal_id: Option<String>,
}

/// A switch that this process works on. However the work ends, also with a panic, nobody goes on with it then.
pub(super) struct UnderWay<'a> {
    journal: &'a dyn Journal,
    journal_id: String,
}

impl Drop for UnderWay<'_> {
    fn drop(&mut self) {
        self.journal.let_go(&self.journal_id);
    }
}

/// Directories that hold the files of `files`, deepest first, for an fsync of each.
fn folders_of(root: &Path, files: &[ArtifactFile]) -> Vec<std::path::PathBuf> {
    let mut folders = BTreeSet::new();
    folders.insert(root.to_path_buf());
    for file in files {
        let parts: Vec<&str> = file.path.0.split('/').collect();
        let mut current = root.to_path_buf();
        for part in &parts[..parts.len() - 1] {
            current.push(part);
            folders.insert(current.clone());
        }
    }
    folders.into_iter().rev().collect()
}

impl ArtifactStore {
    pub(super) fn now(&self) -> String {
        utc_text(self.deps().clock.now_unix())
    }

    /// Rebuilds the live folder from a version, or removes it when `digest` is `None`. The old live folder is moved
    /// aside first, and it is compared with `expected`, what the caller found there when it decided to replace it. A
    /// person who saved a file in between gets the folder back, and the switch is refused: only a folder that is
    /// known is deleted. A crash leaves the old folder in its place or aside (`put_back`), or the new one.
    pub(super) fn install_live(
        &self,
        id: &str,
        digest: Option<&str>,
        tag: &str,
        expected: &LiveState,
    ) -> Result<(), StoreError> {
        let dir = self.artifact_dir(id);
        let next = dir.join(format!("live.next-{tag}"));
        let old = dir.join(format!("live.old-{tag}"));
        fsx::remove_tree_if_exists(&next)?;
        if let Some(digest) = digest {
            let manifest = self.get_manifest(id, digest)?;
            make_dirs(&next)?;
            for file in &manifest.files {
                let source = resolve_inside(&self.version_dir(id, digest), &file.path.0)?;
                copy_verified(
                    &source,
                    &next.join(&file.path.0),
                    file,
                    canonical_mode(file.executable, false),
                )?;
            }
            for folder in folders_of(&next, &manifest.files) {
                fsx::fsync_dir(&folder)?;
            }
        }
        fsx::remove_tree_if_exists(&old)?;
        let live = self.live_dir(id);
        if fsx::exists_no_follow(&live) {
            fs::rename(&live, &old)?;
        }
        if folder_state(&old)? != *expected {
            self.put_back(id, tag)?;
            fsx::remove_tree_if_exists(&next)?;
            return Err(live_differs());
        }
        if digest.is_some() {
            fs::rename(&next, &live)?;
        }
        fsx::fsync_dir(&dir)?;
        fsx::remove_tree_if_exists(&old)
    }

    /// Moves the live folder that the switch `tag` moved aside back to its place, when nothing has taken the place.
    pub(super) fn put_back(&self, id: &str, tag: &str) -> Result<(), StoreError> {
        let old = self.artifact_dir(id).join(format!("live.old-{tag}"));
        let live = self.live_dir(id);
        if fsx::exists_no_follow(&old) && !fsx::exists_no_follow(&live) {
            fs::rename(&old, &live)?;
            fsx::fsync_dir(&self.artifact_dir(id))?;
        }
        Ok(())
    }

    /// Removes the folders that one switch leaves beside the live folder.
    pub(super) fn remove_leftovers(&self, id: &str, tag: &str) -> Result<(), StoreError> {
        let dir = self.artifact_dir(id);
        fsx::remove_tree_if_exists(&dir.join(format!("live.next-{tag}")))?;
        fsx::remove_tree_if_exists(&dir.join(format!("live.old-{tag}")))
    }

    /// Removes the leftovers of one switch and finalizes its journal row.
    pub(super) fn finish_row(&self, id: &str, tag: &str) -> Result<(), StoreError> {
        self.remove_leftovers(id, tag)?;
        self.deps().journal.finalize(tag, &self.now())
    }

    /// Ends a switch that failed in this process, so that the artifact does not wait for the next start: `Ok` when
    /// the files show that the switch is complete, and the failure when it is not. `before` is the live folder as the
    /// switch found it. A row that cannot be decided here stays open, and the next start decides it.
    pub(super) fn settle_failure(
        &self,
        row: &PromotionJournal,
        before: &LiveState,
        failure: StoreError,
    ) -> Result<(), StoreError> {
        let id = row.artifact_id.0.as_str();
        let tag = row.journal_id.0.as_str();
        let settled = (|| -> Result<bool, StoreError> {
            self.put_back(id, tag)?;
            let old = row.old_sha256.as_ref().map(|digest| digest.0.as_str());
            let unmoved = self.read_pointer(id)?.as_deref() == old
                && (failure.code() == ErrorCode::HumanDriftDetected
                    || self.live_state(id)? == *before);
            if unmoved {
                self.remove_leftovers(id, tag)?;
                self.deps().journal.revert(tag, &self.now())?;
                return Ok(false);
            }
            Ok(self.recover_row(row)? == RecoveryAction::Finalized)
        })();
        match settled {
            Ok(true) => Ok(()),
            // The first failure is the one that explains the refusal.
            Ok(false) | Err(_) => Err(failure),
        }
    }

    /// Promotes `target` to be the active version. Refused while a human change is in the live folder.
    pub fn promote(&self, artifact_id: &str, target: &str) -> Result<PromotionReceipt, StoreError> {
        self.promote_for(artifact_id, target, None)
    }

    /// The promotion that a change brings. The journal row names the candidate, so whoever finishes the switch knows whose it is.
    pub fn promote_for(
        &self,
        artifact_id: &str,
        target: &str,
        candidate_id: Option<&str>,
    ) -> Result<PromotionReceipt, StoreError> {
        check_id(artifact_id)?;
        check_digest(target)?;
        let done = self.switch_to(artifact_id, Target::Promote(target, candidate_id))?;
        Ok(PromotionReceipt {
            artifact_id: artifact_id.to_string(),
            previous: done.previous,
            current: target.to_string(),
            journal_id: done.journal_id,
        })
    }

    /// The IDs and the time that a rollback receipt carries. They are chosen before the switch, so that a start
    /// which finds the switch completed can give the same receipt (decision 0002, "Store intents and start recovery").
    pub fn plan_rollback(&self) -> RollbackPlan {
        RollbackPlan {
            receipt_id: self.deps().ids.next_id("rb"),
            created_utc: self.now(),
        }
    }

    /// The receipt of a rollback of `artifact_id` that moved the live version from `promoted` to `live`. The kernel
    /// builds the same receipt before the act, from the same plan, so its planned answer is the answer.
    #[must_use]
    pub fn rollback_receipt(
        artifact_id: &str,
        plan: &RollbackPlan,
        promoted: &str,
        live: &str,
    ) -> RollbackReceipt {
        RollbackReceipt {
            receipt_id: Id(plan.receipt_id.clone()),
            artifact_id: Id(artifact_id.to_string()),
            promoted_sha256: DigestText(promoted.to_string()),
            live_sha256: DigestText(live.to_string()),
            outcome: RollbackReceiptOutcome::RolledBack,
            error_code: None,
            forced: false,
            created_utc: UtcTime(plan.created_utc.clone()),
        }
    }

    /// Rolls back to `target`, an earlier version. The store reads no policy flag for this: a rollback
    /// is a pointer move and a rebuild from immutable files. Refused while a human change is in the
    /// live folder.
    pub fn rollback(&self, artifact_id: &str, target: &str) -> Result<RollbackReceipt, StoreError> {
        let plan = self.plan_rollback();
        self.rollback_planned(artifact_id, target, &plan)
    }

    /// The rollback of `rollback`, with the receipt IDs and the time of `plan`.
    pub fn rollback_planned(
        &self,
        artifact_id: &str,
        target: &str,
        plan: &RollbackPlan,
    ) -> Result<RollbackReceipt, StoreError> {
        check_id(artifact_id)?;
        check_digest(target)?;
        let done = self.switch_to(artifact_id, Target::Rollback(target))?;
        // `switch_to` refuses a rollback with nothing promoted, so the version it moved from is known here.
        let promoted = done.previous.ok_or_else(nothing_to_roll_back)?;
        let live = done.live.unwrap_or_else(|| promoted.clone());
        Ok(Self::rollback_receipt(artifact_id, plan, &promoted, &live))
    }

    /// The version that a rollback to `target` moves from, when the rollback would be accepted now. Nothing changes.
    /// The kernel calls this before it writes the intent of a rollback, so a refused rollback leaves no intent.
    pub fn check_rollback(&self, artifact_id: &str, target: &str) -> Result<String, StoreError> {
        check_id(artifact_id)?;
        check_digest(target)?;
        self.with_artifact(artifact_id, || {
            let (current, _) = self.check_switch(artifact_id, Target::Rollback(target))?;
            current.ok_or_else(nothing_to_roll_back)
        })
    }

    /// Takes a part away that has an active version, and gives that version. All its versions stay in the store. Refused while a human
    /// change is in the live folder.
    pub fn withdraw(&self, artifact_id: &str) -> Result<String, StoreError> {
        check_id(artifact_id)?;
        let done = self.switch_to(artifact_id, Target::Withdraw)?;
        done.previous.ok_or_else(nothing_to_roll_back)
    }

    /// Whether a switch to this version, or to none, would be accepted now. It gives the active version, and nothing changes.
    pub fn check_change(
        &self,
        artifact_id: &str,
        target: Option<&str>,
    ) -> Result<Option<String>, StoreError> {
        check_id(artifact_id)?;
        target.map_or(Ok(()), check_digest)?;
        let to = target.map_or(Target::Withdraw, |digest| Target::Promote(digest, None));
        self.with_artifact(artifact_id, || {
            self.check_switch(artifact_id, to)
                .map(|(current, _)| current)
        })
    }

    /// A switch of the live pointer. A rollback refuses when nothing is promoted: a switch from nothing is a promotion.
    fn switch_to(&self, id: &str, to: Target<'_>) -> Result<Switch, StoreError> {
        let target = to.digest();
        self.with_artifact(id, || {
            let (current, live) = self.check_switch(id, to)?;
            let live_digest = match &live {
                LiveState::Digest(digest) => Some(digest.clone()),
                LiveState::Absent | LiveState::Unsafe(_) => None,
            };
            if current.as_deref() == target {
                return Ok(Switch {
                    previous: current,
                    live: live_digest,
                    journal_id: None,
                });
            }
            let journal_id = self.deps().ids.next_id("j");
            let row = PromotionJournal {
                journal_id: Id(journal_id.clone()),
                artifact_id: Id(id.to_string()),
                candidate_id: match to {
                    Target::Promote(_, candidate_id) => candidate_id.map(|id| Id(id.to_string())),
                    Target::Rollback(_) | Target::Withdraw => None,
                },
                old_sha256: current.clone().map(DigestText),
                new_sha256: DigestText(target.map_or_else(nothing_digest, str::to_string)),
                state: PromotionState::Prepared,
                updated_at: UtcTime(self.now()),
            };
            let _under_way = self.begin(&row)?;
            if let Err(failure) = self.switch_steps(id, target, &journal_id, &live) {
                self.settle_failure(&row, &live, failure)?;
            }
            Ok(Switch {
                previous: current,
                live: live_digest,
                journal_id: Some(journal_id),
            })
        })
    }

    /// Writes the intent of a switch down.
    pub(super) fn begin(&self, row: &PromotionJournal) -> Result<UnderWay<'_>, StoreError> {
        let journal = self.deps().journal.as_ref();
        journal.prepare(row)?;
        Ok(UnderWay {
            journal,
            journal_id: row.journal_id.0.clone(),
        })
    }

    /// The checks of a switch that come before any effect, so that a refused switch changes nothing. Returns the
    /// promoted version (none when nothing is promoted yet) and the live folder.
    fn check_switch(
        &self,
        id: &str,
        to: Target<'_>,
    ) -> Result<(Option<String>, LiveState), StoreError> {
        if let Some(target) = to.digest() {
            let manifest = self.get_manifest(id, target)?;
            self.check_version_tree(id, target, &manifest)?;
        }
        if !self.open_rows(id)?.is_empty() {
            return Err(StoreError::new(
                ErrorCode::ReconcileRequired,
                "an earlier switch of this artifact is still open; run recovery first",
            ));
        }
        let current = self.read_pointer(id)?;
        // A part that is not there needs no switch to go away (`withdraw`).
        if current.is_none() && matches!(to, Target::Rollback(_)) {
            return Err(nothing_to_roll_back());
        }
        let live = self.live_state(id)?;
        if !live.matches(current.as_deref()) && !self.is_left_out(id, current.as_deref(), &live)? {
            return Err(live_differs());
        }
        Ok((current, live))
    }

    /// Whether a part has no live files because its active version is damaged (`give_up_switches`). Then no work of a person is lost.
    fn is_left_out(
        &self,
        id: &str,
        current: Option<&str>,
        live: &LiveState,
    ) -> Result<bool, StoreError> {
        match (current, live) {
            (Some(digest), LiveState::Absent) => Ok(!self.is_whole(id, digest)?),
            _ => Ok(false),
        }
    }

    /// Whether a stored version is there with exactly the bytes of its digest.
    pub fn is_whole(&self, artifact_id: &str, digest: &str) -> Result<bool, StoreError> {
        Ok(self.staged_state(artifact_id, digest)? == StagedState::Complete)
    }

    /// The steps of a switch after its row is prepared.
    fn switch_steps(
        &self,
        id: &str,
        target: Option<&str>,
        journal_id: &str,
        live: &LiveState,
    ) -> Result<(), StoreError> {
        fault::point("store.switch.after_prepare");
        self.install_live(id, target, journal_id, live)?;
        fault::point("store.switch.after_live");
        match target {
            Some(digest) => self.write_pointer(id, digest)?,
            None => self.remove_pointer(id)?,
        }
        fault::point("store.switch.after_replace");
        self.deps().journal.mark_switched(journal_id, &self.now())?;
        fault::point("store.switch.after_switched");
        self.finish_row(id, journal_id)
    }
}

fn live_differs() -> StoreError {
    StoreError::new(
        ErrorCode::HumanDriftDetected,
        "the live files differ from the promoted version",
    )
}

fn nothing_to_roll_back() -> StoreError {
    StoreError::new(
        ErrorCode::InvalidTransition,
        "nothing was promoted to roll back from",
    )
}
