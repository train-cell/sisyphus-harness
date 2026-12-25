//! Killing the process at each store fault point, then `recover()`: one correct outcome each time.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;
use std::os::unix::process::ExitStatusExt;
use std::path::Path;
use std::process::Command;

use common::{
    Env, exec_part, expected_live_fingerprint, live_dir, options, part, set_mtime, sha256_hex,
    tree_fingerprint, write_candidate,
};
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, TrustRing};
use harness_store::{Clock, RecoveryAction};

const SIGKILL: i32 = 9;

/// Runs the probe with one fault point set. Returns the signal that ended it. A SIGKILL must come with its
/// proof: the marker line names the point, the first visit, and the pid of the probe that was killed.
fn run_probe(root: &Path, fault: &str, args: &[&str]) -> Option<i32> {
    let name = fault.split(':').next().unwrap_or(fault);
    // The marker sits beside the store folder, so that the store's own files are the only ones in it.
    let marker = root
        .parent()
        .expect("a folder above the store")
        .join(format!("marker-{name}"));
    let _ = fs::remove_file(&marker);
    let mut child = Command::new(env!("CARGO_BIN_EXE_store-probe"))
        .arg(root)
        .args(args)
        .env("HARNESS_FAULT", fault)
        .env("HARNESS_FAULT_MARKER", &marker)
        .spawn()
        .expect("the probe starts");
    let pid = child.id();
    let status = child.wait().expect("the probe ends");
    if status.signal() == Some(SIGKILL) {
        let proof = fs::read_to_string(&marker)
            .unwrap_or_default()
            .lines()
            .find_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
            .unwrap_or_else(|| panic!("{name}: the kill left no proof"));
        assert_eq!(
            proof["fault"],
            serde_json::json!(name),
            "{name}: the proof names the point"
        );
        assert_eq!(
            proof["count"],
            serde_json::json!(1),
            "{name}: the first visit killed"
        );
        assert_eq!(
            proof["pid"],
            serde_json::json!(pid),
            "{name}: the proof names the probe"
        );
    }
    status.signal()
}

fn stage_pair(env: &Env, artifact: &str) -> (String, String) {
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
    (v1, v2)
}

fn live_fingerprint(env: &Env, text: &[u8]) -> String {
    expected_live_fingerprint(
        &[("a.txt", text, false), ("run.sh", b"#!/bin/sh\n", true)],
        &env.dir.path().join("scratch"),
    )
}

fn blob_names(root: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(root.join("blobs"))
        .expect("blob folder")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    names.sort();
    names
}

#[test]
fn kill_at_every_store_fault_point_recovers_to_one_outcome() {
    // Blob points. A process killed mid-put leaves a temporary file, which recover() removes, or a
    // finished file with no row. The second case is only removed by reclaim(), once it is old.
    for point in ["store.blob.after_write", "store.blob.after_rename"] {
        let mut env = Env::new();
        let content: &[u8] = b"bytes for the killed put";
        let digest = sha256_hex(content);
        let input = env.scratch("blob-input").join("input.bin");
        fs::write(&input, content).expect("input");
        env.close();
        let killed = run_probe(
            &env.root,
            point,
            &["put", "home", input.to_str().expect("utf-8 path")],
        );
        assert_eq!(killed, Some(SIGKILL), "{point} kills the probe");

        env.reopen();
        env.store().recover().expect("recover after the crash");
        let names = blob_names(&env.root);
        assert!(
            names.iter().all(|name| !name.starts_with(".tmp-")),
            "{point}: no temporary file: {names:?}"
        );
        if point == "store.blob.after_rename" {
            // The file is finished and has no row. It is young, so reclaim keeps it: a put may be
            // writing. Once it is older than the grace period, reclaim removes it.
            assert_eq!(
                names,
                vec![digest.clone()],
                "{point}: the finished file is on the disk"
            );
            let kept = env
                .store()
                .blobs
                .reclaim(3_600)
                .expect("reclaim a young file");
            assert!(
                kept.is_empty(),
                "{point}: a young file without a row stays: {kept:?}"
            );
            set_mtime(
                &env.root.join("blobs").join(&digest),
                env.clock.now_unix() - 7_200,
            );
            let removed = env
                .store()
                .blobs
                .reclaim(3_600)
                .expect("reclaim an old file");
            assert_eq!(
                removed,
                vec![digest.clone()],
                "{point}: the old file with no row is removed"
            );
        }
        let again = env
            .store()
            .blobs
            .put(content, &options("home", 1 << 20))
            .expect("put again");
        assert_eq!(again, digest);
        assert_eq!(
            env.store()
                .blobs
                .get(&digest, "home")
                .expect("one correct outcome"),
            content
        );
        assert_eq!(
            blob_names(&env.root),
            vec![digest.clone()],
            "{point}: one file at the end"
        );
    }

    // Switch points, for promotion and for rollback.
    for point in [
        "store.switch.after_prepare",
        "store.switch.after_live",
        "store.switch.after_replace",
        "store.switch.after_switched",
    ] {
        for operation in ["promote", "rollback"] {
            let mut env = Env::new();
            let artifact = format!(
                "kill-{}-{}",
                operation,
                point.trim_start_matches("store.switch.")
            );
            let (v1, v2) = stage_pair(&env, &artifact);
            let (before, target) = if operation == "promote" {
                env.store()
                    .artifacts
                    .promote(&artifact, &v1)
                    .expect("v1 active");
                (v1.clone(), v2.clone())
            } else {
                env.store()
                    .artifacts
                    .promote(&artifact, &v1)
                    .expect("v1 active");
                env.store()
                    .artifacts
                    .promote(&artifact, &v2)
                    .expect("v2 active");
                (v2.clone(), v1.clone())
            };
            env.close();
            let killed = run_probe(&env.root, point, &[operation, &artifact, &target]);
            assert_eq!(killed, Some(SIGKILL), "{point} kills the {operation} probe");

            env.reopen();
            let store = env.store();
            let report = store.recover().expect("recover");
            let decided: Vec<_> = report
                .entries
                .iter()
                .filter(|item| item.artifact_id == artifact)
                .collect();
            assert_eq!(
                decided.len(),
                1,
                "{point} {operation}: one open row was decided: {report:?}"
            );
            let applied =
                !["store.switch.after_prepare", "store.switch.after_live"].contains(&point);
            let (expected_pointer, expected_action) = if applied {
                (target.clone(), RecoveryAction::Finalized)
            } else {
                (before.clone(), RecoveryAction::Reverted)
            };
            let expected_text: &[u8] = if expected_pointer == v2 {
                b"two"
            } else {
                b"one"
            };
            assert_eq!(decided[0].action, expected_action, "{point} {operation}");
            assert_eq!(
                store.artifacts.current(&artifact).expect("pointer"),
                Some(expected_pointer.clone()),
                "{point} {operation}"
            );
            assert_eq!(
                tree_fingerprint(&live_dir(&env.root, &artifact)),
                live_fingerprint(&env, expected_text),
                "{point} {operation}: live matches the pointer"
            );
            assert!(
                !store
                    .artifacts
                    .check_drift(&artifact)
                    .expect("drift")
                    .drifted
            );
            assert!(
                store.recover().expect("again").entries.is_empty(),
                "{point} {operation}: nothing left open"
            );
            store
                .artifacts
                .promote(&artifact, &target)
                .expect("the switch can be done again");
        }
    }
}

#[test]
fn a_part_that_goes_away_is_there_or_gone_after_each_kill() {
    for (point, is_gone) in [
        ("store.switch.after_prepare", false),
        ("store.switch.after_live", false),
        ("store.switch.after_replace", true),
        ("store.switch.after_switched", true),
    ] {
        let mut env = Env::new();
        let (v1, _) = stage_pair(&env, "tool-new");
        env.store()
            .artifacts
            .promote("tool-new", &v1)
            .expect("in use");
        env.close();
        let killed = run_probe(&env.root, point, &["withdraw", "tool-new"]);
        assert_eq!(killed, Some(SIGKILL), "{point}");
        env.reopen();
        let store = env.store();
        let report = store.recover().expect("recover");
        let action = if is_gone {
            RecoveryAction::Finalized
        } else {
            RecoveryAction::Reverted
        };
        assert_eq!(report.entries[0].action, action, "{point}");
        let artifacts = &store.artifacts;
        let left = (!is_gone).then(|| v1.clone());
        assert_eq!(
            artifacts.current("tool-new").expect("pointer"),
            left,
            "{point}"
        );
        assert_eq!(
            live_dir(&env.root, "tool-new").exists(),
            !is_gone,
            "{point}"
        );
        assert!(!artifacts.check_drift("tool-new").expect("drift").drifted);
        assert!(store.recover().expect("again").entries.is_empty());
        // Nothing is lost: the version can come back.
        artifacts.promote("tool-new", &v1).expect("in use again");
    }
}

/// The sign that an organ is off counts only beside its archive, so a cut leaves an organ that is put away or one that is on, and the same
/// call ends it.
#[test]
fn an_organ_is_off_or_on_after_a_kill_and_the_same_call_ends_it() {
    let mut env = Env::new();
    let (v1, _) = stage_pair(&env, "tool-new");
    env.store()
        .artifacts
        .promote("tool-new", &v1)
        .expect("in use");
    env.close();
    let killed = run_probe(
        &env.root,
        "store.disable.after_archive",
        &["disable", "tool-new"],
    );
    assert_eq!(killed, Some(SIGKILL));
    env.reopen();
    let artifacts = &env.store().artifacts;
    assert_eq!(artifacts.archived().expect("list"), ["tool-new"]);
    assert!(!artifacts.is_off("tool-new").expect("not yet"));
    artifacts.disable("tool-new").expect("the same call");
    assert!(artifacts.is_off("tool-new").expect("off"));

    env.close();
    let killed = run_probe(
        &env.root,
        "store.enable.after_restore",
        &["enable", "tool-new"],
    );
    assert_eq!(killed, Some(SIGKILL));
    env.reopen();
    let artifacts = &env.store().artifacts;
    assert_eq!(artifacts.current("tool-new").expect("pointer"), Some(v1));
    assert!(!artifacts.is_off("tool-new").expect("on"));
    // The sign that was left says nothing about the next archive.
    artifacts.archive("tool-new").expect("put away");
    assert!(!artifacts.is_off("tool-new").expect("only put away"));
    artifacts.restore("tool-new").expect("back");
}

/// The grace period the kernel uses for blobs: two weeks.
const GRACE: i64 = 14 * 24 * 60 * 60;
/// The time of the first store in these tests (Unix seconds).
const STORED_AT: i64 = 1_700_000_000;

/// Opens the store in this process with the log index, so that the rows of a killed probe survive.
fn open_logged(root: &std::path::Path, index: &std::path::Path, now: i64) -> harness_store::Store {
    std::fs::create_dir_all(root).expect("the store root");
    let deps = harness_store::Deps {
        clock: std::sync::Arc::new(harness_store::FixedClock::new(now)),
        ids: std::sync::Arc::new(harness_store::RandomIds),
        journal: std::sync::Arc::new(
            common::file_journal::FileJournal::open(root.join("journal.jsonl"))
                .expect("the journal"),
        ),
        blob_index: std::sync::Arc::new(
            common::file_index::FileBlobIndex::open(index.to_path_buf()).expect("the index"),
        ),
    };
    harness_store::Store::open(root, deps).expect("the store")
}

/// Stores `content` at `STORED_AT`, then runs a cleanup two grace periods later in a probe that is
/// killed right after the rows are taken. Returns the digest and the time of the cleanup.
fn crash_after_the_rows_are_taken(dir: &std::path::Path, content: &[u8]) -> (String, i64) {
    let root = dir.join("store");
    let index = dir.join("index.log");
    let store = open_logged(&root, &index, STORED_AT);
    let digest = store
        .blobs
        .put(content, &common::options("home", 1 << 20))
        .expect("the store");
    drop(store);
    let later = STORED_AT + 2 * GRACE;
    let killed = run_probe(
        &root,
        "store.blob.after_take",
        &[
            "reclaim",
            index.to_str().expect("utf-8 path"),
            &later.to_string(),
            &GRACE.to_string(),
        ],
    );
    assert_eq!(
        killed,
        Some(SIGKILL),
        "the cleanup dies after the rows are taken"
    );
    assert_eq!(
        blob_names(&root),
        vec![digest.clone()],
        "the file is left on the disk"
    );
    (digest, later)
}

#[test]
fn a_crash_after_the_rows_are_taken_is_cleared_by_the_next_cleanup() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let (digest, later) =
        crash_after_the_rows_are_taken(dir.path(), b"taken, file not yet deleted");
    let root = dir.path().join("store");
    let store = open_logged(&root, &dir.path().join("index.log"), later);
    let missing = store
        .blobs
        .get(&digest, "home")
        .expect_err("the crash took the rows");
    assert_eq!(missing.code().as_str(), "ERR_NOT_FOUND");
    // The file has no row now. Its time is as old as the store, so the next cleanup may remove it.
    common::set_mtime(&root.join("blobs").join(&digest), STORED_AT);
    let removed = store.blobs.reclaim(GRACE).expect("the next cleanup");
    assert!(
        removed.contains(&digest),
        "the file with no row is removed: {removed:?}"
    );
    assert!(blob_names(&root).is_empty(), "no file is left behind");
}

#[test]
fn storing_the_same_content_between_the_crash_and_the_next_cleanup_keeps_it() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let content: &[u8] = b"taken, then stored again before the next cleanup";
    let (digest, later) = crash_after_the_rows_are_taken(dir.path(), content);
    let root = dir.path().join("store");
    common::set_mtime(&root.join("blobs").join(&digest), STORED_AT);
    let store = open_logged(&root, &dir.path().join("index.log"), later);
    let again = store
        .blobs
        .put(content, &common::options("home", 1 << 20))
        .expect("store again");
    assert_eq!(again, digest);
    let removed = store.blobs.reclaim(GRACE).expect("the next cleanup");
    assert!(
        !removed.contains(&digest),
        "stored a moment ago, so it stays: {removed:?}"
    );
    assert_eq!(store.blobs.get(&digest, "home").expect("readable"), content);
}
