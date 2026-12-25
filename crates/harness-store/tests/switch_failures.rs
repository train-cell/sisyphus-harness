//! A switch that meets a person or a failure in the middle. A change that a person makes after the drift check is
//! never deleted, a switch that fails leaves no open row behind in a running kernel, and two artifact IDs that are
//! one folder on this disk are refused.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use common::file_journal::FileJournal;
use common::{artifact_dir, live_dir, part, read_pointer, utc_at, write_candidate};
use harness_protocol::contracts_generated::artifact_generated::{
    ArtifactKind, PromotionJournal, PromotionState, TrustRing,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, Sha256};
use harness_store::artifacts::RecoveryAction;
use harness_store::{
    Deps, ErrorCode, FixedClock, Journal, MemoryBlobIndex, MemoryJournal, RandomIds, Store,
    StoreError,
};

/// What happens at one step of the journal, between two steps of the switch.
enum Event {
    /// A person saves a file of the live folder.
    Edit(PathBuf, &'static str),
    /// A file cannot be read any more: it is moved from the first path to the second.
    Hide(PathBuf, PathBuf),
    /// The step fails, as on a full disk or a locked ledger.
    Fail(PromotionState),
    /// Whoever keeps the journal does not let the switch end, because the change that it brings has ended.
    Refuse,
    /// No step can be written down from here on.
    Lock,
}

/// A journal on disk with one event that happens at the first step that it fits.
struct Meddled {
    journal: FileJournal,
    event: Mutex<Option<Event>>,
}

// stands in: a full disk, or a person who saves a file, at one exact step of the switch
impl Journal for Meddled {
    fn prepare(&self, row: &PromotionJournal) -> Result<(), StoreError> {
        self.journal.prepare(row)?;
        let mut event = self.event.lock().unwrap();
        match &*event {
            Some(Event::Edit(path, text)) => fs::write(path, text).expect("the person saves"),
            Some(Event::Hide(from, to)) => fs::rename(from, to).expect("the file is moved"),
            Some(Event::Fail(_) | Event::Refuse | Event::Lock) | None => return Ok(()),
        }
        *event = None;
        Ok(())
    }

    fn move_to(&self, id: &str, to: PromotionState, at: &str) -> Result<(), StoreError> {
        let mut event = self.event.lock().unwrap();
        if matches!(&*event, Some(Event::Fail(step)) if *step == to) {
            *event = None;
            return Err(StoreError::new(ErrorCode::LowDisk, "no space left"));
        }
        if matches!(&*event, Some(Event::Lock)) {
            return Err(StoreError::new(ErrorCode::Locked, "somebody else writes"));
        }
        // It stays a no, however often somebody asks.
        if matches!(&*event, Some(Event::Refuse)) && to == PromotionState::Finalized {
            return Err(StoreError::new(
                ErrorCode::InvalidTransition,
                "it has ended",
            ));
        }
        self.journal.move_to(id, to, at)
    }

    fn list_open(&self) -> Result<Vec<PromotionJournal>, StoreError> {
        self.journal.list_open()
    }

    fn let_go(&self, id: &str) {
        self.journal.let_go(id);
    }
}

struct Bench {
    _dir: tempfile::TempDir,
    root: PathBuf,
    scratch: PathBuf,
    journal: Arc<Meddled>,
    store: Store,
}

impl Bench {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("store");
        let journal = Arc::new(Meddled {
            journal: FileJournal::open(root.join("journal.jsonl")).unwrap(),
            event: Mutex::new(None),
        });
        let deps = Deps {
            clock: Arc::new(FixedClock::new(1_767_225_600)),
            ids: Arc::new(RandomIds),
            journal: Arc::clone(&journal) as Arc<dyn Journal>,
            blob_index: Arc::new(MemoryBlobIndex::default()),
        };
        let store = Store::open(&root, deps).unwrap();
        let scratch = dir.path().join("scratch");
        Self {
            _dir: dir,
            root,
            scratch,
            journal,
            store,
        }
    }

    fn stage(&self, artifact: &str, text: &str) -> Result<String, StoreError> {
        let folder = self.scratch.join(text);
        fs::create_dir_all(&folder).unwrap();
        let manifest = write_candidate(
            &folder,
            artifact,
            ArtifactKind::Skill,
            TrustRing::Ring2b,
            None,
            &[part("ΟΔΗΓΙΕΣ.md", text.as_bytes())],
        );
        self.store.artifacts.stage(&folder, &manifest)
    }

    /// Two versions, the first one promoted.
    fn promoted(&self, artifact: &str) -> (String, String) {
        let first = self.stage(artifact, "πρώτη").unwrap();
        let second = self.stage(artifact, "δεύτερη").unwrap();
        self.store.artifacts.promote(artifact, &first).unwrap();
        (first, second)
    }

    fn happens(&self, event: Event) {
        *self.journal.event.lock().unwrap() = Some(event);
    }

    fn live_file(&self, artifact: &str) -> PathBuf {
        live_dir(&self.root, artifact).join("ΟΔΗΓΙΕΣ.md")
    }
}

fn text(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_else(|error| format!("{}: {error}", path.display()))
}

#[test]
fn an_edit_between_the_drift_check_and_the_switch_is_kept_and_the_switch_is_refused() {
    let bench = Bench::new();
    let (first, second) = bench.promoted("tool-edit");
    let file = bench.live_file("tool-edit");
    bench.happens(Event::Edit(file.clone(), "η αλλαγή ενός ανθρώπου"));
    let refused = bench.store.artifacts.promote("tool-edit", &second);
    assert_eq!(text(&file), "η αλλαγή ενός ανθρώπου");
    assert_eq!(
        refused.expect_err("the live files changed").code(),
        ErrorCode::HumanDriftDetected
    );
    assert_eq!(read_pointer(&bench.root, "tool-edit"), first);
    // Nothing stays open: when the person puts the file back, the switch works without a restart.
    assert!(bench.journal.list_open().unwrap().is_empty());
    fs::write(&file, "πρώτη").unwrap();
    bench.store.artifacts.promote("tool-edit", &second).unwrap();
    assert_eq!(text(&file), "δεύτερη");
}

#[test]
fn an_edit_while_a_forced_overwrite_copies_the_first_edit_is_kept_too() {
    let bench = Bench::new();
    let (first, _) = bench.promoted("tool-force");
    let file = bench.live_file("tool-force");
    fs::write(&file, "the first edit").unwrap();
    bench.happens(Event::Edit(file.clone(), "the second edit"));
    let refused = bench.store.artifacts.force_overwrite_drift("tool-force");
    assert_eq!(text(&file), "the second edit");
    assert_eq!(
        refused.expect_err("the copy is not the last edit").code(),
        ErrorCode::HumanDriftDetected
    );
    assert!(bench.journal.list_open().unwrap().is_empty());
    let kept = bench
        .store
        .artifacts
        .force_overwrite_drift("tool-force")
        .unwrap()
        .expect("a copy");
    let copy = artifact_dir(&bench.root, "tool-force")
        .join("drift")
        .join(kept);
    assert_eq!(text(&copy.join("ΟΔΗΓΙΕΣ.md")), "the second edit");
    assert_eq!(text(&file), "πρώτη");
    assert_eq!(read_pointer(&bench.root, "tool-force"), first);
}

/// Whoever asks whether a part is being switched gets a no when nobody works on it any more, also when its row could not be closed.
#[test]
fn a_switch_is_under_way_only_as_long_as_somebody_works_on_it() {
    let bench = Bench::new();
    let artifacts = &bench.store.artifacts;
    let (first, second) = bench.promoted("tool-left");
    artifacts.promote("tool-left", &second).unwrap();
    artifacts.rollback("tool-left", &first).unwrap();
    fs::write(bench.live_file("tool-left"), "μια αλλαγή").unwrap();
    artifacts.force_overwrite_drift("tool-left").unwrap();
    let under_way = || bench.journal.journal.under_way();
    assert_eq!(under_way(), Vec::<String>::new());
    bench.happens(Event::Lock);
    let refused = artifacts.promote("tool-left", &second);
    assert_eq!(
        refused.expect_err("nothing is written").code(),
        ErrorCode::Locked
    );
    assert_eq!(bench.journal.list_open().unwrap().len(), 1);
    assert_eq!(under_way(), Vec::<String>::new());
    // The journal in memory keeps the same two apart: a row that is open, and one on which somebody works.
    let journal = MemoryJournal::default();
    let row = bench.journal.list_open().unwrap().remove(0);
    let row = PromotionJournal {
        state: PromotionState::Prepared,
        ..row
    };
    journal.prepare(&row).unwrap();
    assert!(journal.is_under_way(&row.journal_id.0));
    journal.let_go(&row.journal_id.0);
    assert!(!journal.is_under_way(&row.journal_id.0));
    assert_eq!(journal.list_open().unwrap(), [row]);
}

/// A crash after the live folder was moved aside and before it was compared. The folder holds the edit.
#[test]
fn a_live_folder_that_a_crash_left_aside_comes_back_before_the_row_is_decided() {
    let bench = Bench::new();
    let (first, second) = bench.promoted("tool-aside");
    let live = live_dir(&bench.root, "tool-aside");
    let row = |id: &str| PromotionJournal {
        journal_id: Id(id.into()),
        artifact_id: Id("tool-aside".into()),
        candidate_id: None,
        old_sha256: Some(Sha256(first.clone())),
        new_sha256: Sha256(second.clone()),
        state: PromotionState::Prepared,
        updated_at: utc_at(1_767_225_600),
    };
    // Without an edit the switch is reverted, and the folder is the one that was there.
    bench.journal.prepare(&row("j-1")).unwrap();
    fs::rename(&live, live.with_file_name("live.old-j-1")).unwrap();
    let report = bench.store.artifacts.recover().unwrap();
    assert_eq!(report.entries[0].action, RecoveryAction::Reverted);
    assert_eq!(text(&bench.live_file("tool-aside")), "πρώτη");
    // With an edit a person decides, and the edit is in the live folder.
    fs::write(bench.live_file("tool-aside"), "μια αλλαγή").unwrap();
    bench.journal.prepare(&row("j-2")).unwrap();
    fs::rename(&live, live.with_file_name("live.old-j-2")).unwrap();
    let report = bench.store.artifacts.recover().unwrap();
    assert_eq!(report.entries[0].action, RecoveryAction::NeedsReview);
    assert_eq!(text(&bench.live_file("tool-aside")), "μια αλλαγή");
}

#[test]
fn a_switch_that_fails_in_the_middle_is_decided_at_once() {
    let bench = Bench::new();
    let (first, second) = bench.promoted("tool-fail");
    // The pointer had moved when the journal failed: the switch is done, and the caller hears so.
    bench.happens(Event::Fail(PromotionState::Switched));
    let done = bench.store.artifacts.promote("tool-fail", &second);
    assert_eq!(read_pointer(&bench.root, "tool-fail"), second);
    assert_eq!(done.expect("the switch is complete").current, second);
    assert!(bench.journal.list_open().unwrap().is_empty());
    // The version cannot be copied, so nothing had moved: the row is reverted, and the next switch works.
    let source = artifact_dir(&bench.root, "tool-fail")
        .join("versions")
        .join(&first)
        .join("ΟΔΗΓΙΕΣ.md");
    let hidden = bench.scratch.join("hidden");
    bench.happens(Event::Hide(source.clone(), hidden.clone()));
    bench
        .store
        .artifacts
        .promote("tool-fail", &first)
        .expect_err("a file that cannot be read");
    assert_eq!(text(&bench.live_file("tool-fail")), "δεύτερη");
    assert_eq!(read_pointer(&bench.root, "tool-fail"), second);
    assert!(bench.journal.list_open().unwrap().is_empty());
    fs::rename(&hidden, &source).unwrap();
    bench.store.artifacts.promote("tool-fail", &first).unwrap();
    assert_eq!(text(&bench.live_file("tool-fail")), "πρώτη");
    let names = fs::read_dir(artifact_dir(&bench.root, "tool-fail"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter(|name| name.starts_with("live."));
    assert_eq!(names.count(), 0, "no folder of a switch stays");
}

#[test]
fn a_switch_that_the_journal_does_not_let_end_is_put_back_at_once() {
    let bench = Bench::new();
    let (first, second) = bench.promoted("tool-refuse");
    let new = bench.stage("tool-new", "δεύτερη").unwrap();
    bench.happens(Event::Refuse);
    for (artifact, version) in [("tool-refuse", &second), ("tool-new", &new)] {
        let refused = bench.store.artifacts.promote(artifact, version);
        assert_eq!(
            refused.expect_err("its change has ended").code(),
            ErrorCode::InvalidTransition
        );
        assert!(bench.journal.list_open().unwrap().is_empty(), "{artifact}");
        let names = fs::read_dir(artifact_dir(&bench.root, artifact))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap());
        let of_the_switch = names.filter(|name| name.starts_with("live.")).count();
        assert_eq!(of_the_switch, 0, "{artifact}");
    }
    assert_eq!(read_pointer(&bench.root, "tool-refuse"), first);
    assert_eq!(text(&bench.live_file("tool-refuse")), "πρώτη");
    assert_eq!(bench.store.artifacts.current("tool-new").unwrap(), None);
    assert!(!live_dir(&bench.root, "tool-new").exists());
    // The next one works.
    *bench.journal.event.lock().unwrap() = None;
    bench
        .store
        .artifacts
        .promote("tool-refuse", &second)
        .unwrap();
}

#[test]
fn an_id_that_differs_only_by_case_from_another_artifact_is_refused() {
    let bench = Bench::new();
    let (first, _) = bench.promoted("tool-case");
    let refused = bench.stage("Tool-Case", "τρίτη").expect_err("one folder");
    assert_eq!(refused.code(), ErrorCode::ArtifactPath);
    assert_eq!(
        bench.store.artifacts.versions("tool-case").unwrap().len(),
        2
    );
    bench.store.artifacts.archive("tool-case").unwrap();
    // The name stays taken while the artifact is in the archive.
    let refused = bench.stage("TOOL-CASE", "τρίτη").expect_err("one folder");
    assert_eq!(refused.code(), ErrorCode::ArtifactPath);
    bench.store.artifacts.restore("tool-case").unwrap();
    assert_eq!(read_pointer(&bench.root, "tool-case"), first);
}

/// A folder that the store did not make stops no start.
#[test]
fn a_folder_with_a_name_that_is_no_artifact_id_is_passed_over() {
    let bench = Bench::new();
    bench.promoted("tool-real");
    fs::create_dir(bench.root.join("artifacts").join("a:b")).unwrap();
    fs::create_dir(bench.root.join("artifacts").join("untitled folder")).unwrap();
    bench.store.artifacts.recover().expect("recovery goes on");
    assert_eq!(bench.store.artifacts.list().unwrap(), ["tool-real"]);
}
