//! Rules of the caller about budget are asked in the transaction that reserves it (M1.2 part B): nobody can slip in between,
//! and a refused reservation leaves nothing behind.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Home, contract, fresh_clocked, runs::key, seed_session_on};
use harness_ledger::budget::{self, AtMost, Reservation};
use harness_ledger::runs::{self, SubmitRun};
use harness_ledger::{FixedClock, Ledger, LedgerError};
use std::sync::Arc;

const DAY: i64 = 24 * 3600 * 1000;

fn world(runs: &[(&str, Option<&str>, Option<f64>)]) -> (Home, Ledger, Arc<FixedClock>) {
    let (home, ledger, clock) = fresh_clocked();
    seed_session_on(&ledger, "session-one");
    for (run, parent, cost) in runs {
        let mut contract = contract(run, "session-one", "Διόρθωσε", &[("tests", true)]);
        contract.caps.max_cost_usd = *cost;
        contract.caps.max_tokens = None;
        let request = SubmitRun {
            key: key(&format!("cmd-{run}")),
            contract,
            parent_run_id: parent.map(str::to_owned),
        };
        runs::submit(&ledger, request).unwrap();
    }
    (home, ledger, clock)
}

fn wish(run: &str, attempt: i64, provider: &str, cost: Option<f64>) -> Reservation {
    Reservation {
        run_id: run.into(),
        attempt,
        provider_id: provider.into(),
        tokens_high: 10,
        cost_usd_high: cost,
        turn: None,
        model_id: None,
    }
}

/// Three times ten cents are thirty cents, also for a computer that counts 0.30000000000000004.
#[test]
fn the_last_cent_of_a_limit_can_be_used_and_no_more() {
    let (_home, ledger, _clock) = world(&[("run-one", None, Some(0.3))]);
    for attempt in 1..=3 {
        budget::reserve(&ledger, &wish("run-one", attempt, "p", Some(0.1))).unwrap();
    }
    for more in [0.1, 0.000_001] {
        assert_eq!(
            budget::reserve(&ledger, &wish("run-one", 4, "p", Some(more)))
                .unwrap_err()
                .code(),
            "ERR_BUDGET_EXHAUSTED"
        );
    }
}

#[test]
fn a_rule_sees_the_whole_tree_the_provider_and_the_day() {
    let (_home, ledger, _clock) = world(&[
        ("root", None, None),
        ("child", Some("root"), None),
        ("other", None, None),
    ]);
    budget::reserve(&ledger, &wish("root", 1, "p", Some(1.0))).unwrap();
    budget::reserve(&ledger, &wish("child", 1, "q", Some(2.0))).unwrap();
    budget::reserve(&ledger, &wish("other", 1, "p", None)).unwrap();
    let request = wish("child", 2, "p", Some(4.0));
    ledger
        .write(|tx| {
            budget::reserve_in(&ledger, tx, &request, &[], |used| {
                let seen: Vec<_> = used
                    .tree
                    .iter()
                    .map(|level| (level.run.run_id.as_str(), level.used.cost_known_usd))
                    .collect();
                // The child counts under its root, and the root is the last one.
                assert_eq!(seen, [("child", 2.0), ("root", 3.0)]);
                assert_eq!(used.days.provider_day.cost_known_usd, 1.0);
                assert_eq!(used.days.provider_day.unknown_cost_entries, 1);
                assert_eq!(used.days.day.cost_known_usd, 3.0);
                assert_eq!(used.days.day.reserved_tokens, 30);
                Ok(())
            })
        })
        .unwrap();
    let after = budget::use_of(&ledger, ("child", "p"), None, &[]).unwrap();
    assert_eq!(after.days.provider_day.cost_known_usd, 5.0);
    assert_eq!(after.tree[1].used.cost_known_usd, 7.0);
}

#[test]
fn a_refusal_of_a_rule_leaves_nothing() {
    let (_home, ledger, _clock) = world(&[("run-one", None, None)]);
    let refused = ledger.write(|tx| {
        budget::reserve_in(&ledger, tx, &wish("run-one", 1, "p", None), &[], |_| {
            Err(LedgerError::Refused {
                code: "ERR_PRICE_UNKNOWN",
                rpc: -32004,
                message: "no limit of tokens or time".into(),
            })
        })
    });
    let error = refused.unwrap_err();
    assert_eq!(
        (error.code(), error.rpc_code()),
        ("ERR_PRICE_UNKNOWN", -32004)
    );
    assert_eq!(
        budget::use_of(&ledger, ("run-one", "p"), None, &[])
            .unwrap()
            .days
            .day,
        budget::Totals::default()
    );
}

/// A day has its own sum. A clock that is set back does not give back what a later day has used already.
#[test]
fn a_clock_that_goes_back_frees_no_budget() {
    let (_home, ledger, clock) = world(&[("run-one", None, None)]);
    let day = || budget::use_of(&ledger, ("run-one", "p"), None, &[]).unwrap();
    budget::reserve(&ledger, &wish("run-one", 1, "p", Some(1.0))).unwrap();
    assert_eq!(day().days.day.cost_known_usd, 1.0);
    clock.advance(DAY);
    assert_eq!(day().days.day.cost_known_usd, 0.0);
    // The day before the first one: both are later, so both count.
    budget::reserve(&ledger, &wish("run-one", 2, "p", Some(2.0))).unwrap();
    clock.advance(-2 * DAY);
    assert_eq!(day().days.day.cost_known_usd, 3.0);
    assert_eq!(day().days.provider_day.cost_known_usd, 3.0);
    // The tree has no days.
    assert_eq!(day().tree[0].used.cost_known_usd, 3.0);
}

#[test]
fn a_charge_keeps_its_day_when_it_is_settled_after_midnight() {
    let (_home, ledger, clock) = world(&[("run-one", None, None)]);
    let entry = budget::reserve(&ledger, &wish("run-one", 1, "p", Some(1.0))).unwrap();
    clock.advance(DAY);
    ledger
        .write(|tx| {
            budget::settle_in(
                tx,
                &entry.entry_id,
                0,
                Some(7),
                Some(0.5),
                AtMost::default(),
            )
        })
        .unwrap();
    assert_eq!(
        budget::use_of(&ledger, ("run-one", "p"), None, &[])
            .unwrap()
            .days
            .day,
        budget::Totals::default()
    );
    let settled = budget::get(&ledger, &entry.entry_id).unwrap();
    assert_eq!((settled.day_utc, settled.tokens), (entry.day_utc, 7));
}

/// What began at a moment is counted by its place in the list, so a clock that jumps hides nothing.
#[test]
fn entries_after_a_place_are_counted_without_a_clock() {
    let (_home, ledger, clock) = world(&[("run-one", None, None)]);
    let after = |place| ledger.write(|tx| budget::totals_after(tx, place)).unwrap();
    assert_eq!(budget::place(&ledger).unwrap(), 0);
    budget::reserve(&ledger, &wish("run-one", 1, "p", Some(1.0))).unwrap();
    let place = budget::place(&ledger).unwrap();
    assert_eq!(after(place), budget::Totals::default());
    clock.advance(-3 * DAY);
    budget::reserve(&ledger, &wish("run-one", 2, "q", Some(2.0))).unwrap();
    assert_eq!(after(place).cost_known_usd, 2.0);
    assert_eq!(after(place).tokens(), 10);
}

/// Away mode counts from a place in the list. That holds only while nothing takes entries away.
#[test]
fn no_cleanup_takes_an_entry_away_and_no_later_one_can() {
    let (home, ledger, clock) = world(&[("run-one", None, None)]);
    budget::reserve(&ledger, &wish("run-one", 1, "p", Some(1.0))).unwrap();
    let place = budget::place(&ledger).unwrap();
    budget::reserve(&ledger, &wish("run-one", 2, "p", Some(2.0))).unwrap();
    clock.advance(4000 * DAY);
    harness_ledger::retention::prune_expired(&ledger).unwrap();
    harness_ledger::retention::prune_commands(&ledger).unwrap();
    harness_ledger::spans::roll_up(&ledger, 1).unwrap();
    harness_ledger::stream::prune_frames(&ledger, &ledger.now()).unwrap();
    let deleted = ledger.write(|tx| Ok(tx.execute("DELETE FROM budget_entries", [])?));
    deleted.unwrap_err();
    assert_eq!(common::runs::count(&home, "budget_entries"), 2);
    let after = ledger.write(|tx| budget::totals_after(tx, place)).unwrap();
    assert_eq!(after.cost_known_usd, 2.0);
}

/// A turn knows only its own attempts, and a month all of its days. Who names no turn is told nothing about one.
#[test]
fn the_use_of_a_turn_and_of_a_month_is_known_apart() {
    let (_home, ledger, clock) = world(&[("run-one", None, None), ("run-two", None, None)]);
    let in_turn = |run: &str, attempt, turn| Reservation {
        turn: Some(turn),
        model_id: None,
        ..wish(run, attempt, "p", Some(1.0))
    };
    budget::reserve(&ledger, &in_turn("run-one", 1, 0)).unwrap();
    budget::reserve(&ledger, &in_turn("run-one", 2, 0)).unwrap();
    budget::reserve(&ledger, &in_turn("run-one", 3, 1)).unwrap();
    budget::reserve(&ledger, &in_turn("run-two", 1, 0)).unwrap();
    clock.advance(DAY);
    let entry = budget::reserve(&ledger, &in_turn("run-one", 4, 1)).unwrap();
    assert_eq!(entry.turn, Some(1));
    let of = |turn| budget::use_of(&ledger, ("run-one", "p"), turn, &[]).unwrap();
    assert_eq!(of(Some(0)).turn.cost_known_usd, 2.0);
    assert_eq!(of(Some(1)).turn.cost_known_usd, 2.0);
    assert_eq!(of(Some(7)).turn, budget::Totals::default());
    assert_eq!(of(None).turn, budget::Totals::default());
    assert_eq!(
        (
            of(None).days.day.cost_known_usd,
            of(None).days.month.cost_known_usd
        ),
        (1.0, 5.0)
    );
    // A call that was never made leaves its turn too.
    budget::refund(&ledger, &entry.entry_id, 0).unwrap();
    assert_eq!(of(Some(1)).turn.cost_known_usd, 1.0);
}
