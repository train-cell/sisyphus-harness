//! Plan §9.1 and H7: the files are the notes, and the index is made from them. It can be emptied and filled again with the same
//! results, and it takes no note that may not be in it.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::notes::{PROJECT, confirmed, find, ids, note, put, stamp};
use common::{fresh, open_at};
use harness_ledger::memory::{self, By, IndexSync, Layer, NoteDraft, SyncRequest, index_sync};
use harness_ledger::{Ledger, lists};

fn sync(ledger: &Ledger, present: Option<&[&NoteDraft]>, notes: &[&NoteDraft]) -> IndexSync {
    let request = SyncRequest {
        project_id: PROJECT.into(),
        present: present.map(|all| all.iter().map(|draft| stamp(draft)).collect()),
        notes: Some(notes.iter().map(|draft| (*draft).clone()).collect()),
        forget: None,
    };
    index_sync(ledger, &request).unwrap()
}

fn two() -> (NoteDraft, NoteDraft) {
    let first = note("20_semantic/one.md", "Θύρα", "Η θύρα του API είναι η 4470.");
    let second = note("10_episodic/two.md", "Συνάντηση", "Μιλήσαμε για τη θύρα.");
    (first, second)
}

#[test]
fn the_index_asks_for_what_is_new_or_changed_and_drops_what_has_no_file() {
    let (_home, ledger) = fresh();
    let (first, second) = two();
    let empty = sync(&ledger, Some(&[&first, &second]), &[]);
    assert_eq!(empty.wanted, ["note-one", "note-two"]);
    assert_eq!((empty.indexed, empty.removed), (0, 0));
    let filled = sync(&ledger, None, &[&first, &second]);
    assert_eq!((filled.indexed, filled.wanted.len()), (2, 0));
    assert_eq!(sync(&ledger, Some(&[&first, &second]), &[]).wanted, [""; 0]);

    let changed = note("20_semantic/one.md", "Θύρα", "Η θύρα του API είναι η 4471.");
    assert_eq!(
        sync(&ledger, Some(&[&changed, &second]), &[]).wanted,
        ["note-one"]
    );
    let after = sync(&ledger, Some(&[&second]), &[]);
    assert_eq!((after.indexed, after.removed), (1, 1));
    assert!(find(&ledger, "4470", false).is_empty());
}

#[test]
fn an_emptied_index_is_filled_again_with_the_same_results() {
    let (_home, ledger) = fresh();
    let (first, second) = two();
    let correction = NoteDraft {
        replaces: vec!["note-old".into()],
        ..note(
            "20_semantic/new.md",
            "Θύρα του πίνακα",
            "Η θύρα του πίνακα είναι 4500.",
        )
    };
    let old = note(
        "20_semantic/old.md",
        "Θύρα του πίνακα",
        "Η θύρα του πίνακα είναι 4400.",
    );
    let wrong = note("20_semantic/wrong.md", "Λάθος", "Η θύρα άλλαξε χθες.");
    let all = [&first, &second, &correction, &old, &wrong];
    for draft in [&first, &old, &correction] {
        confirmed(&ledger, draft);
    }
    put(&ledger, &second);
    let refused = put(&ledger, &wrong);
    memory::reject(
        &ledger,
        "note-wrong",
        &refused.content_sha256,
        "δεν ισχύει",
        By::Owner,
    )
    .unwrap();
    let look = |for_ai| find(&ledger, "θυρα", for_ai);
    let before = (look(true), look(false));
    assert_eq!(ids(&before.0).len(), 3);
    assert_eq!(ids(&before.1).len(), 5);

    let emptied = sync(&ledger, Some(&[]), &[]);
    assert_eq!((emptied.indexed, emptied.removed), (0, 5));
    assert!(look(false).is_empty());
    let mut other_order = all;
    other_order.reverse();
    sync(&ledger, Some(&all), &other_order);
    assert_eq!((look(true), look(false)), before);
}

#[test]
fn a_file_that_moves_keeps_its_id_and_a_new_note_takes_the_place_of_an_old_file() {
    let (_home, ledger) = fresh();
    let (first, _) = two();
    let before = confirmed(&ledger, &first);
    let moved = NoteDraft {
        rel_path: "20_semantic/api/θύρα.md".into(),
        ..first.clone()
    };
    let after = put(&ledger, &moved);
    assert_eq!(after.rel_path, moved.rel_path);
    assert!(!after.probation, "the claim is the same, so the yes stays");
    assert_eq!(after.content_sha256, before.content_sha256);

    let other = NoteDraft {
        note_id: "note-other".into(),
        ..moved
    };
    sync(&ledger, None, &[&other]);
    assert_eq!(
        memory::get(&ledger, "note-one").unwrap_err().code(),
        "ERR_NOT_FOUND"
    );
    assert_eq!(ids(&find(&ledger, "4470", false)), ["note-other"]);
}

#[test]
fn a_bad_note_is_named_and_does_not_keep_the_others_out() {
    let (_home, ledger) = fresh();
    let (first, second) = two();
    let private = NoteDraft {
        note_id: "note-p".into(),
        ..note("20_semantic/Private/x.md", "Ημερολόγιο", "μυστικό")
    };
    let in_the_wrong_folder = NoteDraft {
        layer: Layer::Working,
        ..note(
            "20_semantic/sneaky.md",
            "Κανόνας",
            "γεγονός που δεν θέλει να περιμένει",
        )
    };
    let of_another_project = NoteDraft {
        project_id: "project-two".into(),
        ..note("20_semantic/foreign.md", "Ξένο", "άλλου έργου")
    };
    let names_itself = NoteDraft {
        replaces: vec!["note-self".into()],
        ..note("20_semantic/self.md", "Εαυτός", "κύκλος")
    };
    let without_title = note("20_semantic/untitled.md", "", "χωρίς τίτλο");
    let given = [
        &first,
        &private,
        &in_the_wrong_folder,
        &of_another_project,
        &names_itself,
        &without_title,
        &second,
    ];
    let done = sync(&ledger, None, &given);
    assert_eq!(done.indexed, 2);
    let refused: Vec<(&str, &str)> = done
        .refused
        .iter()
        .map(|note| (note.note_id.as_str(), note.code.as_str()))
        .collect();
    assert_eq!(
        refused,
        [
            ("note-p", "ERR_CONTRACT_RULE"),
            ("note-sneaky", "ERR_CONTRACT_RULE"),
            ("note-foreign", "ERR_CONTRACT_RULE"),
            ("note-self", "ERR_CONTRACT_RULE"),
            ("note-untitled", "ERR_SCHEMA_LENGTH"),
        ]
    );
    for word in ["μυστικό", "γεγονός", "άλλου", "κύκλος", "χωρίς"] {
        assert!(find(&ledger, word, false).is_empty(), "{word}");
    }
}

#[test]
fn a_changed_note_that_is_refused_leaves_the_old_one_as_it_was() {
    let (_home, ledger) = fresh();
    let (first, _) = two();
    let before = confirmed(&ledger, &first);
    let broken = NoteDraft {
        body: "νέο κείμενο".into(),
        tags: vec!["α".into(), "α".into()],
        ..first
    };
    assert_eq!(sync(&ledger, None, &[&broken]).refused.len(), 1);
    assert_eq!(memory::get(&ledger, "note-one").unwrap(), before);
    assert_eq!(ids(&find(&ledger, "4470", true)), ["note-one"]);
    assert!(find(&ledger, "νεο", false).is_empty());
}

#[test]
fn a_damaged_index_is_noticed_and_repaired() {
    let (home, ledger) = fresh();
    let (first, second) = two();
    sync(&ledger, None, &[&first, &second]);
    drop(ledger);
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    raw.execute("DELETE FROM memory_notes WHERE note_id = 'note-two'", [])
        .unwrap();
    raw.execute(
        "DELETE FROM memory_fts WHERE rowid = (SELECT fts_id FROM memory_notes WHERE note_id = 'note-one')",
        [],
    )
    .unwrap();
    drop(raw);
    let ledger = open_at(&home.ledger_path());
    let found = sync(&ledger, Some(&[&first]), &[]);
    assert_eq!(found.removed, 1, "the words of a note that is gone");
    assert_eq!(found.wanted, ["note-one"], "a note without words");
    sync(&ledger, None, &[&first]);
    assert_eq!(ids(&find(&ledger, "4470", false)), ["note-one"]);
}

#[test]
fn notes_that_were_folded_by_older_rules_are_asked_for_again() {
    let (home, ledger) = fresh();
    let (first, second) = two();
    sync(&ledger, None, &[&first, &second]);
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    raw.execute(
        "UPDATE memory_notes SET analyzer = 'h7-0' WHERE note_id = 'note-one'",
        [],
    )
    .unwrap();
    assert_eq!(
        sync(&ledger, Some(&[&first, &second]), &[]).wanted,
        ["note-one"]
    );
}

#[test]
fn a_forgotten_note_leaves_no_word_and_no_decision_behind() {
    let (home, ledger) = fresh();
    let secret = "κωδικόςσεφ9147";
    let draft = note(
        "20_semantic/safe.md",
        "Χρηματοκιβώτιο",
        &format!("Ανοίγει με {secret}"),
    );
    confirmed(&ledger, &draft);
    let request = SyncRequest {
        project_id: PROJECT.into(),
        present: None,
        notes: None,
        forget: Some(vec!["note-safe".into(), "note-unknown".into()]),
    };
    assert_eq!(index_sync(&ledger, &request).unwrap().removed, 1);
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let left: i64 = raw
        .query_row("SELECT count(*) FROM memory_decisions", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(left, 0);
    // Not even in the pages that are no longer used, while the kernel goes on running.
    let state = std::fs::read_dir(home.state_dir()).unwrap();
    for path in state
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.is_file())
    {
        let file = std::fs::read(&path).unwrap();
        for word in [secret, "κωδικοσσεφ9147"] {
            let bytes = word.as_bytes();
            let is_there = file.windows(bytes.len()).any(|part| part == bytes);
            assert!(!is_there, "{word} in {}", path.display());
        }
    }
    drop((ledger, raw));
    // The same text is a new claim: it waits again.
    let ledger = open_at(&home.ledger_path());
    assert!(put(&ledger, &draft).probation);
}

#[test]
fn a_forgotten_note_takes_the_yes_to_its_earlier_texts_and_projects_along() {
    let (_home, ledger) = fresh();
    let first = note("20_semantic/port.md", "Θύρα", "Η θύρα είναι 4400.");
    let elsewhere = NoteDraft {
        project_id: "project-two".into(),
        ..first.clone()
    };
    let now = NoteDraft {
        body: "Η θύρα είναι 4470.".into(),
        ..first.clone()
    };
    let other = note("20_semantic/other.md", "Άλλο", "Μένει όπως είναι.");
    confirmed(&ledger, &other);
    let forget = |project: &str| SyncRequest {
        project_id: project.into(),
        present: None,
        notes: None,
        forget: Some(vec!["note-port".into()]),
    };
    for after_it_left in [false, true] {
        confirmed(&ledger, &elsewhere);
        confirmed(&ledger, &first);
        confirmed(&ledger, &now);
        if after_it_left {
            // The file was deleted by hand before.
            sync(&ledger, Some(&[&other]), &[]);
        }
        index_sync(&ledger, &forget(PROJECT)).unwrap();
        for text in [&first, &now] {
            assert!(put(&ledger, text).probation, "{}", text.body);
        }
        if !after_it_left {
            assert!(put(&ledger, &elsewhere).probation);
        }
        index_sync(&ledger, &forget("project-two")).unwrap();
        index_sync(&ledger, &forget(PROJECT)).unwrap();
        assert!(!memory::get(&ledger, "note-other").unwrap().probation);
    }
    // Another project cannot take the yes away.
    confirmed(&ledger, &first);
    index_sync(&ledger, &forget("project-two")).unwrap();
    assert!(!put(&ledger, &first).probation);
}

#[test]
fn a_forgotten_note_is_not_called_gone_while_a_reader_holds_its_words() {
    let (home, ledger) = fresh();
    let secret = "κωδικόςσεφ9147";
    put(
        &ledger,
        &note("10_episodic/safe.md", "Χρηματοκιβώτιο", secret),
    );
    // Another program looks into the database and does not finish.
    let mut other = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let looks = other.transaction().unwrap();
    let count = |row: &rusqlite::Row<'_>| row.get::<_, i64>(0);
    looks
        .query_row("SELECT count(*) FROM memory_notes", [], count)
        .unwrap();
    let request = SyncRequest {
        project_id: PROJECT.into(),
        present: None,
        notes: None,
        forget: Some(vec!["note-safe".into()]),
    };
    let words_are_there = || {
        let state = std::fs::read_dir(home.state_dir()).unwrap();
        let paths = state.map(|entry| entry.unwrap().path());
        paths.filter(|path| path.is_file()).any(|path| {
            let file = std::fs::read(path).unwrap();
            let bytes = secret.as_bytes();
            file.windows(bytes.len()).any(|part| part == bytes)
        })
    };
    let refused = index_sync(&ledger, &request).unwrap_err();
    assert_eq!(refused.code(), "ERR_LOCKED");
    assert!(words_are_there(), "the test shows what it is about");
    assert_eq!(
        memory::get(&ledger, "note-safe").unwrap_err().code(),
        "ERR_NOT_FOUND",
        "the index has forgotten it"
    );
    looks.finish().unwrap();
    // The same request once more finishes it.
    index_sync(&ledger, &request).unwrap();
    assert!(!words_are_there());
}

#[test]
fn a_note_of_another_project_is_not_forgotten_from_here() {
    let (_home, ledger) = fresh();
    let foreign = NoteDraft {
        project_id: "project-two".into(),
        ..note("20_semantic/foreign.md", "Ξένο", "άλλου έργου")
    };
    let stored = put(&ledger, &foreign);
    memory::approve(&ledger, "note-foreign", &stored.content_sha256, By::Owner).unwrap();
    let request = SyncRequest {
        project_id: PROJECT.into(),
        present: Some(vec![]),
        notes: None,
        forget: Some(vec!["note-foreign".into()]),
    };
    let done = index_sync(&ledger, &request).unwrap();
    assert_eq!(done.removed, 0);
    assert_eq!(
        done.projects,
        ["project-two"],
        "the vault can empty it when it has no files for it"
    );
    assert!(!memory::get(&ledger, "note-foreign").unwrap().probation);
    assert!(
        lists::probation(&ledger, "project-two", 10, None)
            .unwrap()
            .items
            .is_empty()
    );
}
