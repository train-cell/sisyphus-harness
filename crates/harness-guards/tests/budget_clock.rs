//! The limits of a day and a month while the clock of the computer changes (plan §8.5, chunk M2.2). Nobody can tell the kernel what the
//! right time is. So a new budget comes only with a day, or a month, that is later than every one in which something was reserved.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::budget::{code, reserve, wish};
use common::ledger::{HOUR, NOW, World};
use harness_guards::limits::{Cap, Limits};
use harness_ledger::budget as entries;
use proptest::prelude::*;
use serde_json::json;

const DAY: i64 = 24 * HOUR;

/// Tokens for a day and for a month. Money goes the same way.
fn limits(day: i64, month: i64) -> Limits {
    let of = |tokens| Cap {
        max_tokens: Some(tokens),
        max_cost_usd: Some(0.0),
    };
    Limits {
        day: of(day),
        month: of(month),
        ..Limits::default()
    }
}

fn world() -> World {
    let world = World::new();
    world.run("a", None, &json!({}));
    world
}

/// The first of January. NOW is the 23rd of December.
const JANUARY: i64 = NOW + 9 * DAY;

#[test]
fn a_clock_that_is_set_back_and_put_right_gives_no_second_month() {
    let world = world();
    let limits = limits(1_000, 100);
    let ask = |attempt, tokens| {
        code(reserve(
            &world,
            &limits,
            &wish("a", attempt, tokens, Some(0.0)),
        ))
    };
    world.clock.set(JANUARY);
    assert_eq!(ask(1, 25), "ok");
    // It is January, and the clock says December. What January has used counts there.
    world.clock.set(NOW);
    assert_eq!(ask(2, 76), "ERR_BUDGET_EXHAUSTED");
    assert_eq!(ask(2, 75), "ok");
    // Back in January, what was used in between belongs to January.
    world.clock.set(JANUARY + HOUR);
    assert_eq!(ask(3, 1), "ERR_BUDGET_EXHAUSTED");
    // The next month is new for everybody.
    world.clock.set(JANUARY + 31 * DAY);
    assert_eq!(ask(3, 100), "ok");
}

/// The clock of a computer with an empty battery can say any year. That must not end all work without a word.
#[test]
fn a_clock_that_once_stood_far_in_the_future_is_told_and_the_owner_can_call_it_wrong() {
    let world = world();
    let mut limits = limits(50, 60);
    let ask = |limits: &Limits, attempt, tokens| {
        reserve(&world, limits, &wish("a", attempt, tokens, Some(0.0))).map(|_| ())
    };
    ask(&limits, 1, 10).unwrap();
    world.clock.set(NOW + 26_307 * DAY); // 2099-01-01
    ask(&limits, 2, 20).unwrap();
    world.clock.set(NOW + DAY);
    ask(&limits, 3, 25).unwrap();
    // Days and months go by, and nothing comes back.
    for (later, whose) in [
        (2 * DAY, "today"),
        (40 * DAY, "today"),
        (400 * DAY, "today"),
    ] {
        world.clock.set(NOW + later);
        let said = ask(&limits, 4, 10).unwrap_err().to_string();
        assert!(said.starts_with(whose), "{said}");
        assert!(said.contains("The clock once said 2099-01-01"), "{said}");
        assert!(said.contains("wrong_days in config/limits.json"), "{said}");
        assert!(said.chars().count() <= 200, "the kernel cuts a longer one");
    }
    // The owner says that it was wrong. What was used in it still counts for the month that had begun before.
    limits.wrong_days = vec!["2099-01-01".into()];
    world.clock.set(NOW + 2 * DAY);
    let month = ask(&limits, 4, 6).unwrap_err().to_string();
    assert_eq!(month, "this month: no tokens are left");
    ask(&limits, 4, 5).unwrap();
    world.clock.set(NOW + 40 * DAY);
    ask(&limits, 5, 50).unwrap();
}

/// Whoever could take the days of the limits out of the count would have no limit.
#[test]
fn a_wrong_day_that_has_come_is_a_day_like_every_other() {
    let world = world();
    let mut limits = limits(50, 1_000);
    limits.wrong_days = ["2026-12-01", "2026-12-23", "2026-12-24"]
        .map(str::to_owned)
        .to_vec();
    let ask = |attempt| code(reserve(&world, &limits, &wish("a", attempt, 50, Some(0.0))));
    assert_eq!(ask(1), "ok");
    assert_eq!(ask(2), "ERR_BUDGET_EXHAUSTED");
    world.clock.set(NOW + DAY);
    assert_eq!(ask(2), "ok");
    assert_eq!(ask(3), "ERR_BUDGET_EXHAUSTED");
}

/// With a wrong clock no safe connection comes about, so most requests are never made. They begin no sum.
#[test]
fn a_request_that_was_not_made_in_the_future_holds_nothing_up() {
    let world = world();
    let limits = limits(50, 60);
    let ask = |attempt| reserve(&world, &limits, &wish("a", attempt, 50, Some(0.0)));
    world.clock.set(NOW + 26_307 * DAY);
    let entry = ask(1).unwrap();
    entries::refund(&world.ledger, &entry.entry_id, 0).unwrap();
    world.clock.set(NOW);
    assert_eq!(code(ask(2)), "ok");
    world.clock.set(JANUARY);
    assert_eq!(code(ask(3)), "ok");
}

/// Of a step in time: where the clock stands, and how many tokens are asked for.
fn steps() -> impl Strategy<Value = Vec<(i64, i64)>> {
    prop::collection::vec((0..100_i64, 1..40_i64), 1..60)
}

/// The sum of what was given while the clock had reached no later period. `period` numbers the days or the months.
fn most_between_new_periods(given: &[(i64, i64)], period: impl Fn(i64) -> i64) -> i64 {
    let (mut newest, mut sum, mut most) = (i64::MIN, 0, 0);
    for (day, tokens) in given {
        if period(*day) > newest {
            newest = period(*day);
            sum = 0;
        }
        sum += tokens;
        most = most.max(sum);
    }
    most
}

/// 9 days of December, then January, February, March and the first of April.
fn month_of(day: i64) -> i64 {
    [9, 40, 68, 99]
        .iter()
        .filter(|begin| day >= **begin)
        .count() as i64
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(60))]

    /// Whatever the clock does, a limit is given once, and again only after a later day or month than all before.
    #[test]
    fn no_order_of_clock_changes_gives_a_limit_twice(steps in steps()) {
        let (world, limits) = (world(), limits(50, 120));
        let mut given = Vec::new();
        for (number, (day, tokens)) in (1..).zip(steps) {
            world.clock.set(NOW + day * DAY);
            if reserve(&world, &limits, &wish("a", number, tokens, Some(0.0))).is_ok() {
                given.push((day, tokens));
            }
        }
        prop_assert!(most_between_new_periods(&given, |day| day) <= 50);
        prop_assert!(most_between_new_periods(&given, month_of) <= 120);
    }

    /// The rule takes nothing away from whoever has a clock that only goes on.
    #[test]
    fn a_clock_that_goes_on_gives_every_day_and_every_month_in_full(steps in steps()) {
        let (world, limits) = (world(), limits(50, 120));
        let mut days: Vec<i64> = steps.iter().map(|(day, _)| *day).collect();
        days.sort_unstable();
        let mut given: Vec<(i64, i64)> = Vec::new();
        for (number, (day, (_, tokens))) in (1..).zip(days.into_iter().zip(steps)) {
            world.clock.set(NOW + day * DAY);
            let used = |is_same: &dyn Fn(i64) -> bool| -> i64 {
                given.iter().filter(|(at, _)| is_same(*at)).map(|(_, tokens)| tokens).sum()
            };
            let fits = used(&|at| at == day) + tokens <= 50
                && used(&|at| month_of(at) == month_of(day)) + tokens <= 120;
            let done = reserve(&world, &limits, &wish("a", number, tokens, Some(0.0)));
            prop_assert_eq!(done.is_ok(), fits);
            if fits {
                given.push((day, tokens));
            }
        }
    }
}
