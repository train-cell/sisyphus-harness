//! What a change was expected to bring, beside what it brought (plan §10.1 step 10), on a real ledger with real sessions.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::hash_of;
use common::rollouts::{BAD, Day, GOOD, World, decision};
use harness_ledger::arena::{self, NewExperiment};
use harness_ledger::evolution::canary::Verdict;
use harness_ledger::evolution::candidates::CandidateStatus;
use harness_ledger::evolution::{contracts, gate, rollout};
use serde_json::{Value, json};

const PART: &str = "rule.greek";

fn result_of(world: &World, id: &str) -> Option<Value> {
    contracts::get(&world.ledger, id).unwrap().result
}

/// A trial that is good for `benefit`, and what the gate says of it. Each check is a name, a state and a number.
fn decided(world: &World, id: &str, benefit: &str, word: &str, checks: &[(&str, &str, Value)]) {
    let experiment = format!("plan-{id}");
    let new = NewExperiment {
        experiment_id: experiment.clone(),
        hypothesis: "Κρατά το έργο πριν από τη σύνοψη".into(),
        primary_outcome: benefit.into(),
        margin: 0.1,
        max_attempts: 100,
        stopping_rule: "every stage".into(),
        scorer_sha256: hash_of("judge"),
        registered_utc: "2026-10-01T00:00:00Z".into(),
        candidate_id: None,
        verdict: None,
    };
    arena::register(&world.ledger, &new).unwrap();
    let mut said = decision(&world.candidate(id), word, "automatic");
    said["experiment_id"] = json!(experiment);
    let checks = checks.iter().map(|(check, state, value)| {
        let code = if *state == "passed" { "PASS" } else { "REJECT_REGRESSION" };
        json!({"check": check, "state": state, "code": code, "text": "x", "value": value, "needed": null})
    });
    said["checks"] = checks.collect();
    world
        .write(|tx| gate::decide_in(&world.ledger, tx, &said, false))
        .unwrap();
}

#[test]
fn real_sessions_say_what_a_change_has_saved() {
    let world = World::new();
    world.propose("cand-1", PART, "cand-1", |new| {
        new.contract.expected_cost_delta = Some(-0.5);
    });
    let passed = [
        ("cost", "passed", json!(0.6)),
        ("benefit", "passed", json!(0.4)),
    ];
    decided(&world, "cand-1", "tokens", "accept", &passed);
    assert_eq!(result_of(&world, "cand-1"), None, "it has not ended");
    world.shadow("cand-1").unwrap();
    world.canary("cand-1").unwrap();
    let mut new = 0;
    for number in 0.. {
        let day = |arm: &str| Day {
            tokens: if arm == "new" { 800 } else { 1_000 },
            ..GOOD
        };
        new += u32::from(world.session(&format!("s-{number}"), "cand-1", day) == "new");
        if new == 20 {
            break;
        }
    }
    world.look("cand-1");
    world
        .switch(
            PART,
            Some("cand-1"),
            Some(&hash_of("v1")),
            &hash_of("cand-1"),
        )
        .unwrap();
    let found = result_of(&world, "cand-1").unwrap();
    // The trial said 40% less, and at work it was 20%.
    assert_eq!(found["expected_cost_delta"], -0.5);
    assert!((found["actual_cost_delta"].as_f64().unwrap() + 0.2).abs() < 1e-9);
    assert_eq!(
        found["actual_time_delta"],
        Value::Null,
        "nobody has measured it"
    );
    assert_eq!(found["regressions_seen"], 0);
    assert_eq!(found["fixes_confirmed"], 0, "a saving repairs nothing");
    assert!(found["notes"].as_str().unwrap().contains("20 sessions"));
    // An undo later does not make the measurement go away.
    world
        .switch(PART, None, Some(&hash_of("cand-1")), &hash_of("v1"))
        .unwrap();
    assert_eq!(world.status("cand-1"), CandidateStatus::RolledBack);
    assert_eq!(result_of(&world, "cand-1"), Some(found));
}

#[test]
fn a_change_that_the_gate_refuses_has_the_numbers_of_its_trial() {
    let world = World::new();
    world.propose("cand-1", PART, "cand-1", |_| {});
    let checks = [
        ("regression", "failed", json!(-0.2)),
        ("cost", "failed", json!(1.3)),
    ];
    decided(&world, "cand-1", "tokens", "reject", &checks);
    let found = result_of(&world, "cand-1").unwrap();
    assert!((found["actual_cost_delta"].as_f64().unwrap() - 0.3).abs() < 1e-9);
    assert_eq!(found["regressions_seen"], 2);
    assert_eq!(found["notes"], "measured in the trial of the gate");
}

#[test]
fn time_is_no_cost_and_a_repair_says_how_many_examples_work() {
    let world = World::new();
    world.propose("cand-1", PART, "cand-1", |_| {});
    let checks = [
        ("sealed", "failed", Value::Null),
        ("cost", "passed", json!(0.7)),
    ];
    decided(&world, "cand-1", "time", "reject", &checks);
    let found = result_of(&world, "cand-1").unwrap();
    assert_eq!(found["actual_cost_delta"], Value::Null);
    assert!((found["actual_time_delta"].as_f64().unwrap() + 0.3).abs() < 1e-9);

    world.propose("cand-2", "rule.other", "cand-2", |new| {
        let one = |task: &str| json!({"task_id": task, "outcome": "λύνεται"});
        new.contract.expected_fixes = vec![one("a"), one("b"), one("c")];
    });
    let checks = [
        ("benefit", "passed", Value::Null),
        ("critic", "failed", Value::Null),
    ];
    decided(&world, "cand-2", "repair", "reject", &checks);
    let found = result_of(&world, "cand-2").unwrap();
    assert_eq!(found["fixes_confirmed"], 3);
    assert_eq!(found["regressions_seen"], 0, "the critic measures nothing");
    assert_eq!(found["notes"], "nothing was measured");
    // The same trial without the repair confirms nothing.
    world.propose("cand-3", "rule.third", "cand-3", |_| {});
    let checks = [("benefit", "failed", json!(1))];
    decided(&world, "cand-3", "repair", "reject", &checks);
    assert_eq!(result_of(&world, "cand-3").unwrap()["fixes_confirmed"], 0);
}

#[test]
fn what_the_sessions_find_counts_as_a_loss_that_nobody_foresaw() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    for number in 0..200 {
        let day = |arm: &str| if arm == "new" { BAD } else { GOOD };
        world.session(&format!("s-{number}"), "cand-1", day);
        if world.look("cand-1").look.unwrap().verdict != Verdict::Undecided {
            break;
        }
    }
    world
        .write(|tx| rollout::take_back_in(&world.ledger, tx, "cand-1", "Λύνει λιγότερα"))
        .unwrap();
    let found = result_of(&world, "cand-1").unwrap();
    assert_eq!(found["regressions_seen"], 1);
}

#[test]
fn a_lesson_of_a_person_was_never_measured() {
    let world = World::new();
    world.lesson("cand-1", PART, "lesson-1");
    world
        .write(|tx| rollout::take_back_in(&world.ledger, tx, "cand-1", "Άλλαξα γνώμη"))
        .unwrap();
    assert_eq!(result_of(&world, "cand-1"), None);
}
