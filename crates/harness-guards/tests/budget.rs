//! Budget: every limit gives out its last unit and not one more, whoever asks, however many ask, and whatever the clock does.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::budget::{code, day, reserve, wish};
use common::ledger::{HOUR, NOW, World};
use harness_guards::budget::{self, Outcome};
use harness_guards::limits::{Cap, Limits};
use harness_ledger::budget as entries;
use harness_ledger::budget::{AtMost, BudgetEntry};
use harness_protocol::contracts_generated::run_generated::BudgetEntryKind;
use serde_json::json;
use std::sync::Barrier;
use std::sync::atomic::{AtomicUsize, Ordering};

#[test]
fn a_day_gives_its_last_token_and_not_one_more() {
    let world = World::new();
    world.run("a", None, &json!({}));
    world.run("b", None, &json!({}));
    let limits = day(Some(100), Some(0.0));
    assert_eq!(
        code(reserve(&world, &limits, &wish("a", 1, 99, Some(0.0)))),
        "ok"
    );
    assert_eq!(
        code(reserve(&world, &limits, &wish("b", 1, 2, Some(0.0)))),
        "ERR_BUDGET_EXHAUSTED"
    );
    assert_eq!(
        code(reserve(&world, &limits, &wish("b", 1, 1, Some(0.0)))),
        "ok"
    );
    assert_eq!(
        code(reserve(&world, &limits, &wish("b", 2, 1, Some(0.0)))),
        "ERR_BUDGET_EXHAUSTED"
    );
}

#[test]
fn of_fifty_that_want_the_last_unit_one_gets_it() {
    let world = World::new();
    for number in 0..50 {
        world.run(&format!("run-{number}"), None, &json!({}));
    }
    let limits = day(Some(10), Some(0.0));
    let (won, lost, gate) = (AtomicUsize::new(0), AtomicUsize::new(0), Barrier::new(50));
    std::thread::scope(|scope| {
        for number in 0..50 {
            let (world, limits, won, lost, gate) = (&world, &limits, &won, &lost, &gate);
            scope.spawn(move || {
                let wish = wish(&format!("run-{number}"), 1, 10, Some(0.0));
                gate.wait();
                let done = world
                    .ledger
                    .write(|tx| budget::reserve_in(&world.ledger, tx, limits, &wish, || Ok(())));
                match done.map_err(|error| error.code()) {
                    Ok(_) => won.fetch_add(1, Ordering::SeqCst),
                    Err("ERR_BUDGET_EXHAUSTED") => lost.fetch_add(1, Ordering::SeqCst),
                    Err(other) => panic!("{other}"),
                };
            });
        }
    });
    assert_eq!((won.into_inner(), lost.into_inner()), (1, 49));
}

#[test]
fn children_use_the_budget_of_their_root() {
    let world = World::new();
    world.run("root", None, &json!({"max_tokens": 10}));
    world.run("child", Some("root"), &json!({"max_tokens": 1000}));
    world.run("grandchild", Some("child"), &json!({}));
    let limits = Limits::default();
    assert_eq!(
        code(reserve(
            &world,
            &limits,
            &wish("grandchild", 1, 6, Some(0.0))
        )),
        "ok"
    );
    assert_eq!(
        code(reserve(&world, &limits, &wish("child", 1, 4, Some(0.0)))),
        "ok"
    );
    for run in ["root", "child", "grandchild"] {
        assert_eq!(
            code(reserve(&world, &limits, &wish(run, 2, 1, Some(0.0)))),
            "ERR_BUDGET_EXHAUSTED",
            "{run}"
        );
    }
}

#[test]
fn a_provider_has_its_own_limit() {
    let world = World::new();
    world.run("a", None, &json!({}));
    let mut limits = day(None, None);
    limits.provider_day.max_cost_usd = Some(1.0);
    limits.providers.insert(
        "cheap".into(),
        Cap {
            max_tokens: Some(5),
            max_cost_usd: None,
        },
    );
    let mut paid = wish("a", 1, 1, Some(1.0));
    assert_eq!(code(reserve(&world, &limits, &paid)), "ok");
    paid.call.attempt = 2;
    paid.call.cost_usd_high = Some(0.01);
    assert_eq!(
        code(reserve(&world, &limits, &paid)),
        "ERR_BUDGET_EXHAUSTED"
    );
    // Another provider is another purse, and its own line counts instead of the general one.
    paid.call.provider_id = "cheap".into();
    paid.call.cost_usd_high = Some(9.0);
    paid.call.tokens_high = 5;
    assert_eq!(code(reserve(&world, &limits, &paid)), "ok");
    paid.call.attempt = 3;
    paid.call.tokens_high = 1;
    assert_eq!(
        code(reserve(&world, &limits, &paid)),
        "ERR_BUDGET_EXHAUSTED"
    );
}

#[test]
fn an_unknown_price_needs_a_limit_of_tokens_or_time_and_is_never_free() {
    let world = World::new();
    world.run("open", None, &json!({}));
    world.run("tokens", None, &json!({"max_tokens": 100}));
    world.run("time", None, &json!({"max_wall_ms": 60_000}));
    world.run("child", Some("tokens"), &json!({}));
    world.run(
        "no-money",
        None,
        &json!({"max_tokens": 100, "max_cost_usd": 0}),
    );
    // The owner has lifted the limit of money, and nobody else can.
    let lifted = day(None, None);
    let ask = |limits: &Limits, run: &str| code(reserve(&world, limits, &wish(run, 1, 1, None)));
    assert_eq!(ask(&lifted, "open"), "ERR_PRICE_UNKNOWN");
    assert_eq!(ask(&lifted, "no-money"), "ERR_PRICE_UNKNOWN");
    for run in ["tokens", "time", "child"] {
        // As long as nothing may cost money, a price that nobody knows is too much.
        assert_eq!(ask(&Limits::default(), run), "ERR_PRICE_UNKNOWN", "{run}");
        assert_eq!(ask(&lifted, run), "ok", "{run}");
    }
    let used = entries::use_of(&world.ledger, ("tokens", "local"), None, &[]).unwrap();
    assert_eq!(used.days.day.unknown_cost_entries, 3);
}

/// Fifty calls of a price that nobody knows would leave a limit of one dollar as it was. So such a call fits into no limit of money.
#[test]
fn no_limit_of_money_of_the_owner_lets_a_call_of_unknown_price_through() {
    let world = World::new();
    world.run("a", None, &json!({"max_tokens": 1_000_000}));
    let one = Cap {
        max_tokens: None,
        max_cost_usd: Some(1.0),
    };
    let open = day(None, None);
    let with = |change: fn(&mut Limits, Cap)| {
        let mut limits = open.clone();
        change(&mut limits, one);
        limits
    };
    for limits in [
        with(|limits, one| limits.turn = one),
        with(|limits, one| limits.day = one),
        with(|limits, one| limits.month = one),
        with(|limits, one| limits.provider_day = one),
        with(|limits, one| {
            limits.providers.insert("local".into(), one);
        }),
    ] {
        let refused = reserve(&world, &limits, &wish("a", 1, 1, None)).unwrap_err();
        assert_eq!(refused.code(), "ERR_PRICE_UNKNOWN");
        assert!(refused.to_string().contains("config/models.json"));
        // A price of nothing is a price.
        assert!(budget::check(&world.ledger, &limits, &wish("a", 1, 1, Some(0.0))).is_ok());
    }
    assert_eq!(code(reserve(&world, &open, &wish("a", 1, 1, None))), "ok");
}

#[test]
fn without_an_owners_word_nothing_costs_money() {
    let world = World::new();
    world.run("a", None, &json!({"max_cost_usd": 50}));
    let limits = Limits::read(world.home.path()).unwrap();
    assert_eq!(
        code(reserve(&world, &limits, &wish("a", 1, 1, Some(0.0)))),
        "ok"
    );
    assert_eq!(
        code(reserve(&world, &limits, &wish("a", 2, 1, Some(0.000_01)))),
        "ERR_BUDGET_EXHAUSTED"
    );
}

/// A model on this computer has no bill. Whoever calls it says 0 before the call and 0 after it.
#[test]
fn with_the_defaults_a_local_call_runs_and_is_settled_and_one_without_a_price_does_not() {
    let world = World::new();
    world.run("a", None, &json!({"max_tokens": 1000}));
    let limits = Limits::read(world.home.path()).unwrap();
    let entry = reserve(&world, &limits, &wish("a", 1, 100, Some(0.0))).unwrap();
    let settle = |entry: &BudgetEntry, cost_usd| {
        let used = Outcome::Used {
            tokens: Some(80),
            cost_usd,
            at_most: AtMost::default(),
        };
        world
            .ledger
            .write(|tx| budget::settle_in(tx, &entry.entry_id, 0, used))
            .unwrap()
            .kind
    };
    assert_eq!(settle(&entry, Some(0.0)), BudgetEntryKind::Settled);
    assert_eq!(
        code(reserve(&world, &limits, &wish("a", 2, 100, None))),
        "ERR_PRICE_UNKNOWN"
    );
    // Without the 0 at the end the charge stays open, because nobody said what it cost.
    let entry = reserve(&world, &limits, &wish("a", 2, 100, Some(0.0))).unwrap();
    assert_eq!(settle(&entry, None), BudgetEntryKind::Uncertain);
    assert_eq!(settle(&entry, Some(0.0)), BudgetEntryKind::Settled);
}

#[test]
fn a_free_call_is_allowed_when_the_money_is_used_up() {
    let world = World::new();
    world.run("a", None, &json!({}));
    let limits = day(None, Some(1.0));
    let first = reserve(&world, &limits, &wish("a", 1, 1, Some(1.0))).unwrap();
    assert_eq!(
        code(reserve(&world, &limits, &wish("a", 2, 1, Some(0.0)))),
        "ok"
    );
    // The provider billed more than anybody expected.
    let billed = Outcome::Used {
        tokens: Some(1),
        cost_usd: Some(3.0),
        at_most: AtMost::default(),
    };
    world
        .ledger
        .write(|tx| budget::settle_in(tx, &first.entry_id, 0, billed))
        .unwrap();
    assert_eq!(
        code(reserve(&world, &limits, &wish("a", 4, 1, Some(0.0)))),
        "ok"
    );
    assert_eq!(
        code(reserve(&world, &limits, &wish("a", 3, 1, Some(0.5)))),
        "ERR_BUDGET_EXHAUSTED"
    );
}

#[test]
fn a_run_has_its_time_and_a_clock_that_goes_back_gives_no_more() {
    let world = World::new();
    world.run("root", None, &json!({"max_wall_ms": HOUR}));
    world.run_until("dead", None, &json!({}), Some("2026-12-23T18:30:00Z"));
    // Of two ends the earlier one counts, whichever it is.
    let half = json!({"max_wall_ms": HOUR / 2});
    world.run_until("short", None, &half, Some("2026-12-23T23:30:00Z"));
    let whole = json!({"max_wall_ms": 5 * HOUR});
    world.run_until("soon", None, &whole, Some("2026-12-23T18:30:00Z"));
    let limits = Limits::default();
    let ask =
        |run: &str, attempt| code(reserve(&world, &limits, &wish(run, attempt, 1, Some(0.0))));
    for run in ["dead", "short", "soon"] {
        world.clock.set(NOW + HOUR / 2 - 1);
        assert_eq!(ask(run, 1), "ok", "{run}");
        world.clock.set(NOW + HOUR / 2);
        assert_eq!(ask(run, 2), "ERR_BUDGET_EXHAUSTED", "{run}");
    }
    // By its own limit this one could go on for longer than the run above it.
    world.run("child", Some("root"), &json!({"max_wall_ms": HOUR}));
    world.clock.set(NOW + HOUR - 1);
    assert_eq!(ask("child", 1), "ok");
    world.clock.set(NOW + HOUR);
    assert_eq!(ask("child", 2), "ERR_BUDGET_EXHAUSTED");
    assert_eq!(ask("root", 2), "ERR_BUDGET_EXHAUSTED");
}

#[test]
fn midnight_gives_a_new_day_and_a_jump_back_does_not() {
    let world = World::new();
    world.run("a", None, &json!({}));
    let limits = day(Some(10), Some(0.0));
    let ask = |attempt| code(reserve(&world, &limits, &wish("a", attempt, 10, Some(0.0))));
    // One millisecond before midnight UTC.
    world.clock.set(NOW + 6 * HOUR - 1);
    assert_eq!(ask(1), "ok");
    assert_eq!(ask(2), "ERR_BUDGET_EXHAUSTED");
    world.clock.set(NOW + 6 * HOUR);
    assert_eq!(ask(2), "ok");
    for back in [NOW + 6 * HOUR - 1, NOW, NOW - 400 * 24 * HOUR] {
        world.clock.set(back);
        assert_eq!(ask(3), "ERR_BUDGET_EXHAUSTED");
    }
}

/// NOW is in December: the next month is in another year.
#[test]
fn a_month_adds_its_days_and_ends_with_its_last_one() {
    let world = World::new();
    world.run("a", None, &json!({}));
    world.run("b", None, &json!({}));
    let limits = Limits {
        month: Cap {
            max_tokens: Some(10),
            max_cost_usd: Some(1.0),
        },
        ..day(Some(8), Some(9.0))
    };
    let ask = |run: &str, attempt, tokens, cost| {
        code(reserve(
            &world,
            &limits,
            &wish(run, attempt, tokens, Some(cost)),
        ))
    };
    assert_eq!(ask("a", 1, 8, 0.75), "ok");
    world.clock.set(NOW + 24 * HOUR);
    // The day is new, and the month has two tokens and a quarter left, for all runs together.
    assert_eq!(ask("b", 1, 3, 0.0), "ERR_BUDGET_EXHAUSTED");
    assert_eq!(ask("b", 1, 1, 0.5), "ERR_BUDGET_EXHAUSTED");
    assert_eq!(ask("b", 1, 2, 0.25), "ok");
    // 23 December 18:00 and eight days and six hours are the first moment of January.
    let january = NOW + (8 * 24 + 6) * HOUR;
    world.clock.set(january - 1);
    assert_eq!(ask("a", 2, 1, 0.0), "ERR_BUDGET_EXHAUSTED");
    world.clock.set(january);
    assert_eq!(ask("a", 2, 8, 0.75), "ok");
    // A clock that is set back does not give December a second time.
    world.clock.set(NOW);
    assert_eq!(ask("a", 3, 1, 0.0), "ERR_BUDGET_EXHAUSTED");
}

#[test]
fn a_turn_counts_its_repeated_calls_together_and_a_call_without_a_turn_alone() {
    let world = World::new();
    world.run("a", None, &json!({}));
    world.run("b", None, &json!({}));
    let limits = Limits {
        turn: Cap {
            max_tokens: Some(10),
            max_cost_usd: Some(0.5),
        },
        ..day(None, None)
    };
    let ask = |run: &str, attempt, turn, tokens, cost| {
        let mut wish = wish(run, attempt, tokens, Some(cost));
        wish.call.turn = turn;
        code(reserve(&world, &limits, &wish))
    };
    assert_eq!(ask("a", 1, Some(1), 6, 0.25), "ok");
    // The repeat of a failed call belongs to the same turn.
    assert_eq!(ask("a", 2, Some(1), 5, 0.0), "ERR_BUDGET_EXHAUSTED");
    assert_eq!(ask("a", 2, Some(1), 1, 0.5), "ERR_BUDGET_EXHAUSTED");
    assert_eq!(ask("a", 2, Some(1), 4, 0.25), "ok");
    // The next turn, and the same turn of another run, begin at nothing.
    assert_eq!(ask("a", 3, Some(2), 10, 0.5), "ok");
    assert_eq!(ask("b", 1, Some(1), 10, 0.5), "ok");
    // Nobody can go round the limit by not saying the turn.
    assert_eq!(ask("b", 2, None, 11, 0.0), "ERR_BUDGET_EXHAUSTED");
    assert_eq!(ask("b", 2, None, 10, 0.5), "ok");
    assert_eq!(ask("b", 3, Some(-1), 1, 0.0), "ERR_SCHEMA_RANGE");
}

#[test]
fn a_worker_without_the_lease_reserves_and_settles_nothing() {
    let world = World::new();
    world.run("a", None, &json!({}));
    let limits = Limits::default();
    let mut old = wish("a", 1, 5, Some(0.0));
    old.lease_epoch = 4;
    assert_eq!(code(reserve(&world, &limits, &old)), "ERR_STALE_LEASE");
    let entry = reserve(&world, &limits, &wish("a", 1, 5, Some(0.0))).unwrap();
    for outcome in [
        Outcome::NotMade,
        Outcome::Unknown(AtMost::default()),
        Outcome::Used {
            tokens: Some(0),
            cost_usd: Some(0.0),
            at_most: AtMost::default(),
        },
    ] {
        let done = world
            .ledger
            .write(|tx| budget::settle_in(tx, &entry.entry_id, 4, outcome));
        assert_eq!(code(done), "ERR_STALE_LEASE");
    }
    assert_eq!(entries::get(&world.ledger, &entry.entry_id).unwrap(), entry);
}

#[test]
fn what_was_not_used_comes_back_and_what_nobody_knows_stays_counted() {
    let world = World::new();
    world.run("a", None, &json!({}));
    let limits = day(Some(10), Some(0.0));
    let settle = |entry: &BudgetEntry, outcome| {
        world
            .ledger
            .write(|tx| budget::settle_in(tx, &entry.entry_id, 0, outcome))
            .unwrap()
            .kind
    };
    let first = reserve(&world, &limits, &wish("a", 1, 10, Some(0.0))).unwrap();
    assert_eq!(settle(&first, Outcome::NotMade), BudgetEntryKind::Refunded);
    let second = reserve(&world, &limits, &wish("a", 2, 10, Some(0.0))).unwrap();
    assert_eq!(
        settle(&second, Outcome::Unknown(AtMost::default())),
        BudgetEntryKind::Uncertain
    );
    assert_eq!(
        code(reserve(&world, &limits, &wish("a", 3, 1, Some(0.0)))),
        "ERR_BUDGET_EXHAUSTED"
    );
    let measured = Outcome::Used {
        tokens: Some(7),
        cost_usd: Some(0.0),
        at_most: AtMost::default(),
    };
    assert_eq!(settle(&second, measured), BudgetEntryKind::Settled);
    assert_eq!(
        code(reserve(&world, &limits, &wish("a", 3, 3, Some(0.0)))),
        "ok"
    );
}

/// A sum must not turn around at its end and become small.
#[test]
fn numbers_at_the_end_of_their_range_free_nothing() {
    let world = World::new();
    world.run("a", None, &json!({}));
    let limits = day(Some(i64::MAX - 1), Some(1.0));
    let huge = |attempt| wish("a", attempt, i64::MAX, Some(0.0));
    assert_eq!(
        code(reserve(&world, &limits, &huge(1))),
        "ERR_BUDGET_EXHAUSTED"
    );
    assert_eq!(code(reserve(&world, &day(None, Some(1.0)), &huge(1))), "ok");
    // A second one goes beyond the largest number that there is.
    let unlimited = day(None, Some(1.0));
    assert_eq!(code(reserve(&world, &unlimited, &huge(9))), "ok");
    assert_eq!(
        code(reserve(&world, &limits, &wish("a", 2, 1, Some(0.0)))),
        "ERR_BUDGET_EXHAUSTED"
    );
    for wrong in [f64::NAN, f64::INFINITY, -1.0] {
        assert_eq!(
            code(world.ledger.write(|tx| {
                budget::reserve_in(
                    &world.ledger,
                    tx,
                    &limits,
                    &wish("a", 3, 1, Some(wrong)),
                    || Ok(()),
                )
            })),
            "ERR_SCHEMA_RANGE"
        );
    }
}
