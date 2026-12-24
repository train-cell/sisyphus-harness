//! `recover()` decides each open row from the pointer and the live folder, and never overwrites.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::Arc;

use common::{
    Env, exec_part, expected_live_fingerprint, live_dir, part, tree_fingerprint, write_candidate,
};
use harness_protocol::contracts_generated::artifact_generated::{
    ArtifactKind, PromotionJournal, PromotionState, TrustRing,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, Sha256 as DigestText, UtcTime};
use harness_store::ports::Journal;
use harness_store::{ErrorCode, RecoveryAction, RecoveryReport};

/// Stages v1 and v2 of an artifact and promotes v1. Returns (v1, v2).
fn setup(env: &Env, artifact: &str) -> (String, String) {
    let first_dir = env.scratch(&format!("{artifact}-1"));
    let first = write_candidate(
        &first_dir,
        artifact,
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        None,
        &[part("a.txt", b"one"), exec_part("run.sh", b"#!/bin/sh\n")],
    );
    let v1 = env.store().artifacts.stage(&first_dir, &first).expect("v1");
    let second_dir = env.scratch(&format!("{artifact}-2"));
    let second = write_candidate(
        &second_dir,
        artifact,
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        Some(&v1),
        &[part("a.txt", b"two"), exec_part("run.sh", b"#!/bin/sh\n")],
    );
    let v2 = env
        .store()
        .artifacts
        .stage(&second_dir, &second)
        .expect("v2");
    env.store()
        .artifacts
        .promote(artifact, &v1)
        .expect("promote v1");
    (v1, v2)
}

/// Writes a row in state prepared, as a crash right after `prepare` would leave it.
fn open_row(env: &Env, artifact: &str, old: Option<&str>, new: &str) -> String {
    let id = format!("rec-row-{:016x}", rand::random::<u64>());
    let row = PromotionJournal {
        journal_id: Id(id.clone()),
        artifact_id: Id(artifact.to_string()),
        candidate_id: None,
        old_sha256: old.map(|digest| DigestText(digest.to_string())),
        new_sha256: DigestText(new.to_string()),
        state: PromotionState::Prepared,
        updated_at: UtcTime("2026-01-01T00:00:00Z".to_string()),
    };
    env.journal.prepare(&row).expect("row");
    id
}

/// Replaces the live folder with the files of one version's text, as a crash mid-switch would.
fn write_live(root: &Path, artifact: &str, text: &[u8]) {
    let live = live_dir(root, artifact);
    let _ = fs::remove_dir_all(&live);
    fs::create_dir_all(&live).expect("live");
    fs::write(live.join("a.txt"), text).expect("a.txt");
    fs::write(live.join("run.sh"), b"#!/bin/sh\n").expect("run.sh");
    fs::set_permissions(live.join("run.sh"), fs::Permissions::from_mode(0o755)).expect("mode");
}

fn live_fingerprint(env: &Env, text: &[u8]) -> String {
    expected_live_fingerprint(
        &[("a.txt", text, false), ("run.sh", b"#!/bin/sh\n", true)],
        &env.dir.path().join("scratch"),
    )
}

#[test]
fn recover_decides_by_digest_and_never_overwrites() {
    // (a) the row was prepared and nothing moved: the old version stays and the row reverts.
    let mut env = Env::new();
    let (v1, v2) = setup(&env, "rec-a");
    let row = open_row(&env, "rec-a", Some(&v1), &v2);
    env.reopen();
    let store = env.store();
    let report = store.recover().expect("recover");
    let entry = report
        .entries
        .iter()
        .find(|item| item.journal_id == row)
        .expect("decided");
    assert_eq!(entry.action, RecoveryAction::Reverted);
    assert_eq!(
        store.artifacts.current("rec-a").expect("pointer"),
        Some(v1.clone())
    );
    assert_eq!(
        tree_fingerprint(&live_dir(&env.root, "rec-a")),
        live_fingerprint(&env, b"one")
    );
    assert!(
        store.recover().expect("again").entries.is_empty(),
        "recovery is idempotent"
    );
}

#[test]
fn recover_finalizes_a_switch_whose_pointer_moved() {
    // (b) the live folder and the pointer already name the new version: finalize.
    let mut env = Env::new();
    let (v1, v2) = setup(&env, "rec-b");
    let row = open_row(&env, "rec-b", Some(&v1), &v2);
    write_live(&env.root, "rec-b", b"two");
    fs::write(env.root.join("artifacts/rec-b/current"), format!("{v2}\n")).expect("pointer moved");
    env.reopen();
    let store = env.store();
    let journal = Arc::clone(&env.journal);
    let report = store.recover().expect("recover");
    let entry = report
        .entries
        .iter()
        .find(|item| item.journal_id == row)
        .expect("decided");
    assert_eq!(entry.action, RecoveryAction::Finalized);
    assert_eq!(
        store.artifacts.current("rec-b").expect("pointer"),
        Some(v2.clone())
    );
    assert!(
        journal
            .list_open()
            .expect("open rows")
            .iter()
            .all(|item| item.journal_id.0 != row)
    );
    assert!(!store.artifacts.check_drift("rec-b").expect("drift").drifted);
}

#[test]
fn recover_rebuilds_a_missing_live_folder_from_the_immutable_version() {
    // (c) a crash between the two renames left no live folder at all.
    let mut env = Env::new();
    let (v1, v2) = setup(&env, "rec-c");
    let row = open_row(&env, "rec-c", Some(&v1), &v2);
    fs::remove_dir_all(live_dir(&env.root, "rec-c")).expect("live is gone");
    env.reopen();
    let store = env.store();
    let report = store.recover().expect("recover");
    let entry = report
        .entries
        .iter()
        .find(|item| item.journal_id == row)
        .expect("decided");
    assert_eq!(entry.action, RecoveryAction::Reverted);
    assert_eq!(
        tree_fingerprint(&live_dir(&env.root, "rec-c")),
        live_fingerprint(&env, b"one")
    );
}

#[test]
fn recover_marks_a_human_edit_as_needs_review_and_keeps_it() {
    // (d) the person changed the live file during the switch: nothing is overwritten.
    let mut env = Env::new();
    let (v1, v2) = setup(&env, "rec-d");
    let row = open_row(&env, "rec-d", Some(&v1), &v2);
    let live_file = live_dir(&env.root, "rec-d").join("a.txt");
    fs::write(&live_file, b"EDITED during a crash").expect("human edit");
    env.reopen();
    let store = env.store();
    let journal = Arc::clone(&env.journal);
    let report = store.recover().expect("recover");
    let entry = report
        .entries
        .iter()
        .find(|item| item.journal_id == row)
        .expect("decided");
    assert_eq!(entry.action, RecoveryAction::NeedsReview);
    assert_eq!(
        fs::read(&live_file).expect("edit"),
        b"EDITED during a crash",
        "never overwritten"
    );
    assert_eq!(
        store.artifacts.current("rec-d").expect("pointer"),
        Some(v1.clone())
    );
    let open: Vec<_> = journal
        .list_open()
        .expect("open")
        .into_iter()
        .filter(|item| item.journal_id.0 == row)
        .collect();
    assert_eq!(open.len(), 1, "the row stays open");
    assert_eq!(open[0].state, PromotionState::NeedsReview);
    let refused = store
        .artifacts
        .promote("rec-d", &v2)
        .expect_err("refused while open");
    assert_eq!(refused.code(), ErrorCode::ReconcileRequired);
}

/// A version that is gone from the disk cannot be put in place. That is the trouble of one artifact.
#[test]
fn one_switch_that_cannot_be_ended_keeps_no_other_one_open() {
    let mut env = Env::new();
    let (a1, a2) = setup(&env, "rec-f");
    let (b1, b2) = setup(&env, "rec-g");
    let first = open_row(&env, "rec-f", Some(&a1), &a2);
    let second = open_row(&env, "rec-g", Some(&b1), &b2);
    let version = env.root.join("artifacts/rec-f/versions").join(&a1);
    let aside = env.dir.path().join("aside");
    fs::rename(&version, &aside).expect("the version is gone");
    fs::remove_dir_all(live_dir(&env.root, "rec-f")).expect("live is gone");
    env.reopen();
    let store = env.store();
    let report = store.recover().expect("recovery goes on");
    let action = |report: &RecoveryReport, row: &str| {
        let mut entries = report.entries.iter();
        let found = entries.find(|item| item.journal_id == row);
        found.map(|item| item.action)
    };
    assert!(
        matches!(action(&report, &first), Some(RecoveryAction::Failed(_))),
        "{report:?}"
    );
    assert_eq!(action(&report, &second), Some(RecoveryAction::Reverted));
    // It stays open until it can be done.
    fs::rename(&aside, &version).expect("the version is there again");
    let report = store.recover().expect("recovery goes on");
    assert_eq!(action(&report, &first), Some(RecoveryAction::Reverted));
    assert_eq!(action(&report, &second), None);
}

#[test]
fn recover_sweeps_temporary_leftovers() {
    let mut env = Env::new();
    setup(&env, "rec-e");
    fs::write(env.root.join("blobs/.tmp-left-over"), b"partial").expect("leftover blob");
    fs::create_dir_all(env.root.join("artifacts/rec-e/live.next-old")).expect("leftover live");
    let inventory = env.root.join("archives/.tmp-replace-left-over");
    fs::write(&inventory, b"{").expect("leftover inventory");
    env.reopen();
    let store = env.store();
    let report = store.recover().expect("recover");
    assert_eq!(report.swept_temp_files, 3, "{report:?}");
    assert!(!inventory.exists());
    assert!(!env.root.join("blobs/.tmp-left-over").exists());
    assert!(!env.root.join("artifacts/rec-e/live.next-old").exists());
}
