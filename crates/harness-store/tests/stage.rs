//! Staging: immutable version folders named by the digest, manifests that match their files, reads.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;
use std::os::unix::fs::PermissionsExt;

use common::{Env, exec_part, manifest_for, part, spec_digest, write_candidate};
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, TrustRing};
use harness_store::ErrorCode;

#[test]
fn stage_writes_immutable_version_with_sorted_digest() {
    let env = Env::new();
    let scratch = env.scratch("stage-happy");
    let parts = [
        part("b.txt", b"second"),
        part("a/x.md", b"first"),
        exec_part("run.sh", b"#!/bin/sh\necho hi\n"),
    ];
    let manifest = write_candidate(
        &scratch,
        "tool-a",
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        None,
        &parts,
    );
    let digest = env
        .store()
        .artifacts
        .stage(&scratch, &manifest)
        .expect("stage");
    assert_eq!(
        digest,
        spec_digest(&manifest.files),
        "the digest is over the sorted list"
    );
    assert_eq!(digest, manifest.sha256.0);

    let version = env.root.join("artifacts/tool-a/versions").join(&digest);
    let mode = |name: &str| {
        fs::metadata(version.join(name))
            .expect("file")
            .permissions()
            .mode()
            & 0o777
    };
    assert_eq!(mode("b.txt"), 0o444, "a version file is read-only");
    assert_eq!(
        mode("run.sh"),
        0o555,
        "an executable version file is read and execute only"
    );
    assert_eq!(
        fs::read(version.join("a/x.md")).expect("nested file"),
        b"first"
    );

    let again = env
        .store()
        .artifacts
        .stage(&scratch, &manifest)
        .expect("staging the same again");
    assert_eq!(again, digest);
    assert_eq!(
        env.store().artifacts.versions("tool-a").expect("versions"),
        vec![digest.clone()]
    );
    assert_eq!(
        env.store().artifacts.current("tool-a").expect("pointer"),
        None,
        "staging does not promote"
    );

    let mut wrong_digest = manifest.clone();
    wrong_digest.sha256.0 = "0".repeat(64);
    let refused = env
        .store()
        .artifacts
        .stage(&scratch, &wrong_digest)
        .expect_err("digest does not match");
    assert_eq!(refused.code(), ErrorCode::ManifestMismatch);

    let mut changed = manifest.clone();
    changed.files[0].sha256.0 = "1".repeat(64);
    let refused = env
        .store()
        .artifacts
        .stage(&scratch, &changed)
        .expect_err("bytes differ from the list");
    assert_eq!(refused.code(), ErrorCode::ManifestMismatch);

    fs::write(scratch.join("extra.txt"), b"not listed").expect("extra");
    let refused = env
        .store()
        .artifacts
        .stage(&scratch, &manifest)
        .expect_err("an extra file");
    assert_eq!(refused.code(), ErrorCode::ManifestMismatch);
    fs::remove_file(scratch.join("extra.txt")).expect("cleanup");

    fs::remove_file(scratch.join("b.txt")).expect("remove a listed file");
    let refused = env
        .store()
        .artifacts
        .stage(&scratch, &manifest)
        .expect_err("a listed file is missing");
    assert_eq!(refused.code(), ErrorCode::ManifestMismatch);
}

#[test]
fn list_get_manifest_and_read_files() {
    let env = Env::new();
    let first_dir = env.scratch("list-v1");
    let first = write_candidate(
        &first_dir,
        "skill-one",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &[part("SKILL.md", b"# one"), part("refs/notes.md", b"notes")],
    );
    let v1 = env.store().artifacts.stage(&first_dir, &first).expect("v1");
    let second_dir = env.scratch("list-v2");
    let second = write_candidate(
        &second_dir,
        "skill-one",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        Some(&v1),
        &[part("SKILL.md", b"# two")],
    );
    let v2 = env
        .store()
        .artifacts
        .stage(&second_dir, &second)
        .expect("v2");

    assert!(
        env.store()
            .artifacts
            .list()
            .expect("list")
            .contains(&"skill-one".to_string())
    );
    let mut expected = vec![v1.clone(), v2.clone()];
    expected.sort();
    assert_eq!(
        env.store()
            .artifacts
            .versions("skill-one")
            .expect("versions"),
        expected
    );

    let back = env
        .store()
        .artifacts
        .get_manifest("skill-one", &v1)
        .expect("manifest");
    assert_eq!(back.sha256.0, v1);
    assert_eq!(back.previous_sha256, None);
    assert_eq!(
        env.store()
            .artifacts
            .get_manifest("skill-one", &v2)
            .expect("v2")
            .previous_sha256
            .map(|d| d.0),
        Some(v1.clone())
    );

    assert_eq!(
        env.store()
            .artifacts
            .read_file("skill-one", &v1, "refs/notes.md")
            .expect("file"),
        b"notes"
    );
    let missing = env
        .store()
        .artifacts
        .read_file("skill-one", &v1, "absent.md")
        .expect_err("no such file");
    assert_eq!(missing.code(), ErrorCode::NotFound);
    let refused = env
        .store()
        .artifacts
        .get_manifest("skill-one", "xyz")
        .expect_err("bad digest");
    assert_eq!(refused.code(), ErrorCode::InvalidInput);
    let refused = env
        .store()
        .artifacts
        .get_manifest("../escape", &v1)
        .expect_err("bad ID");
    assert_eq!(refused.code(), ErrorCode::InvalidInput);

    let version_file = env
        .root
        .join("artifacts/skill-one/versions")
        .join(&v1)
        .join("SKILL.md");
    fs::set_permissions(&version_file, fs::Permissions::from_mode(0o644))
        .expect("writable for the test");
    fs::write(&version_file, b"# changed").expect("tamper");
    let damaged = env
        .store()
        .artifacts
        .read_file("skill-one", &v1, "SKILL.md")
        .expect_err("changed file");
    assert_eq!(damaged.code(), ErrorCode::ArtifactCorrupt);

    let fake = manifest_for(
        "skill-one",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &first.files,
    );
    assert_eq!(spec_digest(&fake.files), v1);
}

/// A crash can leave the version without its manifest. The same stage completes it. A manifest that somebody damaged is
/// named, not covered by a success: nothing could be promoted from it.
#[test]
fn staging_again_completes_a_version_without_a_manifest_and_names_a_damaged_one() {
    let env = Env::new();
    let scratch = env.scratch("stage-again");
    let manifest = write_candidate(
        &scratch,
        "tool-a",
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        None,
        &[part("SKILL.md", "Δεξιότητα".as_bytes())],
    );
    let artifacts = &env.store().artifacts;
    let digest = artifacts.stage(&scratch, &manifest).expect("stage");
    let file = env
        .root
        .join("artifacts/tool-a/manifests")
        .join(format!("{digest}.json"));
    fs::remove_file(&file).expect("the manifest is removed");
    assert_eq!(artifacts.stage(&scratch, &manifest).expect("again"), digest);
    assert_eq!(
        artifacts.get_manifest("tool-a", &digest).expect("manifest"),
        manifest
    );
    fs::remove_file(&file).expect("the manifest is removed");
    fs::write(&file, "{}").expect("a damaged manifest");
    let refused = artifacts.stage(&scratch, &manifest).unwrap_err();
    assert_eq!(refused.code(), ErrorCode::ArtifactCorrupt);
    assert_eq!(fs::read(&file).expect("the file"), b"{}");
}

/// The contract allows a path of 4,096 characters, and a disk allows less. The limit is met before anything is
/// written, for the longest path that the store makes of the name: the one inside the version folder.
#[test]
fn a_path_that_the_disk_cannot_hold_is_refused_before_anything_is_written() {
    let env = Env::new();
    let limit = usize::try_from(nix::libc::PATH_MAX).expect("a limit") - 1;
    let version = env
        .root
        .join("artifacts/tool-a/versions")
        .join("0".repeat(64));
    let room = limit - version.as_os_str().len() - 1;
    let path_of = |length: usize| {
        let folders = "φ".repeat(30) + "/";
        let count = (length - 20) / folders.len();
        let start = folders.repeat(count);
        format!("{start}{}", "x".repeat(length - start.len()))
    };
    let stage = |length: usize| {
        let scratch = env.root.parent().expect("a parent").join("c");
        let path = path_of(length);
        assert_eq!(path.len(), length);
        let manifest = write_candidate(
            &scratch,
            "tool-a",
            ArtifactKind::Skill,
            TrustRing::Ring2b,
            None,
            &[part(&path, b"x")],
        );
        let staged = env.store().artifacts.stage(&scratch, &manifest);
        fs::remove_dir_all(&scratch).expect("the candidate is removed");
        staged
    };
    let refused = stage(room + 1).unwrap_err();
    assert_eq!(refused.code(), ErrorCode::ArtifactPath);
    assert!(!env.root.join("artifacts/tool-a").exists());
    let digest = stage(room).expect("the longest path that fits");
    let versions = env.store().artifacts.versions("tool-a").expect("versions");
    assert_eq!(versions, vec![digest]);
}
