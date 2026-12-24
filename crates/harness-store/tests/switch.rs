//! Promote and rollback: journal steps, bytes and modes after rollback, two threads on one artifact.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;
use std::sync::Arc;
use std::thread;

use common::{
    Env, exec_part, expected_live_fingerprint, live_dir, part, tree_fingerprint, write_candidate,
};
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, TrustRing};
use harness_store::ErrorCode;

const V1_FILES: [(&str, &[u8], bool); 2] = [
    ("a.txt", b"one", false),
    ("run.sh", b"#!/bin/sh\necho one\n", true),
];
const V2_FILES: [(&str, &[u8], bool); 2] = [
    ("a.txt", b"two", false),
    ("run.sh", b"#!/bin/sh\necho two\n", true),
];

fn stage_pair(env: &Env, artifact: &str) -> (String, String) {
    let first_dir = env.scratch(&format!("{artifact}-v1"));
    let first = write_candidate(
        &first_dir,
        artifact,
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        None,
        &[
            part("a.txt", b"one"),
            exec_part("run.sh", b"#!/bin/sh\necho one\n"),
        ],
    );
    let v1 = env.store().artifacts.stage(&first_dir, &first).expect("v1");
    let second_dir = env.scratch(&format!("{artifact}-v2"));
    let second = write_candidate(
        &second_dir,
        artifact,
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        Some(&v1),
        &[
            part("a.txt", b"two"),
            exec_part("run.sh", b"#!/bin/sh\necho two\n"),
        ],
    );
    let v2 = env
        .store()
        .artifacts
        .stage(&second_dir, &second)
        .expect("v2");
    (v1, v2)
}

fn journal_states(env: &Env) -> Vec<String> {
    fs::read_to_string(env.journal_path())
        .expect("journal file")
        .lines()
        .filter_map(|line| {
            let value: serde_json::Value = serde_json::from_str(line).ok()?;
            value.get("state")?.as_str().map(str::to_string)
        })
        .collect()
}

#[test]
fn promote_and_rollback_are_journaled_and_restore_bytes_and_modes() {
    let env = Env::new();
    let (v1, v2) = stage_pair(&env, "tool-a");
    let fp1 = expected_live_fingerprint(&V1_FILES, &env.dir.path().join("scratch"));
    let fp2 = expected_live_fingerprint(&V2_FILES, &env.dir.path().join("scratch"));

    let first = env
        .store()
        .artifacts
        .promote("tool-a", &v1)
        .expect("promote v1");
    assert_eq!(first.previous, None);
    assert_eq!(first.current, v1);
    assert!(first.journal_id.is_some());
    assert_eq!(
        env.store().artifacts.current("tool-a").expect("pointer"),
        Some(v1.clone())
    );
    assert_eq!(
        tree_fingerprint(&live_dir(&env.root, "tool-a")),
        fp1,
        "live holds v1 exactly"
    );

    let second = env
        .store()
        .artifacts
        .promote("tool-a", &v2)
        .expect("promote v2");
    assert_eq!(second.previous, Some(v1.clone()));
    assert_eq!(
        tree_fingerprint(&live_dir(&env.root, "tool-a")),
        fp2,
        "live holds v2 exactly"
    );

    let again = env
        .store()
        .artifacts
        .promote("tool-a", &v2)
        .expect("promoting the active version");
    assert_eq!(
        again.journal_id, None,
        "nothing changes when the target is already active"
    );

    let back = env
        .store()
        .artifacts
        .rollback("tool-a", &v1)
        .expect("rollback to v1");
    assert_eq!(back.promoted_sha256.0, v2);
    assert_eq!(back.live_sha256.0, v2);
    assert_eq!(back.error_code, None);
    assert_eq!(
        tree_fingerprint(&live_dir(&env.root, "tool-a")),
        fp1,
        "after rollback the bytes and the permissions of v1 are back, byte for byte"
    );
    assert_eq!(
        env.store().artifacts.current("tool-a").expect("pointer"),
        Some(v1.clone())
    );

    let states = journal_states(&env);
    for state in ["prepared", "switched", "finalized"] {
        assert_eq!(
            states.iter().filter(|item| item.as_str() == state).count(),
            3,
            "three switches, each {state}"
        );
    }
    let drift = env.store().artifacts.check_drift("tool-a").expect("drift");
    assert!(!drift.drifted, "no open row and no drift: {drift:?}");
}

#[test]
fn two_threads_promoting_one_artifact_are_serialized() {
    for round in 0..5 {
        let mut env = Env::new();
        let artifact = format!("tool-race-{round}");
        let (v1, v2) = stage_pair(&env, &artifact);
        let store = Arc::new(env.take_store());
        let left = {
            let store = Arc::clone(&store);
            let artifact = artifact.clone();
            let target = v1.clone();
            thread::spawn(move || store.artifacts.promote(&artifact, &target).map(|_| ()))
        };
        let right = {
            let store = Arc::clone(&store);
            let artifact = artifact.clone();
            let target = v2.clone();
            thread::spawn(move || store.artifacts.promote(&artifact, &target).map(|_| ()))
        };
        left.join().expect("thread").expect("promote v1 finishes");
        right.join().expect("thread").expect("promote v2 finishes");

        let current = store
            .artifacts
            .current(&artifact)
            .expect("pointer")
            .expect("a version is active");
        assert!(current == v1 || current == v2);
        let expected = if current == v1 { V1_FILES } else { V2_FILES };
        let fp = expected_live_fingerprint(&expected, &env.dir.path().join("scratch"));
        assert_eq!(
            tree_fingerprint(&live_dir(&env.root, &artifact)),
            fp,
            "live matches the pointer"
        );
        let drift = store.artifacts.check_drift(&artifact).expect("drift");
        assert!(!drift.drifted);
        assert!(
            !env.root
                .join("artifacts")
                .join(&artifact)
                .join("live.next-")
                .exists()
        );
        let leftovers: Vec<String> = fs::read_dir(env.root.join("artifacts").join(&artifact))
            .expect("folder")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .filter(|name| name.starts_with("live.") || name.starts_with(".tmp-"))
            .collect();
        assert!(leftovers.is_empty(), "no leftovers: {leftovers:?}");
    }
}

#[test]
fn a_rollback_with_nothing_promoted_is_refused_and_promotes_nothing() {
    let env = Env::new();
    let (v1, _v2) = stage_pair(&env, "tool-a");
    // A rollback needs a promoted version to move from. Before the check, the switch promoted `v1` and then
    // refused with the same code, which left the artifact live with an error answer.
    let refused = env
        .store()
        .artifacts
        .rollback("tool-a", &v1)
        .expect_err("nothing is promoted, so the rollback is refused");
    assert_eq!(refused.code(), ErrorCode::InvalidTransition);
    assert_eq!(
        env.store()
            .artifacts
            .current("tool-a")
            .expect("the pointer"),
        None,
        "no version was promoted"
    );
    assert!(!live_dir(&env.root, "tool-a").exists(), "nothing went live");
}

#[test]
fn a_part_that_was_not_there_before_goes_away_and_keeps_its_versions() {
    let env = Env::new();
    let (v1, v2) = stage_pair(&env, "tool-a");
    let artifacts = &env.store().artifacts;
    let early = artifacts.withdraw("tool-a").expect_err("nothing is there");
    assert_eq!(early.code(), ErrorCode::InvalidTransition);
    artifacts.promote("tool-a", &v1).expect("v1");
    assert_eq!(artifacts.withdraw("tool-a").expect("gone"), v1);
    assert_eq!(artifacts.current("tool-a").expect("the pointer"), None);
    assert!(!live_dir(&env.root, "tool-a").exists());
    assert!(!artifacts.check_drift("tool-a").expect("drift").drifted);
    let mut versions = vec![v1.clone(), v2.clone()];
    versions.sort();
    assert_eq!(artifacts.versions("tool-a").expect("versions"), versions);
    let steps = journal_states(&env);
    assert_eq!(
        steps[steps.len() - 3..],
        ["prepared", "switched", "finalized"]
    );
    artifacts.promote("tool-a", &v2).expect("it can come back");
    assert!(live_dir(&env.root, "tool-a").exists());
}

#[test]
fn a_file_of_a_person_is_not_taken_away_with_the_part() {
    let env = Env::new();
    let (v1, _) = stage_pair(&env, "tool-a");
    let artifacts = &env.store().artifacts;
    artifacts.promote("tool-a", &v1).expect("v1");
    let file = live_dir(&env.root, "tool-a").join("a.txt");
    fs::write(&file, "δικό μου").expect("a person writes");
    let refused = artifacts.withdraw("tool-a").expect_err("refused");
    assert_eq!(refused.code(), ErrorCode::HumanDriftDetected);
    assert_eq!(fs::read_to_string(&file).expect("still there"), "δικό μου");
    assert_eq!(artifacts.current("tool-a").expect("the pointer"), Some(v1));
}

#[test]
fn the_row_of_a_switch_names_the_change_that_brought_it() {
    let env = Env::new();
    let (v1, v2) = stage_pair(&env, "tool-a");
    let artifacts = &env.store().artifacts;
    assert_eq!(
        artifacts.check_change("tool-a", Some(&v1)).expect("it may"),
        None
    );
    let candidate = |digest: &str| {
        let rows = fs::read_to_string(env.journal_path()).expect("journal file");
        let rows = rows
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok());
        let mut rows = rows.filter(|row: &serde_json::Value| row["new_sha256"] == digest);
        rows.next().expect("its row")["candidate_id"].clone()
    };
    artifacts
        .promote_for("tool-a", &v1, Some("cand-1"))
        .expect("v1");
    assert_eq!(candidate(&v1), "cand-1");
    artifacts.promote("tool-a", &v2).expect("v2");
    assert!(candidate(&v2).is_null());
    assert_eq!(
        artifacts.check_change("tool-a", None).expect("it may go"),
        Some(v2),
        "and asking has changed nothing"
    );
}
