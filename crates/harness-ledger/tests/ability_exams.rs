//! A measurement leaves a row before the model gets its first exercise (plan Appendix J2, decision 0002 "What a model may do"). So nobody can
//! drop one that goes badly, and what a run says about an exercise comes from its record.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::exams::{
    EACH, NAMED, attempts, begin, end, exam, finish, flipped, judged, measured, newest, ran, raw,
    seed_of, work,
};
use common::{START_MS, fresh, fresh_clocked};
use harness_ledger::ability::runs::newest_run;
use harness_ledger::ability::{self, KEPT, Measurement, ModelRef, NewExam, Standing};
use harness_ledger::{Ledger, LedgerError, RandomIds, SystemClock};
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

/// The measurements that count for `NAMED`, the newest first: whether each has its result, how many exercises it had, and how many passed.
fn counted(ledger: &Ledger) -> Vec<(bool, usize, usize)> {
    let told = |one: &Measurement| {
        let passed = one.verdicts.iter().filter(|verdict| verdict.passed);
        (one.has_result, one.verdicts.len(), passed.count())
    };
    newest(ledger).measurements.iter().map(told).collect()
}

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
        "ALTER TABLE budget_entries DROP COLUMN key_name;
         DROP TABLE token_pairs;
         ALTER TABLE cron_jobs DROP COLUMN paused_utc;
         ALTER TABLE cron_jobs DROP COLUMN paused_by;
         DROP TABLE jobs;
         DROP TABLE conformance_receipts;
         DROP TABLE flag_uses;
         DROP TABLE wished_trials;
         DROP TABLE economy_pauses;
         DROP INDEX idx_budget_unread;
         DROP TABLE restores;
         DROP TABLE drift_checks;
         DROP TABLE good_states;
         DROP TABLE brake_releases;
         DROP TABLE change_ends;
         DROP TABLE shadow_choices;
         DROP TABLE session_versions;
         DROP TABLE undos;
         DROP TABLE rollouts;
         DROP TABLE critic_questions;
         DROP TABLE gate_decisions;
         DROP INDEX idx_experiment_candidate;
         ALTER TABLE experiments DROP COLUMN candidate_id;
         DROP INDEX idx_validation_batch;
         DROP INDEX idx_validation_candidate;
         ALTER TABLE validation_queries DROP COLUMN suite_sha256;
         ALTER TABLE arena_runs DROP COLUMN journal_sha256;
         ALTER TABLE arena_runs DROP COLUMN told_utc;
         ALTER TABLE evolution_candidates DROP COLUMN is_untried;
         ALTER TABLE ability_receipts DROP COLUMN exam_number;
         ALTER TABLE organ_metrics DROP COLUMN state_before;
         DROP TABLE ability_exams;
         DELETE FROM schema_migrations WHERE version >= 14;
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

/// Whoever breaks off a measurement does not get rid of what it has shown, and a good one after it does not either.
#[test]
fn each_verdict_stays_from_the_moment_when_it_was_given() {
    let (_home, ledger) = fresh();
    measured(&ledger, "a", 9);
    begin(&ledger, &exam("off", "rev-1"));
    let some = attempts(&ledger, "off", 1);
    judged(&ledger, "off", &some[..3]).unwrap();
    assert_eq!(standing(&ledger, "rev-1"), Standing::Unfinished);
    // Other exercises, another version and another model are not counted with these.
    let others = "b".repeat(64);
    for (exam_id, other) in [
        (
            "other-suite",
            NewExam {
                suite_sha256: &others,
                ..exam("other-suite", "rev-1")
            },
        ),
        ("other-version", exam("other-version", "rev-2")),
        (
            "other-model",
            NewExam {
                model_id: "qwen:9b",
                ..exam("other-model", "rev-1")
            },
        ),
    ] {
        begin(&ledger, &other);
        judged(&ledger, exam_id, &some[3..5]).unwrap();
    }
    measured(&ledger, "b", EACH);
    assert_eq!(
        counted(&ledger),
        [(true, 24, 24), (false, 3, 1), (true, 24, 21)]
    );
}

#[test]
fn a_result_has_exactly_the_verdicts_that_were_written_down() {
    let (_home, ledger) = fresh();
    begin(&ledger, &exam("a", "rev-1"));
    let given = attempts(&ledger, "a", 2);
    judged(&ledger, "a", &given).unwrap();
    let mut better = given.clone();
    better[5].why = None;
    for other in [&better[..], &given[..23], &[]] {
        let error = end(&ledger, "a", &seed_of("a"), other, 0).unwrap_err();
        let is_told =
            matches!(&error, LedgerError::ContractRule { path, .. } if path == "/attempts");
        assert!(is_told, "{error:?}");
    }
    end(&ledger, "a", &seed_of("a"), &given, 0).unwrap();
    // Nothing comes to a measurement that has its result.
    assert!(judged(&ledger, "a", &better[5..6]).is_err());
    assert_eq!(counted(&ledger), [(true, 24, 14)]);
}

#[test]
fn a_measurement_is_forgotten_when_it_is_old_and_many_came_after_it() {
    const DAY: i64 = 24 * 60 * 60 * 1000;
    let (home, ledger, clock) = fresh_clocked();
    let rows = || -> u32 {
        let count = "SELECT count(*) FROM ability_exams";
        raw(&home).query_row(count, [], |row| row.get(0)).unwrap()
    };
    begin(&ledger, &exam("off", "rev-1"));
    clock.advance(31 * DAY);
    measured(&ledger, "a", 2);
    assert_eq!(rows(), 2, "it is old, and hardly anything came after it");
    for number in 0..KEPT {
        measured(&ledger, &format!("n{number}"), 2);
    }
    // The broken one is gone. The first one with a result has no receipt any more, and it still counts.
    assert_eq!(rows(), KEPT + 1);
    assert_eq!(counted(&ledger).len(), KEPT as usize + 1);
}

/// What is older than it seems would count again.
#[test]
fn a_clock_that_was_set_back_makes_no_measurement_older_than_the_newest_run() {
    let (_home, ledger, clock) = fresh_clocked();
    ran(&ledger, &work("before"));
    clock.set(START_MS - 86_400_000);
    assert_eq!(
        begin(&ledger, &exam("a", "rev-1")).began_at,
        "2026-12-23T18:00:00.000Z"
    );
    ran(&ledger, &work("after"));
    assert_eq!(
        begin(&ledger, &exam("b", "rev-1")).began_at,
        "2026-12-22T18:00:00.000Z"
    );
}
