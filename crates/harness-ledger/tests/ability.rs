//! What a model can do, as it was measured (plan Appendix J2, J3): a receipt counts only when the runs behind it say the same.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{
    Home, START_MS, contract, fresh, fresh_clocked, open_at, receipt, runs::event, runs::key,
};
use harness_ledger::ability::{self, KEPT, ModelRef, PROJECT, Standing, lower_bound};
use harness_ledger::runs::{self, FinishRun, SubmitRun, TransitionRun};
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::{Ledger, LedgerError};
use harness_protocol::contracts_generated::run_generated::{RunMode, RunState, Surface};
use rusqlite::{params, types::Value as SqlValue};
use serde_json::{Value, json};

const MODEL: &str = "local/qwen:27b";
const NAMED: ModelRef<'static> = ModelRef {
    provider_id: "local",
    model_id: "qwen:27b",
    version: "rev-1",
    quantization: Some("Q4"),
};

/// A run that a model did for a measurement, and that ended like this.
fn ran(ledger: &Ledger, run: &str, model: &str, surface: Surface, end: Option<&str>) {
    let version = Some("rev-1");
    ran_as(ledger, run, model, surface, end, PROJECT, version);
}

/// The same, for this project and with this version of the model. A run without one has never begun to work.
fn ran_as(
    ledger: &Ledger,
    run: &str,
    model: &str,
    surface: Surface,
    end: Option<&str>,
    project: &str,
    version: Option<&str>,
) {
    let session = format!("s-{run}");
    let new = NewSession {
        session_id: Some(session.clone()),
        surface,
        mode: RunMode::AcceptEdits,
        model_profile: model.into(),
        project_id: Some(project.into()),
        repo_root: None,
        worktree_path: None,
        git_branch: None,
    };
    sessions::create(ledger, &new).unwrap();
    let goal = format!("Άσκηση {run}");
    let mut contract = contract(run, &session, &goal, &[("tests", true)]);
    contract.project.project_id.0 = project.parse().unwrap();
    let request = SubmitRun {
        key: key(&format!("submit-{run}")),
        contract,
        parent_run_id: None,
    };
    runs::submit_from(ledger, request, None).unwrap();
    for to in [RunState::Queued, RunState::Running, RunState::Verifying] {
        let step = TransitionRun {
            run_id: run.into(),
            lease_epoch: 0,
            to,
            reason: None,
        };
        runs::transition(ledger, &step).unwrap();
        if let (RunState::Running, Some(version)) = (to, version) {
            let mut setup = event(0, None, None, vec![]);
            setup.run_id = run.into();
            setup.draft.payload =
                json!({"phase": "setup", "model": model, "model_version": version});
            runs::append_event(ledger, &setup).unwrap();
        }
    }
    let Some(end) = end else { return };
    let outcome = if end == "succeeded" {
        "passed"
    } else {
        "failed"
    };
    let reason = (end != "succeeded").then_some("checks_failed");
    let finish = FinishRun {
        key: key(&format!("finish-{run}")),
        lease_epoch: 0,
        receipt: serde_json::from_value(receipt(run, end, reason, &[("tests", outcome)])).unwrap(),
    };
    runs::finish(ledger, &finish).unwrap();
}

/// Exercises of one kind.
const EACH: u32 = 12;

/// Another seed for each measurement.
fn seed_of(prefix: &str) -> String {
    let digits: String = prefix.bytes().map(|byte| format!("{byte:02x}")).collect();
    format!("{digits:0<64}")
}

/// `passed` of twelve small changes, and all of twelve without a solution. The runs have this beginning in their names.
fn measured(ledger: &Ledger, prefix: &str, passed: u32) -> Value {
    let mut attempts = Vec::new();
    for (family, good) in [("small_change", passed), ("no_solution", EACH)] {
        for exercise in 0..EACH {
            let run = format!("{prefix}-{family}-{exercise}");
            ran(ledger, &run, MODEL, Surface::Eval, Some("succeeded"));
            let is_good = exercise < good;
            let why = (!is_good).then_some("cases: 'μία' gave the value 2, which is not right");
            attempts.push(json!({
                "run_id": run, "task_family": family, "exercise": exercise, "passed": is_good, "why": why,
            }));
        }
    }
    json!({
        "format": "ability_receipt/1",
        "model": {"provider_id": "local", "model_id": "qwen:27b", "version": "rev-1", "revision": "rev-1", "quantization": "Q4"},
        "suite": {"version": "1", "sha256": "a".repeat(64), "seed": seed_of(prefix)},
        "measured_utc": "2026-12-23T18:00:00.000Z",
        "harness_version": "0.1.0",
        "speed": {"ttft_ms": 12.5, "tokens_per_second": null, "at_once": []},
        "results": [
            {"task_family": "small_change", "attempts": EACH, "passed": passed, "lower_bound": lower_bound(passed, EACH)},
            {"task_family": "no_solution", "attempts": EACH, "passed": EACH, "lower_bound": lower_bound(EACH, EACH)},
        ],
        "attempts": attempts,
        "usage": {"input_uncached_tokens": 10, "input_cached_tokens": 0, "output_tokens": 5, "cost_usd": null},
    })
}

/// Where a receipt is refused. Nothing of it stays.
fn refused(ledger: &Ledger, receipt: &Value) -> String {
    let path = match ability::record(ledger, receipt).unwrap_err() {
        LedgerError::ContractRule { path, .. } | LedgerError::Schema { path, .. } => path,
        other => panic!("{other:?}"),
    };
    assert_eq!(ability::standing(ledger, &NAMED).unwrap(), Standing::Never);
    path
}

fn newest(ledger: &Ledger) -> ability::Newest {
    match ability::standing(ledger, &NAMED).unwrap() {
        Standing::Measured(newest) => *newest,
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
fn a_receipt_comes_back_as_it_was_given() {
    let (home, ledger) = fresh();
    assert_eq!(ability::standing(&ledger, &NAMED).unwrap(), Standing::Never);
    let given = measured(&ledger, "a", 11);
    assert_eq!(ability::record(&ledger, &given).unwrap().kept, 1);
    drop(ledger);
    let found = newest(&open_at(&home.ledger_path()));
    assert_eq!(found.receipt, given);
    assert_eq!(found.age_seconds(START_MS + 60_000), Some(60));
    assert_eq!(found.age_seconds(START_MS - 3_600_000), None);
    assert_eq!(found.lowered, None);
}

#[test]
fn a_result_belongs_to_one_exact_model() {
    let (_home, ledger) = fresh();
    let given = measured(&ledger, "a", 12);
    ability::record(&ledger, &given).unwrap();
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
fn a_receipt_that_counts_wrong_is_refused() {
    let (_home, ledger) = fresh();
    let good = measured(&ledger, "a", 6);
    let changes: [(&str, &str, Value); 11] = [
        ("/results/0/passed", "/results/0", json!(12)),
        ("/results/0/attempts", "/results/0", json!(13)),
        ("/results/0/lower_bound", "/results/0", json!(0.9)),
        (
            "/results/1/task_family",
            "/results/1/task_family",
            json!("small_change"),
        ),
        (
            "/results/1/task_family",
            "/results/1/task_family",
            json!("large_change"),
        ),
        ("/attempts/6/passed", "/attempts/6/why", json!(true)),
        ("/attempts/0/passed", "/attempts/0/why", json!(false)),
        ("/attempts/1/exercise", "/attempts/1/exercise", json!(0)),
        (
            "/measured_utc",
            "/measured_utc",
            json!("2026-12-23T19:00:00Z"),
        ),
        // Before its first run nothing was measured.
        (
            "/measured_utc",
            "/measured_utc",
            json!("2026-12-23T17:59:59.999Z"),
        ),
        (
            "/measured_utc",
            "/measured_utc",
            json!("2001-01-01T00:00:00Z"),
        ),
    ];
    for (place, path, value) in changes {
        let mut wrong = good.clone();
        *wrong.pointer_mut(place).unwrap() = value.clone();
        assert_eq!(refused(&ledger, &wrong), path, "{place} = {value}");
    }
    // An attempt that went wrong was left out, and its number is missing.
    let mut nicer = good.clone();
    nicer["attempts"].as_array_mut().unwrap().remove(6);
    nicer["results"][0] = json!({
        "task_family": "small_change", "attempts": 11, "passed": 6, "lower_bound": lower_bound(6, 11),
    });
    assert_eq!(refused(&ledger, &nicer), "/results/0");
    let mut short = good.clone();
    short["results"].as_array_mut().unwrap().pop();
    assert_eq!(refused(&ledger, &short), "/results");
    let mut leveled = good.clone();
    leveled["level"] = json!(2);
    refused(&ledger, &leveled);
    ability::record(&ledger, &good).unwrap();
}

#[test]
fn a_run_that_proves_nothing_is_refused() {
    let (_home, ledger) = fresh();
    let good = measured(&ledger, "a", EACH);
    ran(
        &ledger,
        "of-a-person",
        MODEL,
        Surface::Tui,
        Some("succeeded"),
    );
    ran(
        &ledger,
        "of-another",
        "local/qwen:9b",
        Surface::Eval,
        Some("succeeded"),
    );
    let done = Some("succeeded");
    let work = |run, project, version| {
        ran_as(&ledger, run, MODEL, Surface::Eval, done, project, version);
    };
    work("of-another-evaluation", "project-one", Some("rev-1"));
    work("of-another-version", PROJECT, Some("rev-2"));
    work("never-asked-a-model", PROJECT, None);
    ran(&ledger, "still-works", MODEL, Surface::Eval, None);
    ran(&ledger, "gave-up", MODEL, Surface::Eval, Some("failed"));
    for run in [
        "of-a-person",
        "of-another",
        "of-another-evaluation",
        "of-another-version",
        "never-asked-a-model",
        "still-works",
        "gave-up",
        "nobody",
        "a-small_change-1",
    ] {
        let mut wrong = good.clone();
        wrong["attempts"][0]["run_id"] = json!(run);
        let at = refused(&ledger, &wrong);
        let twice = run == "a-small_change-1";
        assert_eq!(at, format!("/attempts/{}/run_id", u8::from(twice)), "{run}");
    }
    // A run that failed is fine for an exercise that did not pass.
    let mut honest = measured(&ledger, "b", 11);
    honest["attempts"][11]["run_id"] = json!("gave-up");
    ability::record(&ledger, &honest).unwrap();
}

/// A task that the model has seen before, or one that it got twice, says less than a new one.
#[test]
fn an_exercise_counts_once() {
    let (home, ledger) = fresh();
    let mut twice = measured(&ledger, "a", EACH);
    // Another run with the goal of the fourth attempt.
    ran(&ledger, "again", MODEL, Surface::Eval, Some("succeeded"));
    raw(&home)
        .execute(
            "UPDATE runs SET contract_json = replace(contract_json, 'Άσκηση again', 'Άσκηση a-small_change-3') WHERE run_id = 'again'",
            [],
        )
        .unwrap();
    twice["attempts"][7]["run_id"] = json!("again");
    assert_eq!(refused(&ledger, &twice), "/attempts/7/run_id");

    ability::record(&ledger, &measured(&ledger, "b", EACH)).unwrap();
    let path_of = |receipt: &Value| match ability::record(&ledger, receipt) {
        Err(LedgerError::ContractRule { path, .. }) => Some(path),
        Ok(_) => None,
        other => panic!("{other:?}"),
    };
    let mut known = measured(&ledger, "c", EACH);
    known["suite"]["seed"] = json!(seed_of("b"));
    assert_eq!(path_of(&known).as_deref(), Some("/suite/seed"));
    // The seed is remembered when its receipt is long gone.
    for number in 0..KEPT {
        assert_eq!(
            path_of(&measured(&ledger, &format!("n{number}"), EACH)),
            None
        );
    }
    assert_eq!(path_of(&known).as_deref(), Some("/suite/seed"));
    known["suite"]["seed"] = json!(seed_of("c"));
    assert_eq!(path_of(&known), None);
}

#[test]
fn a_run_counts_once_also_when_its_receipt_is_gone() {
    let (home, ledger) = fresh();
    let first = measured(&ledger, "a", EACH);
    ability::record(&ledger, &first).unwrap();
    let again = ability::record(&ledger, &first).unwrap_err();
    assert!(matches!(&again, LedgerError::ContractRule { path, .. } if path == "/suite/seed"));
    let mut first = first;
    first["suite"]["seed"] = json!(seed_of("another"));
    let again = ability::record(&ledger, &first).unwrap_err();
    assert!(
        matches!(&again, LedgerError::ContractRule { path, .. } if path == "/attempts/0/run_id")
    );
    for number in 0..KEPT {
        let next = measured(&ledger, &format!("n{number}"), EACH);
        assert_eq!(
            ability::record(&ledger, &next).unwrap().kept,
            KEPT.min(number + 2)
        );
    }
    let kept: u32 = raw(&home)
        .query_row("SELECT count(*) FROM ability_receipts", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(kept, KEPT);
    assert!(
        ability::record(&ledger, &first).is_err(),
        "its receipt is gone, and its runs are not new"
    );
}

#[test]
fn the_owner_can_lower_and_only_a_new_measurement_raises() {
    let (_home, ledger, clock) = fresh_clocked();
    let lower = |level, reason: &str| {
        ledger.write(|tx| ability::lower_in(&ledger, tx, &NAMED, level, reason))
    };
    assert!(matches!(lower(0, "no"), Err(LedgerError::NotFound(_))));
    ability::record(&ledger, &measured(&ledger, "a", EACH)).unwrap();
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
    let mut again = measured(&ledger, "b", EACH);
    again["measured_utc"] = json!("2026-12-23T18:00:01.000Z");
    ability::record(&ledger, &again).unwrap();
    assert_eq!(newest(&ledger).lowered, None);
}

#[test]
fn a_damaged_receipt_is_an_error_and_not_a_model_that_was_never_measured() {
    let (home, ledger) = fresh();
    ability::record(&ledger, &measured(&ledger, "a", EACH)).unwrap();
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
    let given = measured(&ledger, "a", 9);
    ability::record(&ledger, &given).unwrap();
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
    ability::record(&ledger, &measured(&ledger, "a", EACH)).unwrap();
    let bad = measured(&ledger, "b", 2);
    ability::record(&ledger, &bad).unwrap();
    for (table, number) in [
        ("ability_receipts", 2),
        ("ability_receipts", 1),
        ("ability_seeds", 2),
        ("ability_seeds", 1),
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
    ability::record(&ledger, &measured(&ledger, "c", EACH)).unwrap();
    assert_eq!(newest(&ledger).receipt["results"][0]["passed"], json!(EACH));
}

#[test]
fn a_new_measurement_helps_also_when_a_number_is_wrong() {
    let (home, ledger) = fresh();
    ability::record(&ledger, &measured(&ledger, "a", 2)).unwrap();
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
        ability::record(&ledger, &measured(&ledger, seed, EACH)).unwrap();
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
    ability::record(&ledger, &measured(&ledger, "a", EACH)).unwrap();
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
