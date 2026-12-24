//! What a model can do, as it was measured (plan Appendix J2, J3): the ledger writes the receipt itself, and no damage makes a model better.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::exams::{
    EACH, NAMED, attempts, begin, exam, finish, measured, newest, ran, seed_of, work,
};
use common::{Home, START_MS, fresh, fresh_clocked, open_at};
use harness_ledger::ability::{self, KEPT, ModelRef, Standing, lower_bound, runs::newest_run};
use harness_ledger::{Ledger, LedgerError};
use rusqlite::{params, types::Value as SqlValue};
use serde_json::{Value, json};

/// Where a result is refused.
fn place<T: std::fmt::Debug>(result: Result<T, LedgerError>) -> String {
    match result.unwrap_err() {
        LedgerError::ContractRule { path, .. } | LedgerError::Schema { path, .. } => path,
        other => panic!("{other:?}"),
    }
}

#[test]
fn few_attempts_prove_little() {
    // The same numbers as in python/tests/harness_eval/ability/test_examiner.py.
    for (passed, attempts, least) in [
        (12, 12, 0.7575),
        (10, 12, 0.5520),
        (9, 12, 0.4677),
        (5, 5, 0.5655),
        (0, 12, 0.0),
        (0, 0, 0.0),
    ] {
        let found = lower_bound(passed, attempts);
        assert!(
            (found - least).abs() < 1e-4,
            "{passed} of {attempts}: {found}"
        );
    }
}

#[test]
fn the_ledger_writes_the_receipt_and_reads_the_same_again() {
    let (home, ledger) = fresh();
    assert_eq!(ability::standing(&ledger, &NAMED).unwrap(), Standing::Never);
    let recorded = measured(&ledger, "a", 11);
    let written = &recorded.receipt;
    assert_eq!(recorded.kept, 1);
    assert_eq!(
        written["results"],
        json!([
            {"task_family": "small_change", "attempts": 12, "passed": 11, "lower_bound": lower_bound(11, 12)},
            {"task_family": "no_solution", "attempts": 12, "passed": 12, "lower_bound": lower_bound(12, 12)},
        ])
    );
    assert_eq!(written["attempts"][11]["passed"], json!(false));
    assert_eq!(
        written["attempts"][11]["run_id"],
        json!("a-small_change-11")
    );
    assert_eq!(
        written["model"],
        json!({"provider_id": "local", "model_id": "qwen:27b", "version": "rev-1", "revision": "rev-1", "quantization": "Q4"})
    );
    // Of all 24 runs.
    assert_eq!(
        written["usage"],
        json!({"input_uncached_tokens": 240, "input_cached_tokens": 0, "output_tokens": 120, "cost_usd": 6.0})
    );
    drop(ledger);
    let found = newest(&open_at(&home.ledger_path()));
    assert_eq!(&found.receipt, written);
    assert_eq!(found.age_seconds(START_MS + 60_000), Some(60));
    assert_eq!(found.age_seconds(START_MS - 3_600_000), None);
    assert_eq!(found.lowered, None);
}

#[test]
fn what_one_run_does_not_know_is_not_known_for_all() {
    let (_home, ledger) = fresh();
    let mut before = work("before");
    before.usage["output_tokens"] = json!(7_000);
    ran(&ledger, &before);
    let runs_before = newest_run(&ledger).unwrap();
    begin(&ledger, &exam("a", "rev-1"));
    let mut speed = work("speed");
    speed.usage = json!({"input_uncached_tokens": 3, "input_cached_tokens": null, "output_tokens": 1, "cost_usd": null});
    ran(&ledger, &speed);
    let mut other = work("other");
    other.model = "local/other";
    ran(&ledger, &other);
    let done = attempts(&ledger, "a", EACH);
    let recorded = finish(&ledger, "a", &seed_of("a"), &done, runs_before).unwrap();
    // The run that looked at the speed is a part of it. One of before, and one of another model, are not.
    assert_eq!(
        recorded.receipt["usage"],
        json!({"input_uncached_tokens": 243, "input_cached_tokens": null, "output_tokens": 121, "cost_usd": null})
    );
}

#[test]
fn a_result_belongs_to_one_exact_model() {
    let (_home, ledger) = fresh();
    measured(&ledger, "a", 12);
    for other in [
        ModelRef {
            version: "rev-2",
            ..NAMED
        },
        ModelRef {
            version: "REV-1",
            ..NAMED
        },
        ModelRef {
            quantization: None,
            ..NAMED
        },
        ModelRef {
            quantization: Some("Q8"),
            ..NAMED
        },
    ] {
        let found = ability::standing(&ledger, &other).unwrap();
        assert_eq!(found, Standing::Another, "{other:?}");
    }
    for other in [
        ModelRef {
            model_id: "qwen:27B",
            ..NAMED
        },
        ModelRef {
            model_id: "qwen:27b ",
            ..NAMED
        },
        ModelRef {
            model_id: "qwеn:27b",
            ..NAMED
        }, // with a Cyrillic е
        ModelRef {
            provider_id: "other",
            ..NAMED
        },
    ] {
        let found = ability::standing(&ledger, &other).unwrap();
        assert_eq!(found, Standing::Never, "{other:?}");
    }
}

#[test]
fn a_result_with_a_hole_or_a_copy_is_refused_and_leaves_nothing() {
    let (home, ledger) = fresh();
    begin(&ledger, &exam("a", "rev-1"));
    let good = attempts(&ledger, "a", 6);
    let seed = seed_of("a");
    let refused = |attempts: &[ability::Attempt]| place(finish(&ledger, "a", &seed, attempts, 0));
    // An attempt that went wrong was left out, and its number is missing.
    let mut nicer = good.clone();
    nicer.remove(6);
    assert_eq!(refused(&nicer), "/results/0");
    let mut twice = good.clone();
    twice[1].exercise = 0;
    assert_eq!(refused(&twice), "/attempts/1/exercise");
    let mut again = good.clone();
    again[7].run_id = good[3].run_id.clone();
    assert_eq!(refused(&again), "/attempts/7/run_id");
    let mut unknown = good.clone();
    unknown[0].family = "fame".into();
    assert_eq!(refused(&unknown), "/results/0/task_family");
    let mut silent = good.clone();
    silent[6].why = Some(String::new());
    assert_eq!(refused(&silent), "/attempts/6/why");
    assert_eq!(refused(&[]), "/results");
    for table in ["ability_receipts", "ability_runs", "ability_seeds"] {
        let count = format!("SELECT count(*) FROM {table}");
        let rows: i64 = raw(&home).query_row(&count, [], |row| row.get(0)).unwrap();
        assert_eq!(rows, 0, "{table}");
    }
    finish(&ledger, "a", &seed, &good, 0).unwrap();
    assert_eq!(place(finish(&ledger, "a", &seed, &good, 0)), "/exam_id");
    let nobody = finish(&ledger, "nobody", &seed, &good, 0);
    assert!(matches!(nobody, Err(LedgerError::NotFound(_))));
}

/// Exercises that the model has seen before say less than new ones, and an old success is no new one.
#[test]
fn a_seed_and_a_run_count_once_also_when_their_receipt_is_gone() {
    let (home, ledger) = fresh();
    measured(&ledger, "a", EACH);
    let old = attempts(&ledger, "extra", EACH);
    let mut known = old.clone();
    known[0].run_id = "a-small_change-0".into();
    let both_are_refused = |exam_id: &str| {
        begin(&ledger, &exam(exam_id, "rev-2"));
        let known_seed = finish(&ledger, exam_id, &seed_of("a"), &old, 0);
        assert_eq!(place(known_seed), "/suite/seed");
        let known_run = finish(&ledger, exam_id, &seed_of("z"), &known, 0);
        assert_eq!(place(known_run), "/attempts/0/run_id");
    };
    both_are_refused("again");
    for number in 0..KEPT {
        let recorded = measured(&ledger, &format!("n{number}"), EACH);
        assert_eq!(recorded.kept, KEPT.min(number + 2));
    }
    let count = |table: &str| -> u32 {
        let sql = format!("SELECT count(*) FROM {table}");
        raw(&home).query_row(&sql, [], |row| row.get(0)).unwrap()
    };
    // The measurement `a` is forgotten, and so is the one without a result that is older than all that are kept.
    assert_eq!(
        (count("ability_receipts"), count("ability_exams")),
        (KEPT, KEPT)
    );
    both_are_refused("later");
}

#[test]
fn the_owner_can_lower_and_only_a_new_measurement_raises() {
    let (_home, ledger, clock) = fresh_clocked();
    let lower = |level, reason: &str| {
        ledger.write(|tx| ability::lower_in(&ledger, tx, &NAMED, level, reason))
    };
    assert!(matches!(lower(0, "no"), Err(LedgerError::NotFound(_))));
    measured(&ledger, "a", EACH);
    lower(1, "Δεν το εμπιστεύομαι ακόμη").unwrap();
    let found = newest(&ledger).lowered.unwrap();
    assert_eq!(
        (found.level, found.reason.as_str()),
        (1, "Δεν το εμπιστεύομαι ακόμη")
    );
    clock.advance(1_000);
    lower(0, "it broke a skill").unwrap();
    for level in [0, 1] {
        let error = lower(level, "again").unwrap_err();
        assert!(matches!(&error, LedgerError::ContractRule { path, .. } if path == "/level"));
    }
    let found = newest(&ledger).lowered.unwrap();
    assert_eq!(
        (found.level, found.lowered_at.as_str()),
        (0, "2026-12-23T18:00:01.000Z")
    );
    measured(&ledger, "b", EACH);
    assert_eq!(newest(&ledger).lowered, None);
}

#[test]
fn a_damaged_receipt_is_an_error_and_not_a_model_that_was_never_measured() {
    let (home, ledger) = fresh();
    measured(&ledger, "a", EACH);
    let whole: String = raw(&home)
        .query_row("SELECT receipt_json FROM ability_receipts", [], |row| {
            row.get(0)
        })
        .unwrap();
    let other = whole.replace("\"version\":\"rev-1\"", "\"version\":\"rev-0\"");
    assert_ne!(other, whole);
    for sql in [
        "UPDATE ability_receipts SET receipt_json = '{}'".to_owned(),
        "UPDATE ability_receipts SET receipt_json = 'no text'".to_owned(),
        "UPDATE ability_receipts SET receipt_json = CAST(x'ff' AS TEXT)".to_owned(),
        format!("UPDATE ability_receipts SET receipt_json = '{other}'"),
        format!("UPDATE ability_receipts SET receipt_json = '{whole}', measured_utc = 'soon'"),
        // One wrong bit in a digit of the month, and an old measurement of a model without a revision would look new.
        "UPDATE ability_receipts SET measured_utc = '2026-10-23T18:00:00.000Z'".to_owned(),
    ] {
        raw(&home).execute(&sql, []).unwrap();
        let found = ability::standing(&ledger, &NAMED);
        assert!(
            matches!(found, Err(LedgerError::Corrupt(_))),
            "{sql}: {found:?}"
        );
    }
}

/// The computer of the owner has no memory that repairs itself, and SQLite does not notice a wrong bit.
#[test]
fn no_wrong_bit_changes_what_a_model_has_shown() {
    let (home, ledger) = fresh();
    let given = measured(&ledger, "a", 9).receipt;
    let raw = raw(&home);
    raw.pragma_update(None, "synchronous", "off").unwrap();
    let whole = given.to_string().into_bytes();
    let part = given["results"].to_string();
    let from = whole
        .windows(part.len())
        .position(|text| text == part.as_bytes())
        .unwrap();
    let numbers = |receipt: &Value| -> Vec<(Value, Value, bool)> {
        let of = |one: &Value| {
            let bound = one["lower_bound"].as_f64().unwrap() >= 0.5;
            (one["attempts"].clone(), one["passed"].clone(), bound)
        };
        receipt["results"]
            .as_array()
            .unwrap()
            .iter()
            .map(of)
            .collect()
    };
    let mut read = 0;
    // Another sign than a digit makes a text that does not fit any more, and the other tests have those.
    let digits = (from..from + part.len()).filter(|at| whole[*at].is_ascii_digit());
    for at in digits {
        for bit in 0..8 {
            let mut wrong = whole.clone();
            wrong[at] ^= 1 << bit;
            raw.execute(
                "UPDATE ability_receipts SET receipt_json = CAST(?1 AS TEXT)",
                [&wrong],
            )
            .unwrap();
            match ability::standing(&ledger, &NAMED) {
                Err(LedgerError::Corrupt(_)) => {}
                Ok(Standing::Measured(found)) => {
                    read += 1;
                    let text = String::from_utf8_lossy(&wrong[from..from + part.len()]);
                    assert_eq!(numbers(&found.receipt), numbers(&given), "{text}");
                }
                other => panic!("{other:?}"),
            }
        }
    }
    // Only the last digits of a bound can differ without a meaning.
    assert!(read < 200, "{read}");
}

/// Turns every bit of every column of these rows, one after the other, and gives back what each gave that is not damage.
fn flipped(home: &Home, ledger: &Ledger, table: &str, number: i64) -> Vec<(String, Standing)> {
    let raw = raw(home);
    raw.execute_batch(
        "PRAGMA synchronous = off; PRAGMA foreign_keys = off; PRAGMA ignore_check_constraints = on;",
    )
    .unwrap();
    let statement = raw.prepare(&format!("SELECT * FROM {table}")).unwrap();
    let columns = statement.column_names();
    let mut read = Vec::new();
    for column in columns {
        let old: SqlValue = raw
            .query_row(
                &format!("SELECT {column} FROM {table} WHERE receipt_number = ?1"),
                [number],
                |row| row.get(0),
            )
            .unwrap();
        // The text of a receipt is long, and its numbers have a test of their own.
        let bits = match &old {
            SqlValue::Text(text) => text.len().min(120) * 8,
            SqlValue::Integer(_) => 63,
            _ => 0,
        };
        for bit in 0..bits {
            let new = match &old {
                SqlValue::Text(text) => {
                    let mut bytes = text.clone().into_bytes();
                    bytes[bit / 8] ^= 1 << (bit % 8);
                    SqlValue::Blob(bytes)
                }
                SqlValue::Integer(number) => SqlValue::Integer(number ^ (1 << bit)),
                other => panic!("{other:?}"),
            };
            let cast = if matches!(old, SqlValue::Text(_)) {
                "CAST(?1 AS TEXT)"
            } else {
                "?1"
            };
            let change = |new: &SqlValue, number: i64| {
                raw.execute(
                    &format!("UPDATE {table} SET {column} = {cast} WHERE receipt_number = ?2"),
                    params![new, number],
                )
            };
            change(&new, number).unwrap();
            match ability::standing(ledger, &NAMED) {
                Err(LedgerError::Corrupt(_)) => {}
                Ok(found) => read.push((format!("{table}.{column}, bit {bit}"), found)),
                Err(other) => panic!("{table}.{column}, bit {bit}: {other:?}"),
            }
            let now = match (&new, column) {
                (SqlValue::Integer(new), "receipt_number") => *new,
                _ => number,
            };
            change(&old, now).unwrap();
        }
    }
    read
}

#[test]
fn no_wrong_bit_brings_an_older_and_better_measurement_back() {
    let (home, ledger) = fresh();
    measured(&ledger, "a", EACH);
    let bad = measured(&ledger, "b", 2).receipt;
    for (table, number) in [
        ("ability_receipts", 2),
        ("ability_receipts", 1),
        ("ability_seeds", 2),
        ("ability_seeds", 1),
        ("ability_exams", 2),
        ("ability_exams", 1),
    ] {
        for (what, found) in flipped(&home, &ledger, table, number) {
            let Standing::Measured(found) = found else {
                panic!("{what}: {found:?}");
            };
            assert_eq!(found.receipt["results"], bad["results"], "{what}");
        }
    }
    // A damaged old one does no harm to a new measurement.
    raw(&home)
        .execute("UPDATE ability_receipts SET model_version = 'rev-3'", [])
        .unwrap();
    assert!(ability::standing(&ledger, &NAMED).is_err());
    measured(&ledger, "c", EACH);
    assert_eq!(newest(&ledger).receipt["results"][0]["passed"], json!(EACH));
}

#[test]
fn a_new_measurement_helps_also_when_a_number_is_wrong() {
    let (home, ledger) = fresh();
    measured(&ledger, "a", 2);
    for (seed, wrong) in [("b", 66_i64), ("c", -7), ("d", 1 << 40)] {
        let last = "SELECT max(receipt_number) FROM ability_seeds";
        raw(&home)
            .execute(
                &format!(
                    "UPDATE ability_seeds SET receipt_number = ?1 WHERE receipt_number = ({last})"
                ),
                [wrong],
            )
            .unwrap();
        assert!(ability::standing(&ledger, &NAMED).is_err(), "{wrong}");
        measured(&ledger, seed, EACH);
        assert_eq!(
            newest(&ledger).receipt["results"][0]["passed"],
            json!(EACH),
            "{wrong}"
        );
    }
}

#[test]
fn no_wrong_bit_takes_away_what_the_owner_has_lowered() {
    let (home, ledger) = fresh();
    measured(&ledger, "a", EACH);
    ledger
        .write(|tx| ability::lower_in(&ledger, tx, &NAMED, 0, "τρεις φορές στη σειρά"))
        .unwrap();
    for table in ["ability_lowered", "ability_receipts"] {
        for (what, found) in flipped(&home, &ledger, table, 1) {
            let Standing::Measured(found) = found else {
                panic!("{what}: {found:?}");
            };
            assert_eq!(found.lowered.map(|one| one.level), Some(0), "{what}");
        }
    }
    raw(&home)
        .execute("DELETE FROM ability_lowered", [])
        .unwrap();
    assert!(matches!(
        ability::standing(&ledger, &NAMED),
        Err(LedgerError::Corrupt(_))
    ));
}

fn raw(home: &Home) -> rusqlite::Connection {
    rusqlite::Connection::open(home.ledger_path()).unwrap()
}
