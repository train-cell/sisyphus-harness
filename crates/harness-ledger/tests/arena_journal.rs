//! The arena (registration before the first run, counted looks, outcome counts) and the promotion journal.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{START_MS, fresh, fresh_clocked};
use harness_ledger::arena::{
    self, Allowance, EndOfRun, Look, NewArenaRun, NewExperiment, NewResult, Split, Usage,
};
use harness_ledger::journal::{self, JournalState};
use serde_json::json;

#[test]
fn an_experiment_is_registered_once_before_its_first_run() {
    let (_home, ledger) = fresh();
    let experiment = NewExperiment {
        experiment_id: "exp-greek".into(),
        candidate_id: None,
        hypothesis: "Η αναζήτηση με τόνους βοηθά".into(),
        primary_outcome: "solved".into(),
        margin: 0.05,
        max_attempts: 2,
        stopping_rule: "μετά από 2 ερωτήματα".into(),
        scorer_sha256: common::hash_of("scorer"),
        registered_utc: "2026-12-23T18:00:00.000Z".into(),
        verdict: None,
    };
    arena::register(&ledger, &experiment).unwrap();
    assert_eq!(
        arena::register(&ledger, &experiment).unwrap_err().code(),
        "ERR_COMMAND_CONFLICT"
    );
    let early = NewArenaRun {
        arena_run_id: "run-early".into(),
        experiment_id: Some("exp-greek".into()),
        purpose: "candidate".into(),
        arm: "harness-v2".into(),
        model_id: "model-one".into(),
        suite_id: "suite-one".into(),
        suite_sha256: common::hash_of("suite"),
        started_utc: "2026-12-23T17:00:00.000Z".into(),
        settings: serde_json::json!({"temperature": 0}),
        cache_state: "unknown".into(),
        finished_utc: None,
        attempts: vec![],
        report: None,
    };
    assert_eq!(
        arena::record_run(&ledger, &early).unwrap_err().code(),
        "ERR_CONTRACT_RULE",
        "before the registration"
    );
    let on_time = NewArenaRun {
        arena_run_id: "run-one".into(),
        started_utc: "2026-12-23T19:00:00.000Z".into(),
        settings: serde_json::json!({"temperature": 0}),
        cache_state: "unknown".into(),
        finished_utc: None,
        attempts: vec![],
        report: None,
        ..early
    };
    arena::record_run(&ledger, &on_time).unwrap();
}

/// An experiment with this name, as the gate registers one.
fn experiment(name: &str, max_attempts: i64) -> NewExperiment {
    NewExperiment {
        experiment_id: name.into(),
        candidate_id: None,
        hypothesis: "h".into(),
        primary_outcome: "tokens".into(),
        margin: 0.1,
        max_attempts,
        stopping_rule: "s".into(),
        scorer_sha256: common::hash_of("s"),
        registered_utc: "2026-12-23T18:00:00.000Z".into(),
        verdict: None,
    }
}

#[test]
fn looks_are_counted_over_all_experiments_for_the_version_and_for_the_batch() {
    let (_home, ledger) = fresh();
    for name in ["exp-a", "exp-b"] {
        arena::register(&ledger, &experiment(name, 100)).unwrap();
    }
    arena::register(&ledger, &experiment("exp-one-look", 1)).unwrap();
    let allowance = Allowance {
        per_candidate: 1,
        per_batch: 2,
    };
    let look = |experiment: &str, split: Split, candidate: &str, batch: &str| {
        let look = Look {
            experiment_id: experiment.into(),
            split,
            candidate_sha256: common::hash_of(candidate),
            suite_sha256: common::hash_of(batch),
        };
        let asked = ledger.write(|tx| arena::look_in(&ledger, tx, &look, allowance));
        asked.map_err(|error| (error.code(), error.to_string()))
    };
    let (private, sealed) = (Split::PrivateValidation, Split::SealedConfirmation);
    assert_eq!(look("exp-a", private, "c1", "batch"), Ok(0));
    // Another name for the experiment gives no new look, and neither does another batch.
    for (experiment, batch) in [("exp-a", "batch"), ("exp-b", "batch"), ("exp-b", "other")] {
        let (code, text) = look(experiment, private, "c1", batch).unwrap_err();
        assert_eq!(code, "ERR_BUDGET_EXHAUSTED");
        assert!(text.contains("this version"), "{text}");
    }
    // The sealed tasks are counted for themselves.
    assert_eq!(look("exp-a", sealed, "c1", "sealed"), Ok(0));
    assert_eq!(look("exp-b", private, "c2", "batch"), Ok(1));
    let (_, text) = look("exp-b", private, "c3", "batch").unwrap_err();
    assert!(text.contains("this batch of tasks"), "{text}");
    assert_eq!(look("exp-one-look", private, "c4", "fresh"), Ok(0));
    let (_, text) = look("exp-one-look", private, "c5", "fresh").unwrap_err();
    assert!(text.contains("this experiment"), "{text}");
    assert_eq!(
        look("unknown", private, "c6", "fresh").unwrap_err().0,
        "ERR_NOT_FOUND"
    );
}

#[test]
fn a_run_ends_once_with_the_digest_of_its_journal() {
    let (_home, ledger) = fresh();
    arena::register(&ledger, &experiment("exp-end", 1)).unwrap();
    let run = NewArenaRun {
        arena_run_id: "run-end".into(),
        experiment_id: Some("exp-end".into()),
        purpose: "candidate".into(),
        arm: "harness-v2".into(),
        model_id: "model-one".into(),
        suite_id: "suite-one".into(),
        suite_sha256: common::hash_of("suite"),
        settings: json!({}),
        cache_state: "unknown".into(),
        started_utc: "2026-12-23T19:00:00.000Z".into(),
        finished_utc: None,
        attempts: vec![],
        report: None,
    };
    arena::record_run(&ledger, &run).unwrap();
    let end = |id: &str, time: &str, journal: &str| {
        let end = EndOfRun {
            arena_run_id: id.into(),
            finished_utc: time.into(),
            journal_sha256: journal.into(),
            report: Some(json!({"ok": true})),
        };
        arena::finish_run(&ledger, &end)
    };
    let (good, late) = (common::hash_of("journal"), "2026-12-23T20:00:00.000Z");
    for (id, time, journal, code) in [
        (
            "run-end",
            "2026-12-23T18:59:59.999Z",
            good.as_str(),
            "ERR_CONTRACT_RULE",
        ),
        ("run-end", late, "short", "ERR_SCHEMA_LENGTH"),
        ("run-none", late, good.as_str(), "ERR_NOT_FOUND"),
    ] {
        assert_eq!(
            end(id, time, journal).unwrap_err().code(),
            code,
            "{id} {time}"
        );
    }
    assert_eq!(end("run-end", late, &good).unwrap().journal_sha256, good);
    // Another journal for the same run would be another story about it.
    let again = end("run-end", late, &common::hash_of("a better one"));
    assert_eq!(again.unwrap_err().code(), "ERR_COMMAND_CONFLICT");
}

#[test]
fn arena_results_count_every_attempt_per_arm_and_an_outcome_is_one_of_four() {
    let (_home, ledger) = fresh();
    arena::register(
        &ledger,
        &NewExperiment {
            experiment_id: "exp-count".into(),
            candidate_id: None,
            hypothesis: "h".into(),
            primary_outcome: "solved".into(),
            margin: 0.1,
            max_attempts: 5,
            stopping_rule: "s".into(),
            scorer_sha256: common::hash_of("s"),
            registered_utc: "2026-12-23T18:00:00.000Z".into(),
            verdict: None,
        },
    )
    .unwrap();
    arena::record_run(
        &ledger,
        &NewArenaRun {
            arena_run_id: "run-a".into(),
            experiment_id: Some("exp-count".into()),
            purpose: "candidate".into(),
            arm: "arm-a".into(),
            model_id: "m".into(),
            suite_id: "suite".into(),
            suite_sha256: common::hash_of("suite"),
            started_utc: "2026-12-23T19:00:00.000Z".into(),
            settings: serde_json::json!({"temperature": 0}),
            cache_state: "unknown".into(),
            finished_utc: None,
            attempts: vec![],
            report: None,
        },
    )
    .unwrap();
    let result = |attempt: i64, task: &str, outcome: &str, cost: Option<f64>| NewResult {
        task_id: task.into(),
        repetition: 1,
        attempt,
        isolation: None,
        outcome: outcome.into(),
        turns: Some(2),
        tool_errors: Some(0),
        wall_ms: Some(900),
        evidence_sha256: common::hash_of(task),
        usage: Usage {
            input_uncached_tokens: None,
            input_cached_tokens: None,
            cache_write_tokens: None,
            output_tokens: Some(10),
            reasoning_tokens: None,
            cost_usd: cost,
            cost_source: None,
        },
    };
    arena::record_result(&ledger, "run-a", &result(1, "task-1", "solved", None)).unwrap();
    arena::record_result(&ledger, "run-a", &result(2, "task-2", "failed", Some(0.01))).unwrap();
    arena::record_result(&ledger, "run-a", &result(3, "task-3", "failed", None)).unwrap();
    assert_eq!(
        arena::record_result(&ledger, "run-a", &result(4, "task-1", "solved", None))
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT",
        "a task and repetition has one result"
    );
    assert_eq!(
        arena::record_result(&ledger, "run-a", &result(5, "task-4", "lost", None))
            .unwrap_err()
            .code(),
        "ERR_SCHEMA_ENUM"
    );
    let counts = arena::outcome_counts(&ledger, "exp-count").unwrap();
    assert!(counts.contains(&("arm-a".into(), "failed".into(), 2)));
    assert!(counts.contains(&("arm-a".into(), "solved".into(), 1)));
    // An undecided one may still be decided, and a decided one stays.
    for (verdict, wanted) in [
        ("undecided", None),
        ("better", None),
        ("worse", Some("ERR_COMMAND_CONFLICT")),
        ("undecided", Some("ERR_COMMAND_CONFLICT")),
    ] {
        let set = arena::set_verdict(&ledger, "exp-count", verdict);
        assert_eq!(set.err().map(|error| error.code()), wanted, "{verdict}");
    }
}

#[test]
fn a_switch_is_journaled_before_it_runs_and_recovery_compares_digests() {
    let (_home, ledger) = fresh();
    let old = common::hash_of("old");
    let new = common::hash_of("new");
    let prepared = journal::prepare(&ledger, "skill-greek-search", None, Some(&old), &new).unwrap();
    assert_eq!(prepared.state, JournalState::Prepared);
    let open = journal::open_rows(&ledger).unwrap();
    assert_eq!(open.len(), 1, "an unfinished switch is visible to recovery");
    let switched = journal::reconcile(&ledger, &prepared.journal_id, &new).unwrap();
    assert_eq!(switched.state, JournalState::Switched);
    let finalized =
        journal::move_to(&ledger, &prepared.journal_id, JournalState::Finalized).unwrap();
    assert_eq!(finalized.state, JournalState::Finalized);
    assert!(journal::open_rows(&ledger).unwrap().is_empty());
    assert_eq!(
        journal::move_to(&ledger, &prepared.journal_id, JournalState::Reverted)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn a_switch_that_found_the_old_digest_is_reverted_and_an_unknown_digest_needs_a_person() {
    let (_home, ledger) = fresh();
    let old = common::hash_of("old");
    let new = common::hash_of("new");
    let back = journal::prepare(&ledger, "a", None, Some(&old), &new).unwrap();
    assert_eq!(
        journal::reconcile(&ledger, &back.journal_id, &old)
            .unwrap()
            .state,
        JournalState::Reverted
    );
    let strange = journal::prepare(&ledger, "b", None, Some(&old), &new).unwrap();
    let human =
        journal::reconcile(&ledger, &strange.journal_id, &common::hash_of("by hand")).unwrap();
    assert_eq!(human.state, JournalState::NeedsReview);
    assert_eq!(journal::open_rows(&ledger).unwrap().len(), 1);
}

/// The good example of the contract: a finished run with its attempts and its report. It is kept whole or not at all.
#[test]
fn a_finished_run_of_the_contract_is_kept_with_its_attempts_and_its_report() {
    let (home, ledger, clock) = fresh_clocked();
    // One hour before the run of the example.
    clock.set(START_MS - 9 * 60 * 60 * 1000);
    let example = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../schemas/examples/arena-run/good/arena-run-candidate.json"
    );
    let example: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(example).unwrap()).unwrap();
    let run: NewArenaRun = serde_json::from_value(example["value"].clone()).unwrap();
    let experiment = NewExperiment {
        experiment_id: "exp-1".into(),
        candidate_id: None,
        hypothesis: "Το εργαλείο βοηθά".into(),
        primary_outcome: "solved".into(),
        margin: 0.05,
        max_attempts: 2,
        stopping_rule: "all tasks".into(),
        scorer_sha256: common::hash_of("scorer"),
        registered_utc: "2026-12-23T09:00:00Z".into(),
        verdict: None,
    };
    let registered = arena::register(&ledger, &experiment).unwrap();
    assert_eq!(registered.registered_utc, "2026-12-23T09:00:00.000Z");
    let rows = |sql: &str| -> String {
        rusqlite::Connection::open(home.ledger_path())
            .unwrap()
            .query_row(sql, [], |row| row.get(0))
            .unwrap()
    };
    let mut wrong = run.clone();
    wrong.attempts[1].outcome = "almost".into();
    match arena::record_run(&ledger, &wrong).unwrap_err() {
        harness_ledger::LedgerError::Schema { path, .. } => {
            assert_eq!(path, "/attempts/1/outcome");
        }
        other => panic!("{other}"),
    }
    let count =
        "SELECT (SELECT count(*) FROM arena_runs) || ' ' || (SELECT count(*) FROM arena_results)";
    assert_eq!(rows(count), "0 0", "nothing of a refused run is kept");

    let stored = arena::record_run(&ledger, &run).unwrap();
    assert_eq!(stored.started_utc, "2026-12-23T10:00:00.000Z");
    assert_eq!(
        stored.finished_utc.as_deref(),
        Some("2026-12-23T10:20:00.000Z")
    );
    assert_eq!(
        (&stored.attempts, &stored.report),
        (&run.attempts, &run.report)
    );
    assert_eq!(rows(count), "1 2");
    assert_eq!(
        rows("SELECT finished_utc || ' ' || report_json FROM arena_runs"),
        r#"2026-12-23T10:20:00.000Z {"solved":1,"timeout":1}"#
    );
    let counts = arena::outcome_counts(&ledger, "exp-1").unwrap();
    let outcomes: Vec<(&str, i64)> = counts.iter().map(|row| (row.1.as_str(), row.2)).collect();
    assert_eq!(outcomes, [("solved", 1), ("timeout", 1)]);
}

/// An interrupted attempt and its rerun share task and repetition, and both are kept, because every attempt counts. A result
/// is never made again, and a number is never used twice (decision D14).
#[test]
fn an_interrupted_attempt_and_its_rerun_are_both_kept_and_a_result_is_final() {
    let (home, ledger) = fresh();
    let run = NewArenaRun {
        arena_run_id: "run-again".into(),
        experiment_id: None,
        purpose: "baseline".into(),
        arm: "arm-a".into(),
        model_id: "m".into(),
        suite_id: "suite".into(),
        suite_sha256: common::hash_of("suite"),
        started_utc: "2026-12-23T19:00:00.000Z".into(),
        settings: json!({}),
        cache_state: "unknown".into(),
        finished_utc: None,
        attempts: vec![],
        report: None,
    };
    arena::record_run(&ledger, &run).unwrap();
    let result = |attempt: i64, task: &str, outcome: &str, wall: Option<&str>| NewResult {
        task_id: task.into(),
        repetition: 0,
        attempt,
        outcome: outcome.into(),
        isolation: wall.map(str::to_owned),
        turns: None,
        tool_errors: None,
        wall_ms: None,
        evidence_sha256: common::hash_of(task),
        usage: Usage {
            input_uncached_tokens: Some(900),
            input_cached_tokens: Some(0),
            cache_write_tokens: Some(600),
            output_tokens: Some(10),
            reasoning_tokens: None,
            cost_usd: None,
            cost_source: None,
        },
    };
    let record = |input: &NewResult| arena::record_result(&ledger, "run-again", input);
    record(&result(1, "task-1", "crashed", None)).unwrap();
    record(&result(2, "task-1", "crashed", None)).unwrap();
    let kept = record(&result(3, "task-1", "solved", Some("macos-sandbox-exec"))).unwrap();
    assert_eq!(kept.isolation.as_deref(), Some("macos-sandbox-exec"));
    for (again, why) in [
        (result(4, "task-1", "solved", None), "a second success"),
        (result(4, "task-1", "failed", None), "another result"),
        (
            result(2, "task-2", "solved", None),
            "a number that is taken",
        ),
    ] {
        let refused = record(&again).expect_err(why);
        assert_eq!(refused.code(), "ERR_COMMAND_CONFLICT", "{why}");
    }
    let zero = record(&result(0, "task-2", "solved", None)).unwrap_err();
    assert_eq!(zero.code(), "ERR_SCHEMA_RANGE");
    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let mut rows = connection
        .prepare(
            "SELECT attempt, outcome, isolation, cache_write_tokens FROM arena_results ORDER BY attempt",
        )
        .unwrap();
    let stored: Vec<(i64, String, Option<String>, i64)> = rows
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    let wall = Some("macos-sandbox-exec".to_owned());
    assert_eq!(
        stored,
        [
            (1, "crashed".to_owned(), None, 600),
            (2, "crashed".to_owned(), None, 600),
            (3, "solved".to_owned(), wall, 600),
        ]
    );
    // The same rules hold for a run that arrives as a whole.
    let whole = |attempts: Vec<NewResult>| {
        let run = NewArenaRun {
            arena_run_id: "run-whole".into(),
            finished_utc: Some("2026-12-23T20:00:00.000Z".into()),
            attempts,
            ..run.clone()
        };
        arena::record_run(&ledger, &run)
    };
    let twice = vec![
        result(1, "task-1", "failed", None),
        result(2, "task-1", "solved", None),
    ];
    assert_eq!(whole(twice).unwrap_err().code(), "ERR_CONTRACT_RULE");
    let again = vec![
        result(1, "task-1", "crashed", None),
        result(2, "task-1", "solved", None),
    ];
    assert_eq!(whole(again).unwrap().attempts.len(), 2);
}
