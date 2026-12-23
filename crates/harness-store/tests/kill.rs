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

/// Runs the probe with one fault point set. Returns the signal that ended it.
fn run_probe(root: &Path, fault: &str, args: &[&str]) -> Option<i32> {
    let status = Command::new(env!("CARGO_BIN_EXE_store-probe"))
        .arg(root)
        .args(args)
        .env("HARNESS_FAULT", fault)
        .status()
        .expect("the probe starts");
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
            let applied = point != "store.switch.after_prepare";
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

/// The grace period the kernel uses for blobs: two weeks.
const GRACE_SECONDS: i64 = 14 * 24 * 60 * 60;

/// Stores `content`, then runs a cleanup past the grace period in a probe that dies after the rows
/// are taken and before the files are deleted. Returns the digest.
fn crash_after_the_rows_are_taken(env: &mut Env, content: &[u8]) -> String {
    let input = env.scratch("cleanup-input").join("input.bin");
    fs::write(&input, content).expect("input");
    let grace = GRACE_SECONDS.to_string();
    env.close();
    let killed = run_probe(
        &env.root,
        "store.blob.after_take",
        &[
            "put-then-reclaim",
            "home",
            input.to_str().expect("utf-8 path"),
            grace.as_str(),
        ],
    );
    assert_eq!(
        killed,
        Some(SIGKILL),
        "the probe dies after the rows are taken"
    );
    env.reopen();
    let digest = sha256_hex(content);
    assert_eq!(
        blob_names(&env.root),
        vec![digest.clone()],
        "the file is left on the disk"
    );
    digest
}

/// Makes the file look as old as a file whose last store is past the grace period.
fn age_file(env: &Env, digest: &str) {
    set_mtime(
        &env.root.join("blobs").join(digest),
        env.clock.now_unix() - 2 * GRACE_SECONDS,
    );
}

#[test]
fn a_crash_after_the_rows_are_taken_is_cleared_by_the_next_cleanup() {
    let mut env = Env::new();
    let digest = crash_after_the_rows_are_taken(&mut env, b"taken, file not yet deleted");
    age_file(&env, &digest);
    let removed = env
        .store()
        .blobs
        .reclaim(GRACE_SECONDS)
        .expect("the next cleanup");
    assert!(
        removed.contains(&digest),
        "the next cleanup removes the file: {removed:?}"
    );
    assert!(blob_names(&env.root).is_empty(), "no file is left behind");
}

#[test]
fn storing_the_same_content_between_the_crash_and_the_next_cleanup_keeps_it() {
    let mut env = Env::new();
    let content: &[u8] = b"taken, then stored again before the next cleanup";
    let digest = crash_after_the_rows_are_taken(&mut env, content);
    age_file(&env, &digest);
    let again = env
        .store()
        .blobs
        .put(content, &options("home", 1 << 20))
        .expect("store again");
    assert_eq!(again, digest);
    let removed = env
        .store()
        .blobs
        .reclaim(GRACE_SECONDS)
        .expect("the next cleanup");
    assert!(
        !removed.contains(&digest),
        "stored a moment ago, so it stays: {removed:?}"
    );
    assert_eq!(
        env.store().blobs.get(&digest, "home").expect("readable"),
        content
    );
}
