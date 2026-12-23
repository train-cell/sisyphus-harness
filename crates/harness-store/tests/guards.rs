//! Refusals that protect what is stored: each test fails when its guard is taken out of the code. What is refused stays
//! as it was.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::{
    Env, artifact_dir, live_dir, options, part, tree_fingerprint, utc_at, write_candidate,
};
use harness_protocol::contracts_generated::artifact_generated::{
    ArtifactKind, PromotionJournal, PromotionState, TrustRing,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, Sha256};
use harness_store::ErrorCode;
use harness_store::StoreError;
use harness_store::ports::Journal;
use std::fmt::Debug;
use std::fs;
use std::io::Cursor;

/// Stages one version of an artifact with one Greek file and returns its digest.
fn stage(env: &Env, id: &str, text: &str, previous: Option<&str>) -> String {
    let folder = env.scratch(&format!("{id}-{}", text.len()));
    let parts = [part("οδηγός/αρχή.md", text.as_bytes())];
    let manifest = write_candidate(
        &folder,
        id,
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        previous,
        &parts,
    );
    env.store()
        .artifacts
        .stage(&folder, &manifest)
        .expect("a version")
}

fn code<T: Debug>(result: Result<T, StoreError>) -> ErrorCode {
    result.expect_err("a refusal").code()
}

/// Leaves a switch of the artifact open, as a crash does.
fn open_row(env: &Env, id: &str, old: &str, new: &str) {
    let row = PromotionJournal {
        journal_id: Id("open-row".into()),
        artifact_id: Id(id.into()),
        candidate_id: None,
        old_sha256: Some(Sha256(old.into())),
        new_sha256: Sha256(new.into()),
        state: PromotionState::Prepared,
        updated_at: utc_at(1_767_225_600),
    };
    env.journal.prepare(&row).expect("a row");
}

#[test]
fn an_artifact_that_is_not_there_is_not_archived_restored_or_cut() {
    let env = Env::new();
    let store = &env.store().artifacts;
    assert_eq!(code(store.archive("nobody")), ErrorCode::NotFound);
    assert_eq!(
        code(store.planned_archive_digest("nobody")),
        ErrorCode::NotFound
    );
    assert_eq!(code(store.restore("nobody")), ErrorCode::NotFound);
    stage(&env, "skill-a", "πρώτο", None);
    let unknown = "ab".repeat(32);
    assert_eq!(
        code(store.remove_version("skill-a", &unknown)),
        ErrorCode::NotFound
    );
}

#[test]
fn an_archive_is_not_replaced_by_a_second_one() {
    let env = Env::new();
    stage(&env, "skill-a", "πρώτο", None);
    let store = &env.store().artifacts;
    store.archive("skill-a").expect("archived");
    let kept = tree_fingerprint(&env.root.join("archives"));
    // The ID comes back beside its archive. An empty folder is enough: a rename would replace an empty one.
    fs::create_dir(artifact_dir(&env.root, "skill-a")).expect("a folder");
    assert_eq!(code(store.archive("skill-a")), ErrorCode::InvalidTransition);
    assert_eq!(tree_fingerprint(&env.root.join("archives")), kept);
}

#[test]
fn an_archive_that_was_changed_is_not_restored() {
    let env = Env::new();
    let digest = stage(&env, "skill-a", "πρώτο", None);
    let store = &env.store().artifacts;
    store.promote("skill-a", &digest).expect("promoted");
    store.archive("skill-a").expect("archived");
    let archived = env.root.join("archives/skill-a");
    fs::write(archived.join("live/οδηγός/αρχή.md"), "άλλαξε").expect("a change");
    let before = tree_fingerprint(&archived);
    assert_eq!(code(store.restore("skill-a")), ErrorCode::ArtifactCorrupt);
    assert_eq!(tree_fingerprint(&archived), before);
    assert!(!artifact_dir(&env.root, "skill-a").exists());
}

#[test]
fn while_a_switch_is_open_its_versions_and_the_changes_of_a_person_stay() {
    let env = Env::new();
    let first = stage(&env, "skill-a", "πρώτο", None);
    let second = stage(&env, "skill-a", "δεύτερο", None);
    let third = stage(&env, "skill-a", "το τρίτο", None);
    let store = &env.store().artifacts;
    store.promote("skill-a", &third).expect("promoted");
    open_row(&env, "skill-a", &first, &second);
    for named in [&first, &second] {
        let refused = code(store.remove_version("skill-a", named));
        assert_eq!(refused, ErrorCode::ReconcileRequired);
    }
    let edited = live_dir(&env.root, "skill-a").join("οδηγός/αρχή.md");
    fs::write(&edited, "δική μου αλλαγή").expect("an edit");
    let forced = code(store.force_overwrite_drift("skill-a"));
    assert_eq!(forced, ErrorCode::ReconcileRequired);
    assert_eq!(fs::read_to_string(edited).unwrap(), "δική μου αλλαγή");
}

/// A folder that a person made counts as a change, also while it is empty: the next switch would remove it.
#[test]
fn an_empty_folder_of_a_person_is_drift() {
    let env = Env::new();
    let first = stage(&env, "skill-a", "πρώτο", None);
    let second = stage(&env, "skill-a", "δεύτερο", None);
    let store = &env.store().artifacts;
    store.promote("skill-a", &first).expect("promoted");
    let made = live_dir(&env.root, "skill-a").join("σημειώσεις");
    fs::create_dir(&made).expect("a folder");
    assert!(store.check_drift("skill-a").unwrap().drifted);
    let refused = code(store.promote("skill-a", &second));
    assert_eq!(refused, ErrorCode::HumanDriftDetected);
    assert!(made.is_dir());
}

#[test]
fn a_manifest_that_names_other_files_than_its_digest_is_damage() {
    let env = Env::new();
    let digest = stage(&env, "skill-a", "πρώτο", None);
    let path = artifact_dir(&env.root, "skill-a").join(format!("manifests/{digest}.json"));
    let text = fs::read_to_string(&path).expect("the manifest");
    let changed = text.replace("\"executable\":false", "\"executable\":true");
    assert_ne!(changed, text);
    fs::write(&path, changed).expect("a change");
    let read = env.store().artifacts.get_manifest("skill-a", &digest);
    assert_eq!(code(read), ErrorCode::ArtifactCorrupt);
}

/// What stands at the path of a blob is read only when it is a file with exactly its content. A pipe there must not
/// hold the reader: nobody writes into it.
#[test]
fn a_blob_that_is_not_its_content_is_damage_and_never_holds_the_reader() {
    let env = Env::new();
    let blobs = &env.store().blobs;
    let put = |text: &str| {
        let content = Cursor::new(text.as_bytes().to_vec());
        blobs
            .put(content, &options("project-one", 1 << 20))
            .expect("a blob")
    };
    let changed = put("το κείμενο");
    let path = env.root.join("blobs").join(&changed);
    fs::remove_file(&path).unwrap();
    fs::write(&path, "άλλο κείμενο").unwrap();
    assert_eq!(
        code(blobs.get(&changed, "project-one")),
        ErrorCode::BlobCorrupt
    );

    let folder = put("ένας φάκελος");
    let path = env.root.join("blobs").join(&folder);
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert_eq!(
        code(blobs.get(&folder, "project-one")),
        ErrorCode::BlobCorrupt
    );

    let pipe = put("ένας σωλήνας");
    let path = env.root.join("blobs").join(&pipe);
    fs::remove_file(&path).unwrap();
    nix::unistd::mkfifo(&path, nix::sys::stat::Mode::S_IRWXU).expect("a pipe");
    let (done, answer) = std::sync::mpsc::channel();
    std::thread::scope(|scope| {
        scope.spawn(|| done.send(code(blobs.get(&pipe, "project-one"))));
        let found = answer.recv_timeout(std::time::Duration::from_secs(5));
        // A reader that is held is freed by a writer, so that a failing test ends.
        drop(fs::OpenOptions::new().read(true).write(true).open(&path));
        assert_eq!(found, Ok(ErrorCode::BlobCorrupt));
    });
}
