//! Killing the process at each store fault point, then `recover()`: one correct outcome each time.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use common::{
    Env, exec_part, expected_live_fingerprint, live_dir, options, part, sha256_hex,
    tree_fingerprint, write_candidate,
};
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, TrustRing};
use harness_store::RecoveryAction;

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
    let v1 = env.store.artifacts.stage(&first_dir, &first).expect("v1");
    let second_dir = env.scratch(&format!("{artifact}-2"));
    let second = write_candidate(
        &second_dir,
        artifact,
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        Some(&v1),
        &[part("a.txt", b"two"), exec_part("run.sh", b"#!/bin/sh\n")],
    );
    let v2 = env.store.artifacts.stage(&second_dir, &second).expect("v2");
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
    // Blob points: a process killed mid-put leaves either nothing or one intact file.
    for point in ["store.blob.after_write", "store.blob.after_rename"] {
        let env = Env::new();
        let input = env.scratch("blob-input").join("input.bin");
        fs::write(&input, b"bytes for the killed put").expect("input");
        let killed = run_probe(
            &env.root,
            point,
            &["put", "home", input.to_str().expect("utf-8 path")],
        );
        assert_eq!(killed, Some(SIGKILL), "{point} kills the probe");

        let (store, _) = env.reopen();
        store.recover().expect("recover after the crash");
        let names = blob_names(&env.root);
        assert!(
            names.iter().all(|name| !name.starts_with(".tmp-")),
            "{point}: no temporary file: {names:?}"
        );
        let digest = store
            .blobs
            .put(&b"bytes for the killed put"[..], &options("home", 1 << 20))
            .expect("put again");
        assert_eq!(digest, sha256_hex(b"bytes for the killed put"));
        assert_eq!(
            store
                .blobs
                .get(&digest, "home")
                .expect("one correct outcome"),
            b"bytes for the killed put"
        );
        assert_eq!(
            blob_names(&env.root),
            vec![digest],
            "{point}: exactly one file at the end"
        );
    }

    // Switch points, for promotion and for rollback.
    for point in [
        "store.switch.after_prepare",
        "store.switch.after_replace",
        "store.switch.after_switched",
    ] {
        for operation in ["promote", "rollback"] {
            let env = Env::new();
            let artifact = format!(
                "kill-{}-{}",
                operation,
                point.trim_start_matches("store.switch.")
            );
            let (v1, v2) = stage_pair(&env, &artifact);
            let (before, target) = if operation == "promote" {
                env.store
                    .artifacts
                    .promote(&artifact, &v1)
                    .expect("v1 active");
                (v1.clone(), v2.clone())
            } else {
                env.store
                    .artifacts
                    .promote(&artifact, &v1)
                    .expect("v1 active");
                env.store
                    .artifacts
                    .promote(&artifact, &v2)
                    .expect("v2 active");
                (v2.clone(), v1.clone())
            };
            let killed = run_probe(&env.root, point, &[operation, &artifact, &target]);
            assert_eq!(killed, Some(SIGKILL), "{point} kills the {operation} probe");

            let (store, _) = env.reopen();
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
            let (expected_pointer, expected_text, expected_action) = if applied {
                (
                    target.clone(),
                    if target == v2 {
                        b"two".as_slice()
                    } else {
                        b"one".as_slice()
                    },
                    RecoveryAction::Finalized,
                )
            } else {
                (
                    before.clone(),
                    if before == v2 {
                        b"two".as_slice()
                    } else {
                        b"one".as_slice()
                    },
                    RecoveryAction::Reverted,
                )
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
            let _unused: PathBuf = env.root.clone();
        }
    }
}
