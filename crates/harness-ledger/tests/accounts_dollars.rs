//! In which measure a month is judged (plan §10.5, H8), when a part of the prices is not known.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::books::{Books, TEXT};
use common::rollouts::World;
use harness_ledger::evolution::accounts::Measure;

const EACH: (i64, i64) = (10_000, 7_000);

/// A new session whose task goes on, after a step against a safety rule. The answer is the version that it has.
fn open_session(world: &World, books: &Books, name: &str) -> String {
    let run = books.begins_work(name);
    let served = world.versions(&run, true);
    world.starts(&run);
    world.steps(&run, "ERR_PATH_PROTECTED", 0);
    let mine = served.into_iter().find(|one| one.candidate_id == "cand");
    mine.unwrap().arm
}

#[test]
fn a_session_without_an_ended_task_is_no_cheap_session() {
    let books = Books::new();
    books.in_canary("cand", TEXT, (10_000, 10_000), |_| {});
    let before = books.saving().each;
    let mut with_new = 0;
    for number in 0.. {
        let arm = open_session(&books.0, &books, &format!("open-{number}"));
        with_new += u32::from(arm == "new");
        if with_new == 5 {
            break;
        }
    }
    assert_eq!(books.saving().each, before);
}

#[test]
fn an_open_session_leaves_the_dollars_of_the_others_known() {
    let books = Books::new();
    let world = &books.0;
    let trial = books.tries("one", 10_000, Some(5.0));
    books.in_canary("cand", "rule.one", EACH, |new| {
        new.trial_id = trial;
        new.candidate.cluster_id = "case-one".into();
        new.economics.trial_cost_usd = Some(5.0);
        new.economics.expected_saving_30d_usd = Some(6.0);
    });
    world.raw(
        "UPDATE budget_entries SET cost_usd = tokens / 1000000.0 WHERE run_id LIKE 'run-cand-%'",
    );
    let before = books.saving().each;
    assert!(
        (before.cost_usd.unwrap() - 0.003).abs() < 1e-12,
        "{before:?}"
    );
    for number in 0.. {
        if open_session(world, &books, &format!("open-{number}")) == "old" {
            break;
        }
    }
    assert_eq!(books.saving().each, before);
}

/// One change that saves 60,000 tokens after a trial of these requests. `price`: of a million tokens in the sessions of the canary.
fn after(requests: &[(i64, Option<f64>)], price: Option<f64>) -> Books {
    let books = Books::new();
    let trial = books.tries("one", 0, Some(0.0));
    for (attempt, (tokens, cost)) in (2..).zip(requests) {
        books.pays("work-one", attempt, *tokens, *cost);
    }
    books.in_use_with("cand", "rule.one", EACH, |new| {
        new.trial_id = trial;
        new.candidate.cluster_id = "case-one".into();
        new.economics.trial_cost_tokens = Some(200_000);
        new.economics.expected_saving_30d_tokens = Some(300_000);
        new.economics.trial_cost_usd = Some(100.0);
        new.economics.expected_saving_30d_usd = Some(200.0);
    });
    if let Some(price) = price {
        books.0.raw(&format!(
            "UPDATE budget_entries SET cost_usd = tokens * {price} / 1000000.0 WHERE run_id LIKE 'run-cand-%'"
        ));
    }
    books
}

#[test]
fn dollars_that_are_lost_for_certain_are_a_loss_whatever_the_tokens_say() {
    // 50 dollars for 10,000 tokens, and 60,000 tokens saved at one dollar for a million.
    let known = after(&[(10_000, Some(50.0))], Some(1.0))
        .read()
        .last_30_days;
    assert_eq!(known.measure, Measure::Usd);
    assert!((known.result + 49.94).abs() < 1e-9, "{known:?}");
    // One more token without a price makes that no better.
    let part = after(&[(10_000, Some(50.0)), (1, None)], Some(1.0));
    let month = part.read().last_30_days;
    assert!(!month.spent.is_cost_known);
    assert_eq!((month.measure, month.result), (known.measure, known.result));
    // A saving without a price saves no dollars.
    let month = after(&[(10_000, Some(50.0))], None).read().last_30_days;
    assert_eq!((month.saved.tokens, month.saved.cost_usd), (60_000, 0.0));
    assert_eq!((month.measure, month.result), (Measure::Usd, -50.0));
}

#[test]
fn tokens_decide_where_the_known_dollars_show_no_loss() {
    // Everything ran on this computer.
    let free = after(&[(50_000, None)], None).read().last_30_days;
    assert_eq!((free.measure, free.result), (Measure::Tokens, 10_000.0));
    // One cent is known and something else is not, and the known saving is larger than that cent.
    let part = after(&[(80_000, None), (10, Some(0.01))], Some(1.0));
    let month = part.read().last_30_days;
    assert_eq!((month.measure, month.result), (Measure::Tokens, -20_010.0));
}
