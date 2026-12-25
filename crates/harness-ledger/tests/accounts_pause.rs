//! When the pause after a month in the red begins, and what ends it (plan §10.5, D41).
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::books::{Books, TEXT, uses};

#[test]
fn a_loss_in_every_month_begins_a_pause_also_when_the_last_thirty_days_look_good() {
    let books = Books::new();
    books.in_use("cand", TEXT, (10_000, 7_000));
    books.days(31);
    // Every trial is 31 days old when the next one begins, so none of them is ever among the last 30 days, and one task a month saves a
    // little.
    for month in 0..8 {
        if books.is_paused() {
            let told = books.read();
            assert!(told.last_30_days.result > 0.0, "{told:?}");
            let calendar = told.since_last_costs.unwrap();
            assert!(calendar.result < 0.0);
            assert_eq!(told.pause.unwrap().month, Some(calendar));
            return;
        }
        books.tries(&format!("m{month}"), 1_000_000, None);
        books.days(15);
        books.work_as(&format!("half-{month}"), 1, uses(7_000));
        books.days(16);
        books.work_as(&format!("end-{month}"), 1, uses(7_000));
    }
    panic!("eight months in the red and no pause");
}

#[test]
fn a_pause_ends_by_itself_only_when_neither_month_is_in_the_red() {
    let books = Books::new();
    books.tries("first", 100_000, None);
    books.days(30);
    assert!(books.is_paused());
    let tasks = books.in_use("cand", TEXT, (10_000, 7_000));
    let told = books.read();
    // The last 30 days have saved something and cost nothing, and the trial of the month before has not come back.
    assert!(told.last_30_days.result > 0.0, "{told:?}");
    assert!(told.since_last_costs.unwrap().result < 0.0);
    assert!(books.is_paused());
    // 33 tasks save 99,000 tokens, and one more pays the last of it.
    books.work("later", 33 - tasks);
    assert!(books.is_paused());
    books.work("last", 1);
    assert_eq!(books.read().since_last_costs.unwrap().result, 2_000.0);
    assert!(!books.is_paused());
    assert!(books.read().pause.is_none());
}
