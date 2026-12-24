//! Refused paths: `..`, absolute paths, links, names that differ only by case, device files.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;
use std::os::unix::fs::symlink;

use common::{Env, part, write_candidate};
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, TrustRing};
use harness_store::{ErrorCode, names};

#[test]
fn unsafe_paths_are_refused() {
    let env = Env::new();
    for bad in [
        "../escape.txt",
        "a/../../b.txt",
        "/absolute.txt",
        "back\\slash.txt",
        "a//b.txt",
        "./dot.txt",
        "bell\u{7}.txt",
        // On a screen these are `find.sh`, `readme.sh.md` turned around, and one line that is two.
        "find.sh\u{200b}",
        "readme\u{202e}dm.hs",
        "a\u{2028}b.txt",
        "\u{feff}hook.json",
        "",
    ] {
        let refused = names::safe_relative_path(bad).expect_err(bad);
        assert_eq!(refused.code(), ErrorCode::ArtifactPath, "{bad:?}");
    }
    let scratch = env.scratch("paths-escape");
    let manifest = write_candidate(
        &scratch,
        "tool-x",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &[part("ok.txt", b"fine")],
    );
    let mut evil = manifest.clone();
    evil.files[0].path.0 = "../outside.txt".to_string();
    let refused = env
        .store()
        .artifacts
        .stage(&scratch, &evil)
        .expect_err("the schema refuses ..");
    assert_eq!(refused.code(), ErrorCode::InvalidInput);
    assert!(!env.dir.path().join("outside.txt").exists());

    let twins = write_candidate(
        &env.scratch("paths-case"),
        "tool-x",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &[part("Readme.md", b"one"), part("README.md", b"two")],
    );
    let refused = env
        .store()
        .artifacts
        .stage(&env.scratch("paths-case"), &twins)
        .expect_err("case twins");
    assert_eq!(refused.code(), ErrorCode::ArtifactPath);
    assert!(
        env.store()
            .artifacts
            .versions("tool-x")
            .expect("versions")
            .is_empty()
    );

    let linked = env.scratch("paths-link");
    let outside = env.dir.path().join("secret.txt");
    fs::write(&outside, b"not part of the artifact").expect("outside file");
    let manifest_link = write_candidate(
        &linked,
        "tool-link",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &[part("data.txt", b"x")],
    );
    fs::remove_file(linked.join("data.txt")).expect("remove");
    symlink(&outside, linked.join("data.txt")).expect("link out");
    let refused = env
        .store()
        .artifacts
        .stage(&linked, &manifest_link)
        .expect_err("a link");
    assert_eq!(refused.code(), ErrorCode::ArtifactPath);

    let devices = env.scratch("paths-device");
    let manifest_fifo = write_candidate(
        &devices,
        "tool-fifo",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &[part("data.txt", b"x")],
    );
    fs::remove_file(devices.join("data.txt")).expect("remove");
    nix::unistd::mkfifo(&devices.join("data.txt"), nix::sys::stat::Mode::S_IRWXU).expect("fifo");
    let refused = env
        .store()
        .artifacts
        .stage(&devices, &manifest_fifo)
        .expect_err("a fifo");
    assert_eq!(refused.code(), ErrorCode::ArtifactPath);
}

#[test]
fn a_link_put_into_a_version_is_refused_when_read() {
    let env = Env::new();
    let scratch = env.scratch("paths-version");
    let manifest = write_candidate(
        &scratch,
        "tool-y",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &[part("notes/a.txt", b"stored")],
    );
    let digest = env
        .store()
        .artifacts
        .stage(&scratch, &manifest)
        .expect("stage");
    let version_file = env
        .root
        .join("artifacts/tool-y/versions")
        .join(&digest)
        .join("notes/a.txt");
    fs::remove_file(&version_file).expect("remove the file");
    let outside = env.dir.path().join("elsewhere.txt");
    fs::write(&outside, b"stored").expect("outside");
    symlink(&outside, &version_file).expect("link");
    let refused = env
        .store()
        .artifacts
        .read_file("tool-y", &digest, "notes/a.txt")
        .expect_err("a link");
    assert_eq!(refused.code(), ErrorCode::ArtifactPath);
}
