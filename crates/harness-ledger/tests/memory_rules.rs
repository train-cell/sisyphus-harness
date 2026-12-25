//! Plan §9.1: what a note has to pass before the AI sees it, and what a correction ends.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::notes::{PROJECT, confirmed, find, ids, note, put};
use common::{START_MS, fresh, fresh_clocked};
use harness_ledger::Ledger;
use harness_ledger::entries::{self, NewEntry};
use harness_ledger::memory::{self, By, Layer, NoteDraft, NoteRecord};

const DAY: i64 = 24 * 60 * 60 * 1000;

fn seen_by_the_ai(ledger: &Ledger) -> Vec<String> {
    let mut found: Vec<String> = ids(&find(ledger, "θύρα", true))
        .iter()
        .map(ToString::to_string)
        .collect();
    found.sort();
    found
}

fn fact(name: &str, body: &str) -> NoteDraft {
    note(&format!("20_semantic/{name}.md"), "Θύρα", body)
}

fn standing(ledger: &Ledger, id: &str) -> (bool, Option<String>, Option<String>) {
    let NoteRecord {
        probation,
        valid_to,
        replaced_by,
        ..
    } = memory::get(ledger, id).unwrap();
    (probation, valid_to, replaced_by)
}

#[test]
fn facts_and_procedures_wait_and_notes_of_the_day_do_not() {
    let (_home, ledger) = fresh();
    for (folder, waits) in [
        ("00_working", false),
        ("10_episodic", false),
        ("20_semantic", true),
        ("30_procedural", true),
    ] {
        // The file says that it does not wait. That is not for the file to say.
        let draft = NoteDraft {
            probation: false,
            ..note(&format!("{folder}/x{}.md", &folder[..2]), "Θύρα", folder)
        };
        assert_eq!(put(&ledger, &draft).probation, waits, "{folder}");
    }
    assert_eq!(seen_by_the_ai(&ledger), ["note-x00", "note-x10"]);
    let held = NoteDraft {
        probation: true,
        ..note("10_episodic/held.md", "Θύρα", "περίμενε")
    };
    assert!(put(&ledger, &held).probation, "a file may ask to wait");
}

#[test]
fn a_yes_covers_the_claim_that_was_read_and_no_other() {
    let (_home, ledger) = fresh();
    let draft = fact("port", "Η θύρα είναι 4470.");
    let first = put(&ledger, &draft);
    let changes: [fn(&mut NoteDraft); 7] = [
        |note| note.body = "Η θύρα είναι 22.".into(),
        |note| note.title = "Θύρα του πελάτη".into(),
        |note| note.about = Some("θύρα".into()),
        |note| note.tags = vec!["πάντα".into()],
        |note| note.valid_from = "2026-12-01T00:00:00.000Z".into(),
        |note| note.replaces = vec!["note-x".into()],
        |note| {
            note.layer = Layer::Procedural;
            note.rel_path = "30_procedural/port.md".into();
        },
    ];
    for (index, change) in changes.iter().enumerate() {
        put(&ledger, &draft);
        let mut other = draft.clone();
        change(&mut other);
        let changed = put(&ledger, &other);
        assert_ne!(
            changed.content_sha256, first.content_sha256,
            "change {index}"
        );
        let stale = memory::approve(&ledger, "note-port", &first.content_sha256, By::Owner);
        assert_eq!(
            stale.unwrap_err().code(),
            "ERR_STALE_BASE",
            "change {index}"
        );
    }
    put(&ledger, &draft);
    memory::approve(&ledger, "note-port", &first.content_sha256, By::Owner).unwrap();
    assert_eq!(seen_by_the_ai(&ledger), ["note-port"]);
    for change in changes {
        let mut other = draft.clone();
        change(&mut other);
        assert!(
            put(&ledger, &other).probation,
            "a changed claim waits again"
        );
        assert!(seen_by_the_ai(&ledger).is_empty());
    }
    assert!(
        !put(&ledger, &draft).probation,
        "the confirmed text is back"
    );
}

#[test]
fn what_says_nothing_new_keeps_the_yes() {
    let (_home, ledger) = fresh();
    let draft = fact("port", "Η θύρα είναι 4470.");
    confirmed(&ledger, &draft);
    let other = NoteDraft {
        pinned: true,
        confidence: 0.3,
        source_sha256: "a".repeat(64),
        // The same moment, written without a fraction.
        valid_from: "2026-12-23T10:00:00Z".into(),
        ..draft
    };
    assert!(!put(&ledger, &other).probation);
}

#[test]
fn a_rejected_claim_stays_rejected_under_any_name() {
    let (_home, ledger) = fresh();
    let draft = fact("port", "Η θύρα είναι 22.");
    let stored = put(&ledger, &draft);
    memory::reject(
        &ledger,
        "note-port",
        &stored.content_sha256,
        "λάθος αριθμός",
        By::Owner,
    )
    .unwrap();
    let copy = NoteDraft {
        note_id: "note-copy".into(),
        rel_path: "20_semantic/copy.md".into(),
        ..draft
    };
    let copied = put(&ledger, &copy);
    assert!(copied.valid_to.is_some(), "the same claim in another file");
    assert_eq!(copied.expired_reason.as_deref(), Some("rejected"));
    assert!(seen_by_the_ai(&ledger).is_empty());
}

#[test]
fn a_correction_takes_effect_when_it_is_confirmed_and_ends_everything_that_came_from_the_old_claim()
{
    let (_home, ledger) = fresh();
    confirmed(&ledger, &fact("old", "Η θύρα είναι 4400."));
    let derived = NoteDraft {
        derived_from: vec!["note-old".into()],
        ..note(
            "30_procedural/firewall.md",
            "Θύρα στο τείχος",
            "Άνοιξε την 4400.",
        )
    };
    confirmed(&ledger, &derived);
    let further = NoteDraft {
        derived_from: vec!["note-firewall".into()],
        ..note("10_episodic/log.md", "Θύρα", "Το τείχος ρυθμίστηκε.")
    };
    put(&ledger, &further);
    confirmed(&ledger, &fact("apart", "Η θύρα της βάσης είναι 5432."));
    let correction = NoteDraft {
        replaces: vec!["note-old".into()],
        valid_from: "2026-12-23T17:00:00.000Z".into(),
        ..fact("new", "Η θύρα είναι 4470.")
    };
    let proposed = put(&ledger, &correction);
    assert_eq!(
        seen_by_the_ai(&ledger),
        ["note-apart", "note-firewall", "note-log", "note-old"],
        "a proposal ends nothing"
    );
    memory::approve(&ledger, "note-new", &proposed.content_sha256, By::Owner).unwrap();
    assert_eq!(seen_by_the_ai(&ledger), ["note-apart", "note-new"]);
    let from = Some("2026-12-23T17:00:00.000Z".to_owned());
    assert_eq!(
        standing(&ledger, "note-old"),
        (false, from.clone(), Some("note-new".into()))
    );
    assert_eq!(
        standing(&ledger, "note-firewall"),
        (false, from.clone(), None)
    );
    assert_eq!(standing(&ledger, "note-log"), (false, from, None));
    let hit = find(&ledger, "4400", false).remove(0);
    assert!(
        hit.stale,
        "a person still finds the old claim, marked as old"
    );

    // Without the file of the correction, the old claim holds again: nothing was destroyed.
    let request = memory::SyncRequest {
        project_id: PROJECT.into(),
        present: None,
        notes: None,
        forget: Some(vec!["note-new".into()]),
    };
    memory::index_sync(&ledger, &request).unwrap();
    assert_eq!(
        seen_by_the_ai(&ledger),
        ["note-apart", "note-firewall", "note-log", "note-old"]
    );
}

#[test]
fn a_note_that_nobody_confirmed_never_ends_a_confirmed_claim() {
    let (_home, ledger) = fresh();
    confirmed(&ledger, &fact("port", "Η θύρα είναι 4470."));
    put(&ledger, &note("10_episodic/day.md", "Θύρα", "παλιά μέρα"));
    let sneaky = NoteDraft {
        replaces: vec!["note-port".into(), "note-day".into()],
        ..note("00_working/sneaky.md", "Θύρα", "Η θύρα είναι 22.")
    };
    put(&ledger, &sneaky);
    // It may take the place of a note that nobody confirmed either.
    assert_eq!(seen_by_the_ai(&ledger), ["note-port", "note-sneaky"]);
}

#[test]
fn a_chain_of_corrections_leaves_the_last_one_and_a_circle_the_newest() {
    let (_home, ledger) = fresh();
    let step = |name: &str, hour: u32, replaces: &[&str]| NoteDraft {
        valid_from: format!("2026-12-23T{hour:02}:00:00.000Z"),
        replaces: replaces.iter().map(ToString::to_string).collect(),
        ..fact(name, name)
    };
    for draft in [
        step("a", 10, &[]),
        step("b", 11, &["note-a"]),
        step("c", 12, &["note-b"]),
    ] {
        confirmed(&ledger, &draft);
    }
    assert_eq!(seen_by_the_ai(&ledger), ["note-c"]);
    assert_eq!(standing(&ledger, "note-a").2.as_deref(), Some("note-c"));
    for draft in [step("x", 13, &["note-y"]), step("y", 14, &["note-x"])] {
        confirmed(&ledger, &draft);
    }
    assert_eq!(seen_by_the_ai(&ledger), ["note-c", "note-y"]);
}

#[test]
fn what_was_made_from_a_rejected_claim_ends_too() {
    let (_home, ledger) = fresh();
    let source = put(&ledger, &fact("guess", "Ίσως 22."));
    let made = NoteDraft {
        derived_from: vec!["note-guess".into()],
        ..note("10_episodic/made.md", "Θύρα", "Δοκίμασε την 22.")
    };
    put(&ledger, &made);
    assert_eq!(seen_by_the_ai(&ledger), ["note-made"]);
    memory::reject(
        &ledger,
        "note-guess",
        &source.content_sha256,
        "όχι",
        By::Owner,
    )
    .unwrap();
    assert!(seen_by_the_ai(&ledger).is_empty());
}

#[test]
fn a_note_is_valid_from_its_start_to_its_end_and_the_clock_decides() {
    let (_home, ledger, clock) = fresh_clocked();
    put(
        &ledger,
        &NoteDraft {
            valid_to: Some("2026-12-25T18:00:00Z".into()),
            expired_reason: Some("λήγει σε επτά ημέρες".into()),
            ..note("00_working/week.md", "Θύρα", "προσωρινό")
        },
    );
    put(
        &ledger,
        &NoteDraft {
            valid_from: "2026-12-24T18:00:00.000Z".into(),
            ..note("10_episodic/tomorrow.md", "Θύρα", "από αύριο")
        },
    );
    assert_eq!(seen_by_the_ai(&ledger), ["note-week"]);
    clock.set(START_MS + DAY);
    assert_eq!(seen_by_the_ai(&ledger), ["note-tomorrow", "note-week"]);
    clock.set(START_MS + 2 * DAY);
    assert_eq!(seen_by_the_ai(&ledger), ["note-tomorrow"]);
    assert_eq!(
        find(&ledger, "προσωρινό", false).len(),
        1,
        "a person still sees it"
    );
}

fn session(ledger: &Ledger, id: &str, project: &str, surface: &str, parent: Option<&str>) {
    ledger
        .write(|tx| {
            tx.execute(
                "INSERT INTO sessions (session_id, project_id, surface, parent_session_id, mode, model_profile, status,
                     created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 'ask', 'small', 'active', '2026-12-23T18:00:00.000Z', '2026-12-23T18:00:00.000Z')",
                (id, project, surface, parent),
            )?;
            Ok(())
        })
        .unwrap();
}

/// Something that is said in a conversation.
fn said(ledger: &Ledger, session: &str, role: &str) {
    let entry = NewEntry {
        entry_id: None,
        session_id: session.into(),
        parent_entry_id: None,
        turn_index: 0,
        role: role.into(),
        body: "Η θύρα είναι 4470.".into(),
        project_id: None,
    };
    entries::append(ledger, &entry).unwrap();
}

fn with_sessions() -> (common::Home, Ledger, NoteRecord) {
    let (home, ledger) = fresh();
    session(&ledger, "sess-1", PROJECT, "tui", None);
    session(&ledger, "sess-2", PROJECT, "studio", None);
    session(&ledger, "sess-fork", PROJECT, "tui", Some("sess-1"));
    session(&ledger, "sess-fork-2", PROJECT, "tui", Some("sess-fork"));
    session(&ledger, "sess-cron", PROJECT, "cron", None);
    session(&ledger, "sess-eval", PROJECT, "eval", None);
    session(&ledger, "sess-foreign", "project-two", "tui", None);
    for id in [
        "sess-1",
        "sess-fork",
        "sess-fork-2",
        "sess-cron",
        "sess-eval",
    ] {
        said(&ledger, id, "user");
    }
    said(&ledger, "sess-2", "steer");
    session(&ledger, "sess-empty", PROJECT, "tui", None);
    session(&ledger, "sess-program", PROJECT, "tui", None);
    for role in ["assistant", "tool", "summary", "program"] {
        said(&ledger, "sess-program", role);
    }
    let stored = put(
        &ledger,
        &NoteDraft {
            about: Some("Θύρα του API".into()),
            ..fact("port", "Η θύρα είναι 4470.")
        },
    );
    (home, ledger, stored)
}

fn by_sessions(
    ledger: &Ledger,
    note: &NoteRecord,
    sessions: &[&str],
) -> Result<NoteRecord, &'static str> {
    let sessions: Vec<String> = sessions.iter().map(ToString::to_string).collect();
    memory::approve(
        ledger,
        &note.note_id,
        &note.content_sha256,
        By::Sessions(&sessions),
    )
    .map_err(|error| error.code())
}

#[test]
fn two_independent_sessions_confirm_a_claim_and_everything_less_does_not() {
    let (_home, ledger, note) = with_sessions();
    for (sessions, code) in [
        (&[][..], "ERR_APPROVAL_REQUIRED"),
        (&["sess-1"], "ERR_APPROVAL_REQUIRED"),
        (&["sess-1", "sess-1"], "ERR_APPROVAL_REQUIRED"),
        (&["sess-1", "sess-fork-2"], "ERR_APPROVAL_REQUIRED"),
        (&["sess-1", "sess-cron"], "ERR_APPROVAL_REQUIRED"),
        (&["sess-1", "sess-eval"], "ERR_APPROVAL_REQUIRED"),
        // Made only for this: no person said anything there.
        (&["sess-1", "sess-empty"], "ERR_APPROVAL_REQUIRED"),
        (&["sess-1", "sess-program"], "ERR_APPROVAL_REQUIRED"),
        (&["sess-1", "sess-foreign"], "ERR_NOT_FOUND"),
        (&["sess-1", "sess-unknown"], "ERR_NOT_FOUND"),
    ] {
        assert_eq!(
            by_sessions(&ledger, &note, sessions),
            Err(code),
            "{sessions:?}"
        );
    }
    assert!(seen_by_the_ai(&ledger).is_empty());
    let done = by_sessions(&ledger, &note, &["sess-fork", "sess-2"]).unwrap();
    assert!(!done.probation);
    assert_eq!(seen_by_the_ai(&ledger), ["note-port"]);
}

#[test]
fn sessions_do_not_settle_a_contradiction_and_a_person_does() {
    let (_home, ledger, note) = with_sessions();
    let other = put(
        &ledger,
        &NoteDraft {
            // The same subject, written another way.
            about: Some("ΘΥΡΑ  του  api".into()),
            ..fact("other", "Η θύρα είναι 4400.")
        },
    );
    let both = ["sess-1", "sess-2"];
    assert_eq!(
        by_sessions(&ledger, &note, &both),
        Err("ERR_APPROVAL_REQUIRED")
    );
    memory::reject(
        &ledger,
        "note-other",
        &other.content_sha256,
        "παλιό",
        By::Owner,
    )
    .unwrap();
    assert!(by_sessions(&ledger, &note, &both).is_ok());
}

#[test]
fn sessions_do_not_correct_what_holds_and_a_person_does() {
    // The claims have no subject, so only the correction itself names the other answer.
    let (_home, ledger, _) = with_sessions();
    confirmed(&ledger, &fact("old", "Η θύρα είναι 4400."));
    let correction = put(
        &ledger,
        &NoteDraft {
            replaces: vec!["note-old".into()],
            ..fact("new", "Η θύρα είναι 4471.")
        },
    );
    let both = ["sess-1", "sess-2"];
    assert_eq!(
        by_sessions(&ledger, &correction, &both),
        Err("ERR_APPROVAL_REQUIRED")
    );
    assert_eq!(seen_by_the_ai(&ledger), ["note-old"]);
    memory::approve(&ledger, "note-new", &correction.content_sha256, By::Owner).unwrap();
    assert_eq!(seen_by_the_ai(&ledger), ["note-new"]);
    // What has ended is no other answer any more, and neither is a note that left the vault.
    for (name, corrects) in [("next", "note-old"), ("other", "note-gone")] {
        let next = put(
            &ledger,
            &NoteDraft {
                replaces: vec![corrects.into()],
                ..fact(name, name)
            },
        );
        assert!(by_sessions(&ledger, &next, &both).is_ok(), "{corrects}");
    }
}

#[test]
fn sessions_confirm_only_what_a_person_said() {
    let (_home, ledger, _) = with_sessions();
    for origin in [
        "cron_run",
        "eval_run",
        "evolve_trial",
        "growth_trial",
        "curator_job",
        "replay",
        "test",
    ] {
        let own = put(
            &ledger,
            &NoteDraft {
                origin_id: origin.into(),
                ..fact("own", "Η θύρα είναι 4470, λέω εγώ.")
            },
        );
        assert_eq!(
            by_sessions(&ledger, &own, &["sess-1", "sess-2"]),
            Err("ERR_APPROVAL_REQUIRED"),
            "{origin}"
        );
    }
}

#[test]
fn a_chain_of_forks_that_is_too_long_to_follow_confirms_nothing() {
    let (home, ledger, note) = with_sessions();
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let long = |number: i32| format!("sess-long-{number}");
    raw.execute_batch("BEGIN").unwrap();
    for number in 1..=1001 {
        let parent = if number == 1 {
            "sess-1".to_owned()
        } else {
            long(number - 1)
        };
        raw.execute(
            "INSERT INTO sessions (session_id, parent_session_id, project_id, surface, mode, model_profile, status, created_at, updated_at)
             SELECT ?1, ?2, project_id, surface, mode, model_profile, status, created_at, updated_at
             FROM sessions WHERE session_id = 'sess-1'",
            [long(number), parent],
        )
        .unwrap();
    }
    raw.execute_batch("COMMIT").unwrap();
    for number in [1, 999, 1000, 1001] {
        said(&ledger, &long(number), "user");
    }
    for last in [1, 999, 1000, 1001] {
        let sessions = ["sess-1", &long(last)];
        let done = by_sessions(&ledger, &note, &sessions).map(|note| note.probation);
        assert_eq!(done, Err("ERR_APPROVAL_REQUIRED"), "{last}");
    }
}

#[test]
fn a_person_may_think_again_and_nobody_else_may() {
    let (_home, ledger, note) = with_sessions();
    let claim = &note.content_sha256;
    let both = ["sess-1".to_owned(), "sess-2".to_owned()];
    let code = |done: harness_ledger::Result<NoteRecord>| done.unwrap_err().code();
    let yes = |by| memory::approve(&ledger, "note-port", claim, by);
    let no = |by| memory::reject(&ledger, "note-port", claim, "όχι", by);
    assert_eq!(code(yes(By::System)), "ERR_APPROVAL_REQUIRED");
    no(By::System).unwrap();
    for by in [By::Sessions(&both), By::System] {
        assert_eq!(code(yes(by)), "ERR_INVALID_TRANSITION", "{by:?}");
    }
    assert_eq!(
        code(no(By::Owner)),
        "ERR_INVALID_TRANSITION",
        "twice the same"
    );
    yes(By::Owner).unwrap();
    assert_eq!(seen_by_the_ai(&ledger), ["note-port"]);
    assert_eq!(code(yes(By::Owner)), "ERR_INVALID_TRANSITION");
    assert_eq!(code(no(By::System)), "ERR_INVALID_TRANSITION");
    // Taking a yes back works at once.
    no(By::Owner).unwrap();
    assert!(seen_by_the_ai(&ledger).is_empty());
    let changed = ledger.write(|tx| {
        tx.execute("UPDATE memory_decisions SET decision = 'confirmed'", [])?;
        Ok(())
    });
    assert!(changed.is_err(), "a decision stays as it was taken");
}

#[test]
fn a_note_that_was_turned_down_corrects_nothing() {
    let (_home, ledger) = fresh();
    put(
        &ledger,
        &note("10_episodic/old.md", "Θύρα", "Η θύρα είναι 4470."),
    );
    let wrong = put(
        &ledger,
        &NoteDraft {
            replaces: vec!["note-old".into()],
            ..note("10_episodic/wrong.md", "Θύρα", "Η θύρα είναι 22.")
        },
    );
    assert_eq!(seen_by_the_ai(&ledger), ["note-wrong"]);
    memory::reject(
        &ledger,
        "note-wrong",
        &wrong.content_sha256,
        "όχι",
        By::Owner,
    )
    .unwrap();
    assert_eq!(seen_by_the_ai(&ledger), ["note-old"]);
}

#[test]
fn a_person_may_turn_down_a_note_that_needed_no_yes() {
    let (_home, ledger) = fresh();
    let day = put(
        &ledger,
        &note("10_episodic/day.md", "Θύρα", "ένα λάθος της ημέρας"),
    );
    let claim = &day.content_sha256;
    let done = memory::approve(&ledger, "note-day", claim, By::Owner);
    assert_eq!(done.unwrap_err().code(), "ERR_INVALID_TRANSITION");
    let done = memory::reject(&ledger, "note-day", claim, "όχι", By::System);
    assert_eq!(done.unwrap_err().code(), "ERR_INVALID_TRANSITION");
    memory::reject(&ledger, "note-day", claim, "όχι", By::Owner).unwrap();
    assert!(seen_by_the_ai(&ledger).is_empty());
}
