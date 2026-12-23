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
    let mut contract = contract(run, &session, "Άσκηση", &[("tests", true)]);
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

/// `passed` of eight small changes, and all of eight without a solution. The runs have this beginning in their names.
fn measured(ledger: &Ledger, prefix: &str, passed: u32) -> Value {
    let mut attempts = Vec::new();
    for (family, good) in [("small_change", passed), ("no_solution", 8)] {
        for exercise in 0..8_u32 {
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
        "suite": {"version": "1", "sha256": "a".repeat(64), "seed": "0123456789abcdef".repeat(4)},
        "measured_utc": "2026-12-23T17:59:00.000Z",
        "harness_version": "0.1.0",
        "speed": {"ttft_ms": 12.5, "tokens_per_second": null, "at_once": []},
        "results": [
            {"task_family": "small_change", "attempts": 8, "passed": passed, "lower_bound": lower_bound(passed, 8)},
            {"task_family": "no_solution", "attempts": 8, "passed": 8, "lower_bound": lower_bound(8, 8)},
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
        (8, 8, 0.6756),
        (7, 8, 0.5291),
        (6, 8, 0.4093),
        (5, 5, 0.5655),
        (0, 8, 0.0),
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
    let given = measured(&ledger, "a", 7);
    assert_eq!(ability::record(&ledger, &given).unwrap().kept, 1);
    drop(ledger);
    let found = newest(&open_at(&home.ledger_path()));
    assert_eq!(found.receipt, given);
    assert_eq!(found.age_seconds(START_MS), Some(60));
    assert_eq!(found.age_seconds(START_MS - 3_600_000), None);
    assert_eq!(found.lowered, None);
}

#[test]
fn a_result_belongs_to_one_exact_model() {
    let (_home, ledger) = fresh();
    let given = measured(&ledger, "a", 8);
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
    let changes: [(&str, &str, Value); 9] = [
        ("/results/0/passed", "/results/0", json!(8)),
        ("/results/0/attempts", "/results/0", json!(9)),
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
        "task_family": "small_change", "attempts": 7, "passed": 6, "lower_bound": lower_bound(6, 7),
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
    let good = measured(&ledger, "a", 8);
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
    let mut honest = measured(&ledger, "b", 7);
    honest["attempts"][7]["run_id"] = json!("gave-up");
    ability::record(&ledger, &honest).unwrap();
}

#[test]
fn a_run_counts_once_also_when_its_receipt_is_gone() {
    let (home, ledger) = fresh();
    let first = measured(&ledger, "a", 8);
    ability::record(&ledger, &first).unwrap();
    let again = ability::record(&ledger, &first).unwrap_err();
    assert!(
        matches!(&again, LedgerError::ContractRule { path, .. } if path == "/attempts/0/run_id")
    );
    for number in 0..KEPT {
        let next = measured(&ledger, &format!("n{number}"), 8);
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
    ability::record(&ledger, &measured(&ledger, "a", 8)).unwrap();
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
    ability::record(&ledger, &measured(&ledger, "b", 8)).unwrap();
    assert_eq!(newest(&ledger).lowered, None);
}

#[test]
fn a_damaged_receipt_is_an_error_and_not_a_model_that_was_never_measured() {
    let (home, ledger) = fresh();
    ability::record(&ledger, &measured(&ledger, "a", 8)).unwrap();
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
    ] {
        raw(&home).execute(&sql, []).unwrap();
        let found = ability::standing(&ledger, &NAMED);
        assert!(
            matches!(found, Err(LedgerError::Corrupt(_))),
            "{sql}: {found:?}"
        );
    }
}

fn raw(home: &Home) -> rusqlite::Connection {
    rusqlite::Connection::open(home.ledger_path()).unwrap()
}
