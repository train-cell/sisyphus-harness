//! Archive and restore keep the bytes; a version named by a pointer, an open row or a later manifest stays.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::{Env, artifact_dir, exec_part, part, tree_fingerprint, write_candidate};
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, TrustRing};
use harness_store::ErrorCode;

#[test]
fn archive_and_restore_are_byte_for_byte_and_versions_stay() {
    let env = Env::new();
    let v1_dir = env.scratch("arc-1");
    let v1_manifest = write_candidate(
        &v1_dir,
        "arc-tool",
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        None,
        &[part("a.txt", b"one"), exec_part("run.sh", b"#!/bin/sh\n")],
    );
    let v1 = env
        .store()
        .artifacts
        .stage(&v1_dir, &v1_manifest)
        .expect("v1");
    let v2_dir = env.scratch("arc-2");
    let v2_manifest = write_candidate(
        &v2_dir,
        "arc-tool",
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        Some(&v1),
        &[part("a.txt", b"two"), exec_part("run.sh", b"#!/bin/sh\n")],
    );
    let v2 = env
        .store()
        .artifacts
        .stage(&v2_dir, &v2_manifest)
        .expect("v2");
    env.store()
        .artifacts
        .promote("arc-tool", &v1)
        .expect("promote v1");

    let before = tree_fingerprint(&artifact_dir(&env.root, "arc-tool"));
    let digest = env.store().artifacts.archive("arc-tool").expect("archive");
    assert_eq!(digest.len(), 64);
    assert!(
        !artifact_dir(&env.root, "arc-tool").exists(),
        "the active folder is gone"
    );
    assert!(
        env.root.join("archives/arc-tool").is_dir(),
        "the archive holds it"
    );
    assert!(
        !env.store()
            .artifacts
            .list()
            .expect("list")
            .contains(&"arc-tool".to_string())
    );

    env.store().artifacts.restore("arc-tool").expect("restore");
    assert_eq!(
        tree_fingerprint(&artifact_dir(&env.root, "arc-tool")),
        before,
        "restored byte for byte, with the same modes"
    );
    assert_eq!(
        env.store().artifacts.current("arc-tool").expect("pointer"),
        Some(v1.clone())
    );
    let refused = env
        .store()
        .artifacts
        .restore("arc-tool")
        .expect_err("not archived now");
    assert_eq!(refused.code(), ErrorCode::InvalidTransition);

    let current = env
        .store()
        .artifacts
        .remove_version("arc-tool", &v1)
        .expect_err("the current version");
    assert_eq!(current.code(), ErrorCode::InvalidTransition);

    env.store()
        .artifacts
        .promote("arc-tool", &v2)
        .expect("promote v2");
    let named = env
        .store()
        .artifacts
        .remove_version("arc-tool", &v1)
        .expect_err("v2 names v1 as previous");
    assert_eq!(named.code(), ErrorCode::InvalidTransition);
    let active = env
        .store()
        .artifacts
        .remove_version("arc-tool", &v2)
        .expect_err("v2 is current");
    assert_eq!(active.code(), ErrorCode::InvalidTransition);

    let loose_dir = env.scratch("arc-loose");
    let loose = write_candidate(
        &loose_dir,
        "arc-tool",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &[part("loose.txt", b"not referenced")],
    );
    let loose_digest = env
        .store()
        .artifacts
        .stage(&loose_dir, &loose)
        .expect("loose version");
    env.store()
        .artifacts
        .remove_version("arc-tool", &loose_digest)
        .expect("an unreferenced version goes");
    assert!(
        !env.store()
            .artifacts
            .versions("arc-tool")
            .expect("versions")
            .contains(&loose_digest)
    );
}

#[test]
fn an_open_switch_blocks_archive() {
    let env = Env::new();
    let dir = env.scratch("arc-open");
    let manifest = write_candidate(
        &dir,
        "arc-open",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &[part("a.txt", b"x")],
    );
    let digest = env.store().artifacts.stage(&dir, &manifest).expect("stage");
    env.store()
        .artifacts
        .promote("arc-open", &digest)
        .expect("promote");
    let row = harness_protocol::contracts_generated::artifact_generated::PromotionJournal {
        journal_id: harness_protocol::contracts_generated::rpc_generated::Id(
            "open-row-1".to_string(),
        ),
        artifact_id: harness_protocol::contracts_generated::rpc_generated::Id(
            "arc-open".to_string(),
        ),
        candidate_id: None,
        old_sha256: Some(
            harness_protocol::contracts_generated::rpc_generated::Sha256(digest.clone()),
        ),
        new_sha256: harness_protocol::contracts_generated::rpc_generated::Sha256(digest.clone()),
        state: harness_protocol::contracts_generated::artifact_generated::PromotionState::Prepared,
        updated_at: harness_protocol::contracts_generated::rpc_generated::UtcTime(
            "2026-01-01T00:00:00Z".to_string(),
        ),
    };
    use harness_store::ports::Journal;
    env.journal.prepare(&row).expect("row");
    let refused = env
        .store()
        .artifacts
        .archive("arc-open")
        .expect_err("open switch");
    assert_eq!(refused.code(), ErrorCode::ReconcileRequired);
}

/// Lists the archived organs: an organ that was archived is listed, one that was not archived is not.
#[test]
fn archived_lists_the_archived_organs_only() {
    let env = Env::new();
    let staged = env.scratch("organ-listed");
    let manifest = write_candidate(
        &staged,
        "organ-listed",
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        None,
        &[part("a.txt", b"one")],
    );
    env.store()
        .artifacts
        .stage(&staged, &manifest)
        .expect("stage");
    let other = env.scratch("organ-other");
    let other_manifest = write_candidate(
        &other,
        "organ-other",
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        None,
        &[part("b.txt", b"two")],
    );
    env.store()
        .artifacts
        .stage(&other, &other_manifest)
        .expect("stage");
    assert!(env.store().artifacts.archived().expect("list").is_empty());
    env.store()
        .artifacts
        .archive("organ-listed")
        .expect("archive");
    assert_eq!(
        env.store().artifacts.archived().expect("list"),
        vec!["organ-listed".to_string()]
    );
}

/// Appendix C, `POST /api/v1/organs/:id/{enable,disable}`. What the owner turned off is an archived organ that only `enable` brings back.
#[test]
fn what_is_turned_off_stays_off_until_it_is_turned_on() {
    let env = Env::new();
    let candidate = |name: &str, text: &[u8]| {
        let folder = env.scratch(name);
        let files = [part("a.txt", text), exec_part("run.sh", b"#!/bin/sh\n")];
        let ring = TrustRing::Ring2b;
        let manifest = write_candidate(&folder, "tool", ArtifactKind::Skill, ring, None, &files);
        (folder, manifest)
    };
    let store = env.store();
    let artifacts = &store.artifacts;
    let (folder, manifest) = candidate("one", "ένα".as_bytes());
    let version = artifacts.stage(&folder, &manifest).expect("stage");
    artifacts.promote("tool", &version).expect("promote");
    let before = tree_fingerprint(&artifact_dir(&env.root, "tool"));

    let digest = artifacts.disable("tool").expect("off");
    assert_eq!(artifacts.archived().expect("list"), ["tool"]);
    assert!(artifacts.is_off("tool").expect("off"));
    assert_eq!(artifacts.disable("tool").expect("off already"), digest);

    // No other way back: neither a restore nor a new version.
    let refused =
        |answer: Result<String, harness_store::StoreError>| answer.expect_err("off").code();
    assert_eq!(
        refused(artifacts.restore("tool").map(|()| String::new())),
        ErrorCode::InvalidTransition
    );
    assert_eq!(
        refused(artifacts.check_restore("tool").map(|()| String::new())),
        ErrorCode::InvalidTransition
    );
    let (folder, manifest) = candidate("two", b"two");
    assert_eq!(
        refused(artifacts.stage(&folder, &manifest)),
        ErrorCode::InvalidTransition
    );
    assert_eq!(
        refused(artifacts.promote("tool", &version).map(|_| String::new())),
        ErrorCode::NotFound
    );

    artifacts.check_enable("tool").expect("may be turned on");
    artifacts.enable("tool").expect("on");
    assert_eq!(
        tree_fingerprint(&artifact_dir(&env.root, "tool")),
        before,
        "the same bytes"
    );
    assert_eq!(artifacts.current("tool").expect("pointer"), Some(version));
    assert!(!artifacts.is_off("tool").expect("on"));
    assert_eq!(
        artifacts.enable("tool").expect_err("it is on").code(),
        ErrorCode::InvalidTransition
    );

    // One that was only put away is restored, and the owner may turn it off where it is.
    let digest = artifacts.archive("tool").expect("archive");
    assert_eq!(
        artifacts.enable("tool").expect_err("never off").code(),
        ErrorCode::InvalidTransition
    );
    assert_eq!(artifacts.disable("tool").expect("off"), digest);
    artifacts.enable("tool").expect("on");
    assert_eq!(
        artifacts.disable("nobody").expect_err("no such one").code(),
        ErrorCode::NotFound
    );
    assert_eq!(
        artifacts.enable("nobody").expect_err("no such one").code(),
        ErrorCode::NotFound
    );
}

#[test]
fn a_damaged_organ_is_not_turned_on() {
    let env = Env::new();
    let folder = env.scratch("one");
    let files = [part("a.txt", b"one")];
    let ring = TrustRing::Ring2b;
    let manifest = write_candidate(&folder, "tool", ArtifactKind::Skill, ring, None, &files);
    let artifacts = &env.store().artifacts;
    artifacts.stage(&folder, &manifest).expect("stage");
    artifacts.disable("tool").expect("off");
    std::fs::write(env.root.join("archives/tool/more.txt"), b"x").expect("a file more");
    let refused = artifacts.enable("tool").expect_err("not the same bytes");
    assert_eq!(refused.code(), ErrorCode::ArtifactCorrupt);
    assert!(artifacts.is_off("tool").expect("still off"));
}

/// The inventory of an archive lies beside the archived folders, so its name must be one that no artifact can have.
#[test]
fn the_inventory_of_one_archive_never_takes_the_place_of_another_artifact() {
    let env = Env::new();
    for id in ["twin.inventory.json", ".inventory-twin.json", "twin"] {
        let folder = env.scratch("candidate");
        let manifest = write_candidate(
            &folder,
            id,
            ArtifactKind::Skill,
            TrustRing::Ring2b,
            None,
            &[part("a.txt", id.as_bytes())],
        );
        let staged = env.store().artifacts.stage(&folder, &manifest);
        assert_eq!(staged.is_ok(), !id.starts_with('.'), "{id}: {staged:?}");
        std::fs::remove_dir_all(&folder).expect("the candidate goes");
    }
    let artifacts = &env.store().artifacts;
    for id in ["twin.inventory.json", "twin"] {
        artifacts.archive(id).expect("archive");
    }
    assert_eq!(
        artifacts.archived().expect("list"),
        ["twin", "twin.inventory.json"]
    );
    for id in ["twin", "twin.inventory.json"] {
        artifacts.restore(id).expect("restore");
    }
}
