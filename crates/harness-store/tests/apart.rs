//! Two names that are one name for the store, on a disk that keeps them apart: `ß.md` and `ss.md`. A version from before the store took them for
//! one (M1.1-R51) can hold both, and it keeps every way in and out. A new version with both is refused.
#![cfg(target_os = "macos")]
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs::{self, Permissions};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use common::{Part, artifact_dir, live_dir, names_below, part, write_candidate};
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, TrustRing};
use harness_store::{ErrorCode, FixedClock};

const ID: &str = "tool-apart";
const PAIR: [&str; 2] = ["ss.md", "ß.md"];

/// A small disk of this test that knows capitals, as the usual one of a Mac does not. It is away again at the end, also when the test fails.
struct Disk(PathBuf);

impl Disk {
    fn mounted_at(place: PathBuf, image: &Path) -> Self {
        let hdiutil = |words: &[&str], file: &Path| {
            let mut command = Command::new("/usr/bin/hdiutil");
            let done = command.args(words).arg(file).status();
            assert!(done.unwrap().success());
        };
        let kind = ["-fs", "Case-sensitive APFS"];
        hdiutil(
            &[&["create", "-quiet", "-size", "20m"], &kind[..]].concat(),
            image,
        );
        let point = place.to_str().unwrap().to_owned();
        let quiet = ["attach", "-quiet", "-nobrowse", "-noautoopen"];
        hdiutil(&[&quiet[..], &["-mountpoint", &point]].concat(), image);
        Self(place)
    }
}

impl Drop for Disk {
    fn drop(&mut self) {
        let mut command = Command::new("/usr/bin/hdiutil");
        let words = ["detach", "-quiet", "-force"];
        // intentionally ignored: the assertion of the test says more.
        let _ = command.args(words).arg(&self.0).status();
    }
}

#[test]
fn an_old_version_with_a_pair_of_names_goes_in_back_and_away_and_no_new_one_comes_in() {
    let folder = tempfile::tempdir().unwrap();
    let base = folder.path().canonicalize().unwrap();
    fs::create_dir(base.join("disk")).unwrap();
    let disk = Disk::mounted_at(base.join("disk"), &base.join("image.dmg"));
    let root = disk.0.join("store");
    let opened = common::open_at(&root, Arc::new(FixedClock::new(1_767_225_600))).unwrap();
    let store = &opened.store.artifacts;
    let candidate = |name: &str, before: Option<&str>, parts: &[Part<'_>]| {
        let dir = disk.0.join(name);
        let (kind, ring) = (ArtifactKind::Skill, TrustRing::Ring2b);
        let manifest = write_candidate(&dir, ID, kind, ring, before, parts);
        (dir, manifest)
    };

    let [plain, sharp] = PAIR;
    let both = [part(plain, b"one"), part(sharp, b"two")];
    let (dir, manifest) = candidate("pair", None, &both);
    assert_eq!(names_below(&dir), PAIR, "this disk keeps them apart");
    let refused = store.stage(&dir, &manifest).expect_err("a new pair");
    assert_eq!(refused.code(), ErrorCode::ArtifactPath);
    assert!(refused.message().contains("two names"), "{refused}");
    // A pair of which only one is named does not come in behind it.
    let one = common::manifest_for(
        ID,
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        None,
        &manifest.files[..1],
    );
    let refused = store.stage(&dir, &one).expect_err("half of a pair");
    assert_eq!(refused.code(), ErrorCode::ManifestMismatch);

    // The older store has written it down like this.
    let old = manifest.sha256.0.as_str();
    let version = artifact_dir(&root, ID).join("versions").join(old);
    let manifests = artifact_dir(&root, ID).join("manifests");
    fs::create_dir_all(&manifests).unwrap();
    fs::create_dir_all(version.parent().unwrap()).unwrap();
    fs::rename(&dir, &version).unwrap();
    for name in PAIR {
        fs::set_permissions(version.join(name), Permissions::from_mode(0o444)).unwrap();
    }
    let text = common::canonical(&serde_json::to_value(&manifest).unwrap());
    fs::write(manifests.join(format!("{old}.json")), text).unwrap();

    // In, on to a new one, back, and away. Each time the live folder has all of its files, and nobody has edited it.
    let (dir, next) = candidate("next", Some(old), &[part("a.md", b"three")]);
    let new = store.stage(&dir, &next).unwrap();
    let live = live_dir(&root, ID);
    store.promote(ID, old).expect("in");
    assert_eq!(names_below(&live), PAIR);
    assert!(!store.check_drift(ID).unwrap().drifted);
    store.promote(ID, &new).expect("on to the new one");
    assert_eq!(names_below(&live), ["a.md"]);
    store.rollback(ID, old).expect("back");
    assert_eq!(names_below(&live), PAIR);
    assert!(!store.check_drift(ID).unwrap().drifted);
    assert_eq!(store.withdraw(ID).expect("away"), old);
    assert!(!live.exists());

    // A person writes the second one of a pair beside the file of a version. That is an edit, and the copy of it has both.
    store.promote(ID, &new).unwrap();
    fs::write(live.join("A.md"), "of a person").unwrap();
    fs::set_permissions(live.join("A.md"), Permissions::from_mode(0o644)).unwrap();
    assert!(store.check_drift(ID).unwrap().drifted);
    let refused = store.withdraw(ID).expect_err("somebody has edited it");
    assert_eq!(refused.code(), ErrorCode::HumanDriftDetected);
    let kept = store.force_overwrite_drift(ID).unwrap().expect("a copy");
    let copy = artifact_dir(&root, ID).join("drift").join(kept);
    assert_eq!(names_below(&copy), ["A.md", "a.md"]);
    let words = fs::read_to_string(copy.join("A.md")).unwrap();
    assert_eq!(words, "of a person");
    assert_eq!(names_below(&live), ["a.md"]);
}
