//! A measurement leaves a row before the model gets its first exercise (plan Appendix J2, decision 0002 "What a model may do"). So nobody can
//! drop one that goes badly, and what a run says about an exercise comes from its record.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::exams::{
    EACH, NAMED, Work, attempts, begin, exam, finish, flipped, measured, newest, ran, raw, seed_of,
    work,
};
use common::{Home, START_MS, fresh, fresh_clocked};
use harness_ledger::ability::runs::{Shown, Wanted, newest_run, shown};
use harness_ledger::ability::{self, ModelRef, NewExam, Standing};
use harness_ledger::{Ledger, LedgerError, RandomIds, SystemClock};
use harness_protocol::contracts_generated::run_generated::Surface;
use serde_json::json;
use std::sync::Arc;

fn standing(ledger: &Ledger, version: &str) -> Standing {
    let model = ModelRef { version, ..NAMED };
    ability::standing(ledger, &model).unwrap()
}

const UNNAMED: NewExam<'static> = NewExam {
    version: "unreported-1",
    revision: None,
    ..exam("nameless", "")
};

#[test]
fn a_measurement_that_was_broken_off_counts_as_the_newest_one() {
    let (_home, ledger) = fresh();
    begin(&ledger, &exam("first", "rev-1"));
    assert_eq!(standing(&ledger, "rev-1"), Standing::Unfinished);
    assert_eq!(standing(&ledger, "rev-2"), Standing::Never);
    measured(&ledger, "a", EACH);
    assert!(matches!(standing(&ledger, "rev-1"), Standing::Measured(_)));

    begin(&ledger, &exam("other-version", "rev-2"));
    assert!(matches!(standing(&ledger, "rev-1"), Standing::Measured(_)));
    assert_eq!(standing(&ledger, "rev-2"), Standing::Unfinished);
    begin(&ledger, &exam("gone", "rev-1"));
    assert_eq!(standing(&ledger, "rev-1"), Standing::Unfinished);
    // Its owner has nothing to lower then.
    let lowered = ledger.write(|tx| ability::lower_in(&ledger, tx, &NAMED, 0, "όχι"));
    assert!(matches!(lowered, Err(LedgerError::NotFound(_))));
    // Another quantization of the same content is the same content.
    let other = ModelRef {
        quantization: None,
        ..NAMED
    };
    assert_eq!(
        ability::standing(&ledger, &other).unwrap(),
        Standing::Unfinished
    );
    // Only a new result helps.
    measured(&ledger, "b", 11);
    assert_eq!(newest(&ledger).receipt["results"][0]["passed"], json!(11));
}

#[test]
fn a_server_that_names_no_version_can_have_had_any_of_them() {
    let (_home, ledger) = fresh();
    measured(&ledger, "a", EACH);
    begin(&ledger, &UNNAMED);
    for version in ["rev-1", "rev-2", "unreported-1", "unreported-2"] {
        assert_eq!(
            standing(&ledger, version),
            Standing::Unfinished,
            "{version}"
        );
    }
    for other in [
        ModelRef {
            model_id: "qwen:9b",
            ..NAMED
        },
        ModelRef {
            provider_id: "other",
            ..NAMED
        },
    ] {
        assert_eq!(ability::standing(&ledger, &other).unwrap(), Standing::Never);
    }
    let done = attempts(&ledger, "n", EACH);
    finish(&ledger, "nameless", &seed_of("n"), &done, 0).unwrap();
    // With a result it says something about its own version only.
    assert!(matches!(standing(&ledger, "rev-1"), Standing::Measured(_)));
    assert_eq!(standing(&ledger, "unreported-2"), Standing::Another);
    let nameless = ModelRef {
        version: "unreported-1",
        ..NAMED
    };
    let Standing::Measured(found) = ability::standing(&ledger, &nameless).unwrap() else {
        panic!("it has its result");
    };
    assert_eq!(found.receipt["model"]["revision"], json!(null));
}

#[test]
fn a_version_says_honestly_who_named_it() {
    let (_home, ledger) = fresh();
    for (version, revision) in [
        ("rev-1", None),
        ("rev-1", Some("rev-2")),
        ("unreported-1", Some("unreported-1")),
    ] {
        let exam = NewExam {
            version,
            revision,
            ..UNNAMED
        };
        let error = ledger
            .write(|tx| ability::begin_in(&ledger, tx, &exam))
            .unwrap_err();
        assert!(
            matches!(&error, LedgerError::ContractRule { path, .. } if path == "/version"),
            "{version}: {error:?}"
        );
    }
    assert_eq!(standing(&ledger, "rev-1"), Standing::Never);
}

/// Up to migration 13 a program outside of the kernel said how a measurement went.
#[test]
fn a_receipt_from_before_gives_nothing() {
    let (home, ledger) = fresh();
    measured(&ledger, "a", EACH);
    drop(ledger);
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    raw.execute_batch(
        "ALTER TABLE ability_receipts DROP COLUMN exam_number;
         DROP TABLE ability_exams;
         DELETE FROM schema_migrations WHERE version = 14;
         PRAGMA user_version = 13;",
    )
    .unwrap();
    drop(raw);
    // The counting IDs of the other tests would begin at their first one again.
    let (clock, ids) = (Arc::new(SystemClock), Arc::new(RandomIds));
    let ledger = Ledger::open(&home.ledger_path(), clock, ids).unwrap();
    assert_eq!(standing(&ledger, "rev-1"), Standing::Before);
    assert_eq!(standing(&ledger, "rev-2"), Standing::Another);
    begin(&ledger, &exam("gone", "rev-1"));
    assert_eq!(standing(&ledger, "rev-1"), Standing::Unfinished);
    measured(&ledger, "b", EACH);
    assert!(matches!(standing(&ledger, "rev-1"), Standing::Measured(_)));
}

#[test]
fn a_clock_that_is_set_back_does_not_end_it_before_it_began() {
    let (_home, ledger, clock) = fresh_clocked();
    let runs_before = newest_run(&ledger).unwrap();
    let began = begin(&ledger, &exam("a", "rev-1"));
    clock.set(START_MS - 86_400_000);
    let done = attempts(&ledger, "a", EACH);
    let recorded = finish(&ledger, "a", &seed_of("a"), &done, runs_before).unwrap();
    assert_eq!(recorded.receipt["measured_utc"], json!(began.began_at));
    // The runs of a day before are still those of this measurement.
    assert_eq!(recorded.receipt["usage"]["output_tokens"], json!(120));
    clock.set(START_MS + 60_000);
    let next = measured(&ledger, "b", EACH);
    assert_eq!(
        next.receipt["measured_utc"],
        json!("2026-12-23T18:01:00.000Z")
    );
}

/// The disk of a person fills up in the middle of it.
#[test]
fn on_low_disk_nothing_begins_and_a_result_waits_for_space() {
    let (_home, ledger) = fresh();
    measured(&ledger, "a", EACH);
    let begins = || ledger.write(|tx| ability::begin_in(&ledger, tx, &exam("b", "rev-1")));
    ledger.set_min_free_bytes(u64::MAX);
    assert_eq!(begins().unwrap_err().code(), "ERR_LOW_DISK");
    // It never began, so the result of before still counts.
    assert!(matches!(standing(&ledger, "rev-1"), Standing::Measured(_)));

    ledger.set_min_free_bytes(0);
    let runs_before = begins().unwrap().runs_before;
    let done = attempts(&ledger, "b", 11);
    ledger.set_min_free_bytes(u64::MAX);
    let ends = || finish(&ledger, "b", &seed_of("b"), &done, runs_before);
    assert_eq!(ends().unwrap_err().code(), "ERR_LOW_DISK");
    assert_eq!(standing(&ledger, "rev-1"), Standing::Unfinished);

    ledger.set_min_free_bytes(0);
    ends().unwrap();
    assert_eq!(newest(&ledger).receipt["results"][0]["passed"], json!(11));
}

const WANTED: Wanted<'static> = Wanted {
    provider_id: "local",
    model_id: "qwen:27b",
    version: "rev-1",
    quantization: Some("Q4"),
    goal: "Διόρθωσε το άθροισμα",
    most_tokens: 1_000,
    most_wall_ms: 60_000,
    runs_before: 0,
};

/// A run that counts for `WANTED`.
fn fitting(run: &str) -> Work<'_> {
    Work {
        goal: WANTED.goal.into(),
        ..work(run)
    }
}

fn why(ledger: &Ledger, run: &str, wanted: &Wanted<'_>) -> String {
    match shown(ledger, run, wanted).unwrap_err() {
        LedgerError::ContractRule { path, message } if path == "/run_id" => message,
        other => panic!("{run}: {other:?}"),
    }
}

#[test]
fn a_run_shows_its_own_record() {
    let (_home, ledger) = fresh();
    ran(
        &ledger,
        &Work {
            answers: vec![1, 3, 2],
            ..fitting("good")
        },
    );
    let seen = shown(&ledger, "good", &WANTED).unwrap();
    assert_eq!(
        seen,
        Shown {
            root: "/Users/example/project".into(),
            project_id: "model-measurement".into(),
            ended: None,
            calls_together: 3,
            last_answer: vec!["evidence://answer-2".into()],
            spoiled: None,
        }
    );
    ran(
        &ledger,
        &Work {
            answers: vec![],
            end: Some("failed"),
            ..fitting("silent")
        },
    );
    let seen = shown(&ledger, "silent", &WANTED).unwrap();
    assert_eq!(seen.ended.as_deref(), Some("checks_failed"));
    assert_eq!((seen.calls_together, seen.last_answer), (0, vec![]));
    // Two runs have had the exercise since it was handed out.
    let spoiled = seen.spoiled.unwrap();
    assert!(spoiled.contains("more than once"), "{spoiled}");
}

#[test]
fn a_run_that_says_nothing_about_the_exercise_is_refused() {
    let (_home, ledger) = fresh();
    ran(&ledger, &fitting("yesterday"));
    let runs_before = newest_run(&ledger).unwrap();
    let wanted = Wanted {
        runs_before,
        ..WANTED
    };
    let version = |version: &str, quantization: serde_json::Value| (json!(version), quantization);
    let ours = || version("rev-1", json!("Q4"));
    for (work, reason) in [
        (
            Work {
                surface: Surface::Tui,
                ..fitting("of-a-person")
            },
            "no measurement",
        ),
        (
            Work {
                project: "project-one",
                ..fitting("of-another-evaluation")
            },
            "no measurement",
        ),
        (
            Work {
                model: "local/qwen:9b",
                ..fitting("of-another-model")
            },
            "another model",
        ),
        (
            Work {
                goal: format!("{} ", WANTED.goal),
                ..fitting("one-letter-more")
            },
            "another task",
        ),
        (
            Work {
                tokens: Some(1_001),
                ..fitting("more-tokens")
            },
            "allowed more",
        ),
        (
            Work {
                wall_ms: Some(60_001),
                ..fitting("more-time")
            },
            "allowed more",
        ),
        (
            Work {
                tokens: None,
                ..fitting("without-a-limit")
            },
            "allowed more",
        ),
        (
            Work {
                end: None,
                ..fitting("still-works")
            },
            "has not ended",
        ),
        (
            Work {
                setups: vec![],
                ..fitting("never-asked-a-model")
            },
            "this version",
        ),
        (
            Work {
                setups: vec![version("rev-2", json!("Q4"))],
                ..fitting("another-version")
            },
            "this version",
        ),
        (
            Work {
                setups: vec![version("rev-2", json!("Q4")), ours()],
                ..fitting("another-version-first")
            },
            "this version",
        ),
        (
            Work {
                setups: vec![ours(), version("rev-2", json!("Q4"))],
                ..fitting("two-versions")
            },
            "this version",
        ),
        (
            Work {
                setups: vec![version("rev-1", json!("Q8"))],
                ..fitting("another-quantization")
            },
            "this version",
        ),
        (
            Work {
                setups: vec![version("rev-1", json!(null))],
                ..fitting("no-quantization")
            },
            "this version",
        ),
    ] {
        ran(&ledger, &work);
        let said = why(&ledger, work.run, &wanted);
        assert!(said.contains(reason), "{}: {said}", work.run);
    }
    assert!(why(&ledger, "yesterday", &wanted).contains("older than its exercise"));
    assert!(why(&ledger, "nobody", &wanted).contains("no such run"));
    // The same run counts when nothing is wrong with it.
    shown(&ledger, "yesterday", &WANTED).unwrap();
}

/// `python/tests/harness_eval/ability/test_one_try.py` does the same through the kernel. No program of ours lets a run of a measurement
/// have helpers, and the record shows it when another one does.
#[test]
fn a_run_that_had_help_or_a_second_chance_spoils_its_exercise() {
    let spoiled = |works: &[Work<'_>], more: &dyn Fn(&Home, &Ledger)| {
        let (home, ledger) = fresh();
        for work in works {
            ran(&ledger, work);
        }
        more(&home, &ledger);
        let seen = shown(&ledger, "it", &WANTED).unwrap();
        seen.spoiled.unwrap_or_default().to_owned()
    };
    let nothing = |_: &Home, _: &Ledger| ();
    let ours = ("local", "qwen:27b");
    let it = |asks: &[(&'static str, &'static str)]| Work {
        asks: asks.to_vec(),
        ..fitting("it")
    };
    let of_a_person = Work {
        surface: Surface::Tui,
        ..work("a-person")
    };
    let of_another = Work {
        model: "local/qwen:9b",
        ..work("another-model")
    };
    // What a person does beside it, and the measurement of another model, are no second try.
    assert_eq!(
        spoiled(&[of_a_person, it(&[ours, ours]), of_another], &nothing),
        ""
    );
    let rehearsal = Work {
        goal: "The same in other words".into(),
        ..work("rehearsal")
    };
    let twice = (json!("rev-1"), json!("Q4"));
    let again = Work {
        setups: vec![twice.clone(), twice],
        ..fitting("it")
    };
    for (works, reason) in [
        (vec![rehearsal, it(&[ours])], "more than once"),
        (vec![again], "a second worker"),
        (vec![it(&[])], "nothing shows"),
        (vec![it(&[ours, ("local", "qwen:9b")])], "another model"),
        (vec![it(&[ours, ("other", "qwen:27b")])], "another model"),
        (vec![it(&[("other", "qwen:27b")])], "another model"),
    ] {
        let said = spoiled(&works, &nothing);
        assert!(said.contains(reason), "{reason}: {said}");
    }
    let helped = |home: &Home, ledger: &Ledger| {
        let helper = Work {
            model: "other/big",
            asks: vec![("other", "big")],
            ..work("helper")
        };
        ran(ledger, &helper);
        let below = "UPDATE runs SET parent_run_id = 'it' WHERE run_id = 'helper'";
        raw(home).execute(below, []).unwrap();
    };
    assert!(spoiled(&[it(&[ours])], &helped).contains("another model"));
    // Budget that names no model, as rows of old builds do.
    let unnamed = |home: &Home, _: &Ledger| {
        raw(home)
            .execute("UPDATE budget_entries SET model_id = NULL", [])
            .unwrap();
    };
    assert!(spoiled(&[it(&[ours])], &unnamed).contains("another model"));
}

#[test]
fn a_helper_of_another_run_and_a_run_that_counted_before_are_refused() {
    let (home, ledger) = fresh();
    ran(&ledger, &fitting("above"));
    ran(&ledger, &fitting("helper"));
    raw(&home)
        .execute(
            "UPDATE runs SET parent_run_id = 'above' WHERE run_id = 'helper'",
            [],
        )
        .unwrap();
    assert!(why(&ledger, "helper", &WANTED).contains("for another one"));
    let before = measured(&ledger, "a", EACH);
    let used = before.receipt["attempts"][0]["run_id"].as_str().unwrap();
    let goal = format!("Άσκηση {used}");
    let same = Wanted {
        goal: &goal,
        ..WANTED
    };
    assert!(why(&ledger, used, &same).contains("earlier measurement"));
}

/// A row that is broken off has to stay the newest one. One wrong bit in its number would put it below an older and better one, and one
/// in the name of its model would make it one of somebody else.
#[test]
fn no_wrong_bit_hides_a_measurement_that_was_broken_off() {
    for last in [exam("gone", "rev-1"), UNNAMED] {
        let (home, ledger) = fresh();
        for name in ["off-1", "off-2", "off-3"] {
            begin(&ledger, &exam(name, "rev-1"));
        }
        measured(&ledger, "good", EACH);
        // Their numbers are free then, as after many measurements.
        raw(&home)
            .execute("DELETE FROM ability_exams WHERE receipt_number IS NULL", [])
            .unwrap();
        begin(&ledger, &last);
        assert_eq!(standing(&ledger, "rev-1"), Standing::Unfinished);
        for (what, found) in flipped(&home, &ledger, "ability_exams", "exam_number", 5) {
            assert_eq!(found, Standing::Unfinished, "{what}");
        }
    }
}

/// What does not read can have been about any model, so it stands for each of them until that one is measured again.
#[test]
fn a_new_measurement_helps_its_own_model_after_a_wrong_bit() {
    let (home, ledger) = fresh();
    let small = ModelRef {
        model_id: "qwen:9b",
        ..NAMED
    };
    let of_small = |exam_id| NewExam {
        model_id: "qwen:9b",
        ..exam(exam_id, "rev-1")
    };
    measured(&ledger, "a", EACH);
    begin(&ledger, &of_small("gone"));
    raw(&home)
        .execute(
            "UPDATE ability_exams SET model_id = 'qwen:9c' WHERE exam_id = 'gone'",
            [],
        )
        .unwrap();
    let is_damaged = |model| {
        let found = ability::standing(&ledger, model);
        assert!(matches!(found, Err(LedgerError::Corrupt(_))), "{found:?}");
    };
    is_damaged(&NAMED);
    is_damaged(&small);
    measured(&ledger, "b", EACH);
    assert!(matches!(standing(&ledger, "rev-1"), Standing::Measured(_)));
    // Its measurement that was broken off is not forgotten because somebody has measured another model.
    is_damaged(&small);
    begin(&ledger, &of_small("again"));
    assert_eq!(
        ability::standing(&ledger, &small).unwrap(),
        Standing::Unfinished
    );
    assert!(matches!(standing(&ledger, "rev-1"), Standing::Measured(_)));
}
