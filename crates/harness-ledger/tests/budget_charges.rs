//! What a charge counts when its use is not known, and who may change it: measured numbers, lost leases, ended
//! runs and a restart between the reservation and the settling (plan H8, "retain uncertain charges until reconciled").
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::{RUN, SESSION, key};
use common::{Home, contract, open_at, seed_session};
use harness_ledger::Ledger;
use harness_ledger::budget::{self, BudgetEntry, Reservation};
use harness_ledger::runs::{self, CancelRun, SubmitRun};
use harness_protocol::contracts_generated::run_generated::BudgetEntryKind;

/// A run with a token limit and a cost limit.
fn capped(ledger: &Ledger, tokens: Option<i64>, cost: Option<f64>) {
    let mut value = contract(RUN, SESSION, "Διόρθωσε το τεστ", &[("tests", true)]);
    value.caps.max_tokens = tokens;
    value.caps.max_cost_usd = cost;
    runs::submit(
        ledger,
        SubmitRun {
            key: key("cmd-capped"),
            contract: value,
            parent_run_id: None,
        },
    )
    .unwrap();
}

fn home_with_run(tokens: Option<i64>, cost: Option<f64>) -> (Home, Ledger) {
    let home = Home::new();
    let ledger = open_at(&home.ledger_path());
    seed_session(&home, SESSION);
    capped(&ledger, tokens, cost);
    (home, ledger)
}

fn reserve(
    ledger: &Ledger,
    attempt: i64,
    tokens: i64,
    cost: Option<f64>,
) -> harness_ledger::Result<BudgetEntry> {
    budget::reserve(
        ledger,
        &Reservation {
            run_id: RUN.into(),
            attempt,
            provider_id: "provider-one".into(),
            tokens_high: tokens,
            cost_usd_high: cost,
            turn: None,
            model_id: None,
        },
    )
}

#[test]
fn an_uncertain_charge_keeps_its_estimated_cost_against_the_cost_limit() {
    let (_home, ledger) = home_with_run(None, Some(1.0));
    let entry = reserve(&ledger, 1, 100, Some(0.9)).unwrap();
    let held = budget::settle(&ledger, &entry.entry_id, 0, None, None).unwrap();
    assert_eq!(held.kind, BudgetEntryKind::Uncertain);
    assert_eq!(held.cost_usd, Some(0.9), "the estimate still counts");
    let error = reserve(&ledger, 2, 100, Some(0.5)).unwrap_err();
    assert_eq!(error.code(), "ERR_BUDGET_EXHAUSTED");
}

#[test]
fn a_charge_with_an_estimated_cost_stays_uncertain_until_its_cost_is_known() {
    let (_home, ledger) = home_with_run(None, Some(1.0));
    let entry = reserve(&ledger, 1, 100, Some(0.9)).unwrap();
    let held = budget::settle(&ledger, &entry.entry_id, 0, Some(80), None).unwrap();
    assert_eq!(held.kind, BudgetEntryKind::Uncertain);
    assert_eq!((held.tokens, held.cost_usd), (80, Some(0.9)));
    assert_eq!(
        reserve(&ledger, 2, 100, Some(0.5)).unwrap_err().code(),
        "ERR_BUDGET_EXHAUSTED"
    );
    let settled = budget::settle(&ledger, &entry.entry_id, 0, Some(80), Some(0.2)).unwrap();
    assert_eq!(settled.kind, BudgetEntryKind::Settled);
    reserve(&ledger, 2, 100, Some(0.5)).expect("the measured cost leaves room");
}

#[test]
fn a_measured_number_that_cannot_be_is_refused_and_frees_nothing() {
    let (_home, ledger) = home_with_run(Some(100), Some(1.0));
    let entry = reserve(&ledger, 1, 100, Some(0.9)).unwrap();
    for (tokens, cost) in [
        (Some(-1_000), Some(0.1)),
        (Some(10), Some(-5.0)),
        (Some(10), Some(f64::NAN)),
        (Some(10), Some(f64::INFINITY)),
    ] {
        let error = budget::settle(&ledger, &entry.entry_id, 0, tokens, cost).unwrap_err();
        assert_eq!(error.code(), "ERR_SCHEMA_RANGE", "{tokens:?} {cost:?}");
    }
    let kept = budget::get(&ledger, &entry.entry_id).unwrap();
    assert_eq!(kept, entry, "nothing changed");
    assert_eq!(
        reserve(&ledger, 2, 1, None).unwrap_err().code(),
        "ERR_BUDGET_EXHAUSTED"
    );
}

#[test]
fn a_restart_between_reserve_and_settle_leaves_the_charge_uncertain_and_counted() {
    let (home, ledger) = home_with_run(Some(100), None);
    let entry = reserve(&ledger, 1, 90, None).unwrap();
    drop(ledger);
    let ledger = open_at(&home.ledger_path());
    let held = budget::get(&ledger, &entry.entry_id).unwrap();
    assert_eq!(
        held.kind,
        BudgetEntryKind::Uncertain,
        "nobody knows whether the call was made"
    );
    let totals = budget::totals_for_tree(&ledger, RUN).unwrap();
    assert_eq!((totals.reserved_tokens, totals.uncertain_tokens), (0, 90));
    assert_eq!(
        reserve(&ledger, 2, 20, None).unwrap_err().code(),
        "ERR_BUDGET_EXHAUSTED"
    );
    assert_eq!(
        budget::refund(&ledger, &entry.entry_id, 0)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION",
        "it is not known to be unused"
    );
    budget::settle(&ledger, &entry.entry_id, 0, Some(0), Some(0.0))
        .expect("somebody who looked settles it");
}

#[test]
fn a_charge_of_a_worker_that_lost_its_lease_is_uncertain_for_the_next_one() {
    let (_home, ledger) = home_with_run(Some(100), None);
    let entry = reserve(&ledger, 1, 90, None).unwrap();
    let taken = runs::take_lease(&ledger, RUN).unwrap();
    assert_eq!(
        budget::get(&ledger, &entry.entry_id).unwrap().kind,
        BudgetEntryKind::Uncertain
    );
    assert_eq!(
        budget::refund(&ledger, &entry.entry_id, taken.lease_epoch)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION",
        "the next worker does not know whether the call was made"
    );
}

#[test]
fn a_run_that_has_ended_reserves_nothing() {
    let (_home, ledger) = home_with_run(None, None);
    runs::cancel(
        &ledger,
        &CancelRun {
            key: key("cmd-cancel"),
            run_id: RUN.into(),
            reason: "user_cancelled".into(),
            note: None,
        },
    )
    .unwrap();
    let error = reserve(&ledger, 1, 10, None).unwrap_err();
    assert_eq!(error.code(), "ERR_INVALID_TRANSITION");
}
