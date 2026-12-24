//! Budget: reservations under the run tree's limits, settling, refunds, uncertain charges, and day boundaries.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{contract, fresh_clocked};
use harness_ledger::budget::{self, AtMost, Reservation};
use harness_ledger::runs::{self, CommandKey, SubmitRun};
use harness_protocol::contracts_generated::run_generated::{BudgetEntryKind, TaskContract};

const SESSION: &str = "session-one";

fn key(command: &str) -> CommandKey {
    CommandKey {
        principal: "owner".into(),
        command_id: command.into(),
    }
}

fn capped(run: &str, max_tokens: Option<i64>, max_cost: Option<f64>) -> TaskContract {
    let mut value = contract(run, SESSION, "Διόρθωσε", &[("tests", true)]);
    value.caps.max_tokens = max_tokens;
    value.caps.max_cost_usd = max_cost;
    value
}

fn submit(
    ledger: &harness_ledger::Ledger,
    run: &str,
    contract: TaskContract,
    parent: Option<&str>,
) {
    runs::submit(
        ledger,
        SubmitRun {
            key: key(&format!("cmd-{run}")),
            contract,
            parent_run_id: parent.map(str::to_owned),
        },
    )
    .unwrap();
}

fn reservation(run: &str, attempt: i64, tokens: i64, cost: Option<f64>) -> Reservation {
    Reservation {
        run_id: run.into(),
        attempt,
        provider_id: "provider-one".into(),
        tokens_high: tokens,
        cost_usd_high: cost,
        turn: None,
        model_id: None,
    }
}

#[test]
fn a_reservation_is_settled_to_the_measured_tokens_and_cost() {
    let (_home, ledger, _clock) = fresh_clocked();
    common::seed_session_on(&ledger, SESSION);
    submit(&ledger, "run-one", capped("run-one", None, None), None);
    let entry = budget::reserve(&ledger, &reservation("run-one", 1, 500, Some(0.02))).unwrap();
    assert_eq!(entry.kind, BudgetEntryKind::Reserved);
    let settled = budget::settle(&ledger, &entry.entry_id, 0, Some(320), Some(0.011)).unwrap();
    assert_eq!(settled.kind, BudgetEntryKind::Settled);
    assert_eq!(settled.tokens, 320);
    let totals = budget::totals_for_tree(&ledger, "run-one").unwrap();
    assert_eq!((totals.reserved_tokens, totals.settled_tokens), (0, 320));
    assert!((totals.cost_known_usd - 0.011).abs() < 1e-12);
    assert_eq!(
        budget::settle(&ledger, &entry.entry_id, 0, Some(1), None)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn an_unknown_cost_is_counted_apart_and_never_as_zero() {
    let (_home, ledger, _clock) = fresh_clocked();
    common::seed_session_on(&ledger, SESSION);
    submit(&ledger, "run-one", capped("run-one", None, None), None);
    let entry = budget::reserve(&ledger, &reservation("run-one", 1, 100, None)).unwrap();
    assert_eq!(entry.cost_usd, None);
    budget::settle(&ledger, &entry.entry_id, 0, Some(90), None).unwrap();
    let totals = budget::totals_for_tree(&ledger, "run-one").unwrap();
    assert_eq!(totals.unknown_cost_entries, 1);
    assert_eq!(totals.cost_known_usd, 0.0);
}

#[test]
fn a_refund_releases_an_unused_reservation_and_counts_nothing() {
    let (_home, ledger, _clock) = fresh_clocked();
    common::seed_session_on(&ledger, SESSION);
    submit(&ledger, "run-one", capped("run-one", Some(100), None), None);
    let entry = budget::reserve(&ledger, &reservation("run-one", 1, 100, None)).unwrap();
    budget::refund(&ledger, &entry.entry_id, 0).unwrap();
    let totals = budget::totals_for_tree(&ledger, "run-one").unwrap();
    assert_eq!((totals.reserved_tokens, totals.refunded_entries), (0, 1));
    budget::reserve(&ledger, &reservation("run-one", 2, 100, None))
        .expect("the refunded tokens are free again");
    assert_eq!(
        budget::refund(&ledger, &entry.entry_id, 0)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn an_uncertain_charge_stays_counted_until_it_is_settled() {
    let (_home, ledger, _clock) = fresh_clocked();
    common::seed_session_on(&ledger, SESSION);
    submit(&ledger, "run-one", capped("run-one", Some(200), None), None);
    let entry = budget::reserve(&ledger, &reservation("run-one", 1, 150, None)).unwrap();
    budget::mark_uncertain(&ledger, &entry.entry_id, 0, AtMost::default()).unwrap();
    let held = budget::totals_for_tree(&ledger, "run-one").unwrap();
    assert_eq!(held.uncertain_tokens, 150);
    assert!(
        budget::reserve(&ledger, &reservation("run-one", 2, 100, None)).is_err(),
        "still counted against the limit"
    );
    budget::settle(&ledger, &entry.entry_id, 0, Some(40), None).unwrap();
    let after = budget::totals_for_tree(&ledger, "run-one").unwrap();
    assert_eq!((after.uncertain_tokens, after.settled_tokens), (0, 40));
}

#[test]
fn what_a_call_can_have_used_at_most_only_lowers_what_is_counted() {
    let (_home, ledger, _clock) = fresh_clocked();
    common::seed_session_on(&ledger, SESSION);
    submit(
        &ledger,
        "run-one",
        capped("run-one", Some(1_000), None),
        None,
    );
    let reserve = |attempt, cost| {
        budget::reserve(&ledger, &reservation("run-one", attempt, 150, cost)).unwrap()
    };
    let at_most = |tokens, cost_usd| AtMost { tokens, cost_usd };
    let counted = |entry: budget::BudgetEntry| (entry.kind, entry.tokens, entry.cost_usd);
    let uncertain = BudgetEntryKind::Uncertain;

    let whole = reserve(1, Some(0.5));
    let left = budget::mark_uncertain(&ledger, &whole.entry_id, 0, at_most(Some(40), Some(0.1)));
    assert_eq!(counted(left.unwrap()), (uncertain, 40, Some(0.1)));
    // A higher number changes nothing, and a cost that nobody could estimate does not become one.
    let more = reserve(2, None);
    let left = budget::mark_uncertain(&ledger, &more.entry_id, 0, at_most(Some(900), Some(0.1)));
    assert_eq!(counted(left.unwrap()), (uncertain, 150, None));
    // The tokens are known and the cost is not: the charge waits for its cost, counted at the lower estimate.
    let half = reserve(3, Some(0.5));
    let settle = |tokens, cost, at_most| {
        ledger.write(|tx| budget::settle_in(tx, &half.entry_id, 0, tokens, cost, at_most))
    };
    let left = settle(Some(60), None, at_most(Some(70), Some(0.2)));
    assert_eq!(counted(left.unwrap()), (uncertain, 60, Some(0.2)));
    // What was measured counts, whatever somebody had estimated.
    let left = settle(Some(80), Some(0.3), at_most(Some(1), Some(0.0)));
    assert_eq!(
        counted(left.unwrap()),
        (BudgetEntryKind::Settled, 80, Some(0.3))
    );
    let entry = reserve(4, Some(0.1));
    for (tokens, cost) in [(Some(-1), None), (None, Some(-0.1)), (None, Some(f64::NAN))] {
        let refused = budget::mark_uncertain(&ledger, &entry.entry_id, 0, at_most(tokens, cost));
        assert_eq!(refused.unwrap_err().code(), "ERR_SCHEMA_RANGE");
    }
    let stays = budget::get(&ledger, &entry.entry_id).unwrap();
    assert_eq!(counted(stays), (BudgetEntryKind::Reserved, 150, Some(0.1)));
}

#[test]
fn a_reservation_above_the_limit_of_its_run_is_refused_as_exhausted() {
    let (_home, ledger, _clock) = fresh_clocked();
    common::seed_session_on(&ledger, SESSION);
    submit(&ledger, "run-one", capped("run-one", Some(100), None), None);
    let error = budget::reserve(&ledger, &reservation("run-one", 1, 150, None)).unwrap_err();
    assert_eq!(error.code(), "ERR_BUDGET_EXHAUSTED");
    assert!(
        budget::totals_for_tree(&ledger, "run-one")
            .unwrap()
            .reserved_tokens
            == 0,
        "nothing was reserved"
    );
}

#[test]
fn child_runs_count_under_their_root_and_cannot_go_past_its_limit() {
    let (_home, ledger, _clock) = fresh_clocked();
    common::seed_session_on(&ledger, SESSION);
    submit(&ledger, "root", capped("root", Some(100), None), None);
    submit(&ledger, "child", capped("child", None, None), Some("root"));
    budget::reserve(&ledger, &reservation("child", 1, 60, None)).unwrap();
    let error = budget::reserve(&ledger, &reservation("root", 1, 50, None)).unwrap_err();
    assert_eq!(
        error.code(),
        "ERR_BUDGET_EXHAUSTED",
        "60 from the child and 50 from the root pass 100"
    );
    let tree = budget::totals_for_tree(&ledger, "root").unwrap();
    assert_eq!(
        tree.reserved_tokens, 60,
        "the tree total includes the child"
    );
    assert_eq!(
        budget::totals_for_tree(&ledger, "child")
            .unwrap()
            .reserved_tokens,
        60
    );
}

#[test]
fn a_child_cannot_exceed_its_parents_limit_even_when_it_has_none_itself() {
    let (_home, ledger, _clock) = fresh_clocked();
    common::seed_session_on(&ledger, SESSION);
    submit(&ledger, "root", capped("root", Some(100), None), None);
    submit(&ledger, "child", capped("child", None, None), Some("root"));
    let error = budget::reserve(&ledger, &reservation("child", 1, 150, None)).unwrap_err();
    assert_eq!(error.code(), "ERR_BUDGET_EXHAUSTED");
}

#[test]
fn a_cost_limit_counts_only_known_costs() {
    let (_home, ledger, _clock) = fresh_clocked();
    common::seed_session_on(&ledger, SESSION);
    submit(&ledger, "run-one", capped("run-one", None, Some(1.0)), None);
    budget::reserve(&ledger, &reservation("run-one", 1, 10, None))
        .expect("an unknown cost is not checked against the cap");
    budget::reserve(&ledger, &reservation("run-one", 2, 10, Some(0.6))).unwrap();
    let error = budget::reserve(&ledger, &reservation("run-one", 3, 10, Some(0.5))).unwrap_err();
    assert_eq!(error.code(), "ERR_BUDGET_EXHAUSTED");
}

#[test]
fn one_attempt_has_one_entry() {
    let (_home, ledger, _clock) = fresh_clocked();
    common::seed_session_on(&ledger, SESSION);
    submit(&ledger, "run-one", capped("run-one", None, None), None);
    budget::reserve(&ledger, &reservation("run-one", 1, 10, None)).unwrap();
    assert_eq!(
        budget::reserve(&ledger, &reservation("run-one", 1, 10, None))
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
}

#[test]
fn a_negative_or_absurd_reservation_is_refused_before_it_is_stored() {
    let (_home, ledger, _clock) = fresh_clocked();
    common::seed_session_on(&ledger, SESSION);
    submit(&ledger, "run-one", capped("run-one", None, None), None);
    assert_eq!(
        budget::reserve(&ledger, &reservation("run-one", 1, -5, None))
            .unwrap_err()
            .code(),
        "ERR_SCHEMA_RANGE"
    );
    assert_eq!(
        budget::reserve(&ledger, &reservation("run-one", 1, 5, Some(1.0e9)))
            .unwrap_err()
            .code(),
        "ERR_SCHEMA_RANGE"
    );
}

#[test]
fn a_day_boundary_neither_duplicates_nor_moves_a_reservation() {
    let (_home, ledger, clock) = fresh_clocked();
    common::seed_session_on(&ledger, SESSION);
    submit(&ledger, "run-one", capped("run-one", None, None), None);
    let entry = budget::reserve(&ledger, &reservation("run-one", 1, 100, None)).unwrap();
    assert_eq!(entry.day_utc, "2026-12-23");
    clock.advance(7 * 60 * 60 * 1000);
    let settled = budget::settle(&ledger, &entry.entry_id, 0, Some(70), None).unwrap();
    assert_eq!(
        settled.day_utc, "2026-12-23",
        "the day stays the day of the reservation"
    );
    assert_eq!(
        budget::totals_for_provider_day(&ledger, "provider-one", "2026-12-23")
            .unwrap()
            .settled_tokens,
        70
    );
    assert_eq!(
        budget::totals_for_provider_day(&ledger, "provider-one", "2026-12-24")
            .unwrap()
            .settled_tokens,
        0
    );
    assert_eq!(
        budget::totals_for_provider_day(&ledger, "other", "2026-12-23")
            .unwrap()
            .settled_tokens,
        0
    );
}

#[test]
fn a_worker_that_lost_the_lease_cannot_settle_or_release_the_budget_of_its_run() {
    let (_home, ledger, _clock) = fresh_clocked();
    common::seed_session_on(&ledger, SESSION);
    submit(&ledger, "run-one", capped("run-one", None, None), None);
    let entry = budget::reserve(&ledger, &reservation("run-one", 1, 100, None)).unwrap();
    runs::take_lease(&ledger, "run-one").unwrap();
    assert_eq!(
        budget::refund(&ledger, &entry.entry_id, 0)
            .unwrap_err()
            .code(),
        "ERR_STALE_LEASE"
    );
    assert_eq!(
        budget::settle(&ledger, &entry.entry_id, 0, Some(5), None)
            .unwrap_err()
            .code(),
        "ERR_STALE_LEASE"
    );
    assert_eq!(
        budget::mark_uncertain(&ledger, &entry.entry_id, 0, AtMost::default())
            .unwrap_err()
            .code(),
        "ERR_STALE_LEASE"
    );
    assert_eq!(
        budget::get(&ledger, &entry.entry_id).unwrap().kind,
        BudgetEntryKind::Uncertain,
        "the worker may have made the call before it lost the lease"
    );
    budget::settle(&ledger, &entry.entry_id, 1, Some(0), None)
        .expect("the new lease holder settles it, after it has looked");
}

#[test]
fn a_missing_run_or_entry_is_not_found() {
    let (_home, ledger, _clock) = fresh_clocked();
    assert_eq!(
        budget::reserve(&ledger, &reservation("no-run", 1, 1, None))
            .unwrap_err()
            .code(),
        "ERR_NOT_FOUND"
    );
    assert_eq!(
        budget::get(&ledger, "no-entry").unwrap_err().code(),
        "ERR_NOT_FOUND"
    );
}
