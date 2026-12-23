//! Human drift: promotion and rollback refuse, the person's file stays, force keeps a copy first.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;
use std::os::unix::fs::PermissionsExt;

use common::{
    Env, exec_part, expected_live_fingerprint, live_dir, part, tree_fingerprint, write_candidate,
};
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, TrustRing};
use harness_store::ErrorCode;

#[test]
fn drift_is_never_overwritten_and_force_keeps_a_copy() {
    let env = Env::new();
    let v1_dir = env.scratch("drift-v1");
    let v1 = write_candidate(
        &v1_dir,
        "tool-d",
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        None,
        &[part("a.txt", b"one"), exec_part("run.sh", b"#!/bin/sh\n")],
    );
    let d1 = env.store().artifacts.stage(&v1_dir, &v1).expect("v1");
    let v2_dir = env.scratch("drift-v2");
    let v2 = write_candidate(
        &v2_dir,
        "tool-d",
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        Some(&d1),
        &[part("a.txt", b"two"), exec_part("run.sh", b"#!/bin/sh\n")],
    );
    let d2 = env.store().artifacts.stage(&v2_dir, &v2).expect("v2");
    env.store()
        .artifacts
        .promote("tool-d", &d1)
        .expect("promote v1");
    env.store()
        .artifacts
        .promote("tool-d", &d2)
        .expect("promote v2");

    let live_file = live_dir(&env.root, "tool-d").join("a.txt");
    fs::write(&live_file, b"EDITED by a person").expect("human edit");
    let report = env.store().artifacts.check_drift("tool-d").expect("drift");
    assert!(report.drifted, "a human edit is drift");
    assert_eq!(report.promoted.as_deref(), Some(d2.as_str()));

    let refused = env
        .store()
        .artifacts
        .promote("tool-d", &d1)
        .expect_err("promotion refused");
    assert_eq!(refused.code(), ErrorCode::HumanDriftDetected);
    let refused = env
        .store()
        .artifacts
        .rollback("tool-d", &d1)
        .expect_err("rollback refused");
    assert_eq!(refused.code(), ErrorCode::HumanDriftDetected);
    assert_eq!(
        fs::read(&live_file).expect("edit"),
        b"EDITED by a person",
        "the person's file is untouched"
    );
    assert_eq!(
        env.store().artifacts.current("tool-d").expect("pointer"),
        Some(d2.clone())
    );

    let copy = env
        .store()
        .artifacts
        .force_overwrite_drift("tool-d")
        .expect("force")
        .expect("a copy was kept");
    assert_eq!(copy.len(), 64);
    let kept = env
        .root
        .join("artifacts/tool-d/drift")
        .join(&copy)
        .join("a.txt");
    assert_eq!(
        fs::read(&kept).expect("kept copy"),
        b"EDITED by a person",
        "the copy is the person's version"
    );
    assert_eq!(
        fs::read(&live_file).expect("live after force"),
        b"two",
        "live is rebuilt from the promoted version"
    );
    assert_eq!(
        tree_fingerprint(&live_dir(&env.root, "tool-d")),
        expected_live_fingerprint(
            &[("a.txt", b"two", false), ("run.sh", b"#!/bin/sh\n", true)],
            &env.dir.path().join("scratch")
        ),
    );

    assert_eq!(
        env.store()
            .artifacts
            .force_overwrite_drift("tool-d")
            .expect("nothing to keep"),
        None
    );
    env.store()
        .artifacts
        .rollback("tool-d", &d1)
        .expect("rollback works after the copy");
    assert_eq!(
        env.store().artifacts.current("tool-d").expect("pointer"),
        Some(d1.clone())
    );
}

#[test]
fn a_changed_mode_counts_as_drift() {
    let env = Env::new();
    let dir = env.scratch("drift-mode");
    let manifest = write_candidate(
        &dir,
        "tool-m",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &[part("a.txt", b"x")],
    );
    let digest = env.store().artifacts.stage(&dir, &manifest).expect("stage");
    env.store()
        .artifacts
        .promote("tool-m", &digest)
        .expect("promote");
    let file = live_dir(&env.root, "tool-m").join("a.txt");
    fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).expect("chmod by the person");
    let report = env.store().artifacts.check_drift("tool-m").expect("drift");
    assert!(report.drifted, "a changed mode is drift: {report:?}");
    let refused = env
        .store()
        .artifacts
        .promote("tool-m", &digest)
        .expect_err("refused");
    assert_eq!(refused.code(), ErrorCode::HumanDriftDetected);
}
