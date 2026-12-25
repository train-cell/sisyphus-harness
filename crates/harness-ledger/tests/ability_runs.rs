//! What a run says about the exercise that a model got in it comes from its record (plan Appendix J2, decision 0002 "What a model may do").
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::exams::{EACH, Work, measured, ran, raw, work};
use common::{Home, fresh};
use harness_ledger::ability::runs::{Shown, Wanted, newest_run, shown};
use harness_ledger::{Ledger, LedgerError};
use harness_protocol::contracts_generated::run_generated::Surface;
use serde_json::json;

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
