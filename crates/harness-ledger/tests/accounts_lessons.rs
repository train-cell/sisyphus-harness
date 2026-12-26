//! What the harness has used to try lessons (plan §10.5, D41, D47). A lesson repairs something wrong, so it does not have to pay for itself: its
//! cost is shown, and no month counts it.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::books::{Books, TEXT};
use common::rollouts::PILOT;
use common::runs::SESSION;
use harness_ledger::budget::{self, AtMost};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;

/// One try of a lesson. Nothing stands above it.
fn tries(books: &Books, run: &str) {
    let origin = Some(OriginId::Replay);
    books.0.submit(SESSION, PILOT, run, None, origin);
    books.0.starts(run);
}

#[test]
fn what_the_tries_of_a_lesson_have_used_is_shown_and_no_month_counts_it() {
    let books = Books::new();
    assert_eq!(books.read().lessons.last_30_days.tokens, 0);
    tries(&books, "before");
    tries(&books, "after");
    books.pays("before", 1, 1_200, Some(0.25));
    books.pays("after", 1, 800, Some(0.5));
    let seen = books.read();
    let used = seen.lessons.last_30_days;
    assert_eq!((used.tokens, used.cost_usd), (2_000, 0.75));
    assert!(used.is_cost_known);
    // It is no trial, and it begins no month that could end in the red.
    assert_eq!(seen.last_30_days.spent.tokens, 0);
    assert_eq!((seen.accounts.len(), seen.judged_from), (0, None));
    books.days(31);
    assert!(!books.is_paused());
    assert_eq!(books.read().lessons.last_30_days.tokens, 0);
}

#[test]
fn a_price_that_nobody_knows_and_an_end_that_nobody_knows_are_not_nothing() {
    let books = Books::new();
    tries(&books, "before");
    books.pays("before", 1, 100, None);
    let lost = books.reserves("before", 2, 700, Some(0.5));
    budget::mark_uncertain(&books.0.ledger, &lost, 0, AtMost::default()).unwrap();
    let back = books.reserves("before", 3, 5_000, Some(4.0));
    budget::refund(&books.0.ledger, &back, 0).unwrap();
    books.reserves("before", 4, 300, Some(0.25));
    let seen = books.read().lessons;
    let used = seen.last_30_days;
    assert_eq!((used.tokens, used.cost_usd), (800, 0.5));
    assert!(!used.is_cost_known);
    assert_eq!(seen.set_aside_tokens, 300);
}

#[test]
fn each_run_stands_in_one_place_only() {
    let books = Books::new();
    // A helper of a try belongs to the try, whatever it says that it is for.
    tries(&books, "before");
    books.pays("before", 1, 100, None);
    books.below("helper", "before", Some(OriginId::User));
    books.pays("helper", 1, 20, None);
    // A trial of the engine that plays something again is in the bill of the trial already.
    books.asks("ask");
    books.begins("ask", "case-one", "rule.one");
    books.below("again", "ask", Some(OriginId::Replay));
    books.pays("again", 1, 3_000, None);
    books.reserves("again", 2, 4_000, None);
    let seen = books.read();
    assert_eq!(seen.lessons.last_30_days.tokens, 120);
    assert_eq!(seen.lessons.set_aside_tokens, 0);
    assert_eq!(seen.accounts[0].cost.tokens, 3_000);
    assert_eq!(seen.last_30_days.spent.tokens, 3_000);
}

#[test]
fn a_trial_below_a_try_is_in_the_month_and_not_with_the_lessons() {
    let books = Books::new();
    tries(&books, "before");
    books.pays("before", 1, 100, None);
    books.below("trial", "before", Some(OriginId::EvolveTrial));
    books.pays("trial", 1, 900, None);
    let seen = books.read();
    assert_eq!(seen.lessons.last_30_days.tokens, 100);
    assert_eq!(seen.last_30_days.spent.tokens, 900);
}

#[test]
fn no_pause_lasts_or_begins_because_of_a_lesson() {
    let books = Books::new();
    books.tries("first", 10_000, None);
    books.days(30);
    assert!(books.is_paused());
    let tasks = books.in_use("cand", TEXT, (10_000, 7_000));
    assert!(tasks * 3_000 > 10_000, "{tasks} tasks pay for the trial");
    // The tries of a lesson use far more than the change has saved.
    tries(&books, "before");
    books.pays("before", 1, 5_000_000, Some(9.0));
    assert!(!books.is_paused(), "the change has paid for its trial");
    assert!(!books.is_paused(), "and the next look begins no new pause");
    let seen = books.read();
    assert_eq!(seen.lessons.last_30_days.tokens, 5_000_000);
    assert!(seen.last_30_days.result > 0.0, "{seen:?}");
}
