//! Refused paths: `..`, absolute paths, links, names that differ only by case, device files.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;
use std::os::unix::fs::symlink;

use common::{Env, part, tree_fingerprint, write_candidate};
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

/// Whoever puts a link in the place of a folder of the store must not get anything written, moved or removed where it leads.
#[test]
fn a_link_in_the_place_of_a_folder_of_the_store_is_not_followed() {
    for folder in ["", "versions", "manifests", "drift"] {
        let mut env = Env::new();
        let stage = |env: &Env, words: &str, before: Option<String>| {
            let scratch = env.scratch(words);
            let files = [part("notes/a.txt", words.as_bytes())];
            let (kind, ring) = (ArtifactKind::Skill, TrustRing::Ring2a);
            let manifest =
                write_candidate(&scratch, "tool-y", kind, ring, before.as_deref(), &files);
            env.store().artifacts.stage(&scratch, &manifest)
        };
        let one = stage(&env, "one", None).expect("stage");
        let two = stage(&env, "two", Some(one.clone())).expect("stage");
        env.store().artifacts.promote("tool-y", &one).expect("live");
        let inside = env.root.join("artifacts/tool-y").join(folder);
        let outside = env.dir.path().join("mine");
        if inside.exists() {
            fs::rename(&inside, &outside).expect("move");
        } else {
            fs::create_dir(&outside).expect("a folder");
        }
        symlink(&outside, inside.components().as_path()).expect("link");
        let before = tree_fingerprint(&outside);
        let artifacts = &env.store().artifacts;
        let refused = [
            artifacts.promote("tool-y", &two).map(drop),
            artifacts.rollback("tool-y", &one).map(drop),
            artifacts.withdraw("tool-y").map(drop),
            artifacts.archive("tool-y").map(drop),
            artifacts.remove_version("tool-y", &two),
            stage(&env, "three", Some(one.clone())).map(drop),
        ];
        for (number, answer) in refused.into_iter().enumerate() {
            let code = answer.map_err(|error| error.code());
            assert_eq!(
                code,
                Err(ErrorCode::ArtifactPath),
                "{folder:?}, act {number}"
            );
        }
        env.reopen();
        env.store().artifacts.recover().expect("the next start");
        assert_eq!(tree_fingerprint(&outside), before, "{folder:?}");
    }
}
