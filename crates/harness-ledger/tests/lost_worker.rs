//! A run whose worker is lost (decision 0002, "A lost worker"): another worker takes it over, or it ends. Nothing that
//! the lost worker may have done outside is done again, and the lost worker can write nothing more.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::receipt;
use common::runs::{
    RUN, count, event, finish_with, key, move_to, setup, submit_goal, to_verifying,
};
use harness_ledger::budget::{self, Reservation};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::runs::{self, CancelRun, RunRecord};
use harness_ledger::{Ledger, LedgerError};
use harness_protocol::contracts_generated::run_generated::{
    BudgetEntryKind, EffectState, RunState,
};
use serde_json::{Value, json};

const LOST: fn(&RunRecord) -> bool = |_| true;
const ALIVE: fn(&RunRecord) -> bool = |_| false;

fn write_effect(target: &str) -> NewEffect {
    NewEffect {
        kind: "file_write".into(),
        target: target.into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    }
}

fn running(ledger: &Ledger) {
    submit_goal(ledger, "cmd-1", "Διόρθωσε το test").unwrap();
    move_to(ledger, RunState::Running, 0);
}

fn code<T: std::fmt::Debug>(result: Result<T, LedgerError>) -> &'static str {
    result.unwrap_err().code()
}

fn last_payload(ledger: &Ledger) -> Value {
    let event = runs::events_after(ledger, RUN, 0, 100)
        .unwrap()
        .pop()
        .unwrap();
    serde_json::to_value(&event.payload).unwrap()
}

#[test]
fn a_run_of_a_living_worker_is_neither_taken_over_nor_closed() {
    let (home, ledger) = setup();
    running(&ledger);
    let before = (
        runs::get(&ledger, RUN).unwrap(),
        count(&home, "stream_events"),
    );
    assert_eq!(
        code(runs::take_over(&ledger, &key("t"), RUN, ALIVE)),
        "ERR_WORKER_ALIVE"
    );
    assert_eq!(
        code(runs::close(&ledger, &key("c"), RUN, ALIVE)),
        "ERR_WORKER_ALIVE"
    );
    let after = (
        runs::get(&ledger, RUN).unwrap(),
        count(&home, "stream_events"),
    );
    assert_eq!(before, after, "a refusal changes nothing");
    // The refused command was not kept, so the same ID works once the worker is lost.
    assert!(
        !runs::take_over(&ledger, &key("t"), RUN, LOST)
            .unwrap()
            .replayed
    );
}

#[test]
fn a_take_over_gives_a_new_epoch_and_the_lost_worker_can_write_nothing_more() {
    let (_home, ledger) = setup();
    running(&ledger);
    let taken = runs::take_over(&ledger, &key("t"), RUN, LOST)
        .unwrap()
        .value;
    assert_eq!(taken.lease_epoch, 1);
    assert_eq!(
        taken.state,
        RunState::Running,
        "nothing was open, so it goes on"
    );
    assert_eq!(
        last_payload(&ledger),
        json!({"state": "running", "state_reason": "worker_lost"})
    );
    let mut late = event(0, Some("late"), None, vec![]);
    late.lease_epoch = 0;
    assert_eq!(code(runs::append_event(&ledger, &late)), "ERR_STALE_LEASE");
    assert_eq!(
        code(effects::prepare(&ledger, RUN, 0, &write_effect("a"))),
        "ERR_STALE_LEASE"
    );
    assert_eq!(
        code(finish_with(
            &ledger,
            "fin",
            receipt(RUN, "failed", Some("late"), &[])
        )),
        "ERR_STALE_LEASE"
    );
}

#[test]
fn what_a_lost_worker_had_begun_is_unknown_and_nothing_new_is_dispatched_before_it_is_reconciled() {
    let (_home, ledger) = setup();
    running(&ledger);
    let sent = effects::prepare(&ledger, RUN, 0, &write_effect("sent.txt")).unwrap();
    effects::dispatch(&ledger, &sent.effect_id, 0).unwrap();
    let ready = effects::prepare(&ledger, RUN, 0, &write_effect("ready.txt")).unwrap();
    let done = effects::prepare(&ledger, RUN, 0, &write_effect("done.txt")).unwrap();
    effects::dispatch(&ledger, &done.effect_id, 0).unwrap();
    effects::confirm(&ledger, &done.effect_id, 0).unwrap();

    let taken = runs::take_over(&ledger, &key("t"), RUN, LOST)
        .unwrap()
        .value;
    assert_eq!(taken.state, RunState::Reconciling);
    let state = |id: &str| effects::get(&ledger, id).unwrap().state;
    assert_eq!(state(&sent.effect_id), EffectState::Unknown);
    assert_eq!(state(&ready.effect_id), EffectState::Unknown);
    assert_eq!(state(&done.effect_id), EffectState::Confirmed);

    // The new worker holds the lease, and still cannot send the old effect again, prepare a new one, or go on.
    assert_eq!(
        code(effects::dispatch(&ledger, &sent.effect_id, 1)),
        "ERR_INVALID_TRANSITION"
    );
    assert_eq!(
        code(effects::prepare(&ledger, RUN, 1, &write_effect("sent.txt"))),
        "ERR_RECONCILE_REQUIRED"
    );
    let mut go_on = event(0, Some("go-on"), None, vec![]);
    go_on.lease_epoch = 1;
    go_on.next_state = Some(RunState::Running);
    assert_eq!(
        code(runs::append_event(&ledger, &go_on)),
        "ERR_RECONCILE_REQUIRED"
    );
    assert_eq!(
        code(runs::transition(
            &ledger,
            &runs::TransitionRun {
                run_id: RUN.into(),
                lease_epoch: 1,
                to: RunState::Running,
                reason: None
            }
        )),
        "ERR_RECONCILE_REQUIRED"
    );
    effects::reconcile(&ledger, &sent.effect_id).unwrap();
    assert_eq!(
        code(runs::append_event(&ledger, &go_on)),
        "ERR_RECONCILE_REQUIRED",
        "one of the two is still open"
    );
    effects::reconcile(&ledger, &ready.effect_id).unwrap();
    assert_eq!(
        runs::append_event(&ledger, &go_on).unwrap().value.state,
        RunState::Running
    );
}

/// The worker that looks at the effects of a lost one can be lost as well, and a start after a crash leaves a run that
/// reconciles without any worker. Somebody must be able to go on with the look.
#[test]
fn a_run_that_reconciles_is_taken_over_as_well_and_still_waits_for_its_effects() {
    let (_home, ledger) = setup();
    running(&ledger);
    let sent = effects::prepare(&ledger, RUN, 0, &write_effect("sent.txt")).unwrap();
    effects::dispatch(&ledger, &sent.effect_id, 0).unwrap();
    runs::take_over(&ledger, &key("t-1"), RUN, LOST).unwrap();
    assert_eq!(
        code(runs::take_over(&ledger, &key("t-2"), RUN, ALIVE)),
        "ERR_WORKER_ALIVE"
    );
    let third = runs::take_over(&ledger, &key("t-2"), RUN, LOST)
        .unwrap()
        .value;
    assert_eq!(
        (third.state, third.lease_epoch),
        (RunState::Reconciling, 2),
        "a new lease, and the effect is as open as before"
    );
    assert_eq!(
        effects::get(&ledger, &sent.effect_id).unwrap().state,
        EffectState::Unknown
    );
    let mut go_on = event(0, Some("go-on"), None, vec![]);
    go_on.next_state = Some(RunState::Running);
    go_on.lease_epoch = 1;
    assert_eq!(code(runs::append_event(&ledger, &go_on)), "ERR_STALE_LEASE");
    go_on.lease_epoch = 2;
    assert_eq!(
        code(runs::append_event(&ledger, &go_on)),
        "ERR_RECONCILE_REQUIRED"
    );
    effects::reconcile(&ledger, &sent.effect_id).unwrap();
    assert_eq!(
        runs::append_event(&ledger, &go_on).unwrap().value.state,
        RunState::Running
    );
}

/// Between the look and the event that says so nothing is open any more, and the worker is about to go on.
#[test]
fn a_run_whose_living_worker_has_just_looked_is_not_taken_from_it() {
    let (_home, ledger) = setup();
    running(&ledger);
    let sent = effects::prepare(&ledger, RUN, 0, &write_effect("a.txt")).unwrap();
    effects::dispatch(&ledger, &sent.effect_id, 0).unwrap();
    effects::mark_unknown(&ledger, &sent.effect_id, 0).unwrap();
    effects::reconcile(&ledger, &sent.effect_id).unwrap();
    assert_eq!(
        code(runs::close(&ledger, &key("c"), RUN, ALIVE)),
        "ERR_WORKER_ALIVE"
    );
    assert_eq!(
        code(runs::resume(&ledger, &key("r"), RUN, ALIVE)),
        "ERR_WORKER_ALIVE"
    );
    assert_eq!(runs::get(&ledger, RUN).unwrap().lease_epoch, 0);
    let resumed = runs::resume(&ledger, &key("r"), RUN, LOST).unwrap().value;
    assert_eq!((resumed.state, resumed.lease_epoch), (RunState::Queued, 1));
}

#[test]
fn a_repeated_take_over_answers_the_first_time_and_gives_no_third_epoch() {
    let (_home, ledger) = setup();
    running(&ledger);
    let first = runs::take_over(&ledger, &key("t"), RUN, LOST).unwrap();
    // The new worker has begun by now, so the liveness check would say no: the repeat must not ask it.
    let again = runs::take_over(&ledger, &key("t"), RUN, ALIVE).unwrap();
    assert!(again.replayed);
    assert_eq!(first.value, again.value);
    assert_eq!(runs::get(&ledger, RUN).unwrap().lease_epoch, 1);
    assert_eq!(
        code(runs::take_over(&ledger, &key("other"), RUN, ALIVE)),
        "ERR_WORKER_ALIVE"
    );
}

#[test]
fn the_liveness_is_asked_about_the_lease_that_the_transaction_sees() {
    let (_home, ledger) = setup();
    running(&ledger);
    runs::take_lease(&ledger, RUN).unwrap();
    let mut asked = None;
    runs::take_over(&ledger, &key("t"), RUN, |record| {
        asked = Some((record.run_id.clone(), record.lease_epoch));
        true
    })
    .unwrap();
    assert_eq!(asked, Some((RUN.to_owned(), 1)));
}

#[test]
fn a_run_that_waits_or_has_ended_is_not_taken_over() {
    let (_home, ledger) = setup();
    running(&ledger);
    move_to(&ledger, RunState::WaitingApproval, 0);
    for command in ["t-1", "c-1"] {
        let result = if command.starts_with('t') {
            runs::take_over(&ledger, &key(command), RUN, LOST)
        } else {
            runs::close(&ledger, &key(command), RUN, LOST)
        };
        assert_eq!(code(result), "ERR_INVALID_TRANSITION", "{command}");
    }
    runs::cancel(
        &ledger,
        &CancelRun {
            key: key("cancel"),
            run_id: RUN.into(),
            reason: "user_cancelled".into(),
            note: None,
        },
    )
    .unwrap();
    assert_eq!(
        code(runs::take_over(&ledger, &key("t-2"), RUN, LOST)),
        "ERR_INVALID_TRANSITION"
    );
    assert_eq!(
        code(runs::close(&ledger, &key("c-2"), RUN, LOST)),
        "ERR_INVALID_TRANSITION"
    );
    assert_eq!(
        runs::get(&ledger, RUN).unwrap().state,
        RunState::Cancelled,
        "the first end stays"
    );
}

/// A cancel does not undo what was dispatched, and its worker can still say what came of it. Once it is lost nobody can.
#[test]
fn what_a_lost_worker_left_open_in_an_ended_run_becomes_unknown_once() {
    let (home, ledger) = setup();
    running(&ledger);
    let sent = effects::prepare(&ledger, RUN, 0, &write_effect("α.txt")).unwrap();
    effects::dispatch(&ledger, &sent.effect_id, 0).unwrap();
    let state = |id: &str| effects::get(&ledger, id).unwrap().state;
    assert!(!runs::abandon_ended(&ledger, RUN, LOST).unwrap());
    assert_eq!(
        state(&sent.effect_id),
        EffectState::Dispatched,
        "the run goes on"
    );
    let cancel = CancelRun {
        key: key("cancel"),
        run_id: RUN.into(),
        reason: "user_cancelled".into(),
        note: None,
    };
    runs::cancel(&ledger, &cancel).unwrap();
    let events = count(&home, "stream_events");
    assert!(!runs::abandon_ended(&ledger, RUN, ALIVE).unwrap());
    assert_eq!(state(&sent.effect_id), EffectState::Dispatched);

    assert!(runs::abandon_ended(&ledger, RUN, LOST).unwrap());
    assert_eq!(state(&sent.effect_id), EffectState::Unknown);
    let run = runs::get(&ledger, RUN).unwrap();
    assert_eq!((run.state, run.lease_epoch), (RunState::Cancelled, 1));
    assert_eq!(
        count(&home, "stream_events"),
        events,
        "the last event stays the last"
    );
    assert_eq!(
        code(effects::confirm(&ledger, &sent.effect_id, 0)),
        "ERR_STALE_LEASE"
    );
    assert!(!runs::abandon_ended(&ledger, RUN, LOST).unwrap());
    assert_eq!(
        runs::get(&ledger, RUN).unwrap(),
        run,
        "nothing is left to do"
    );
    effects::reconcile(&ledger, &sent.effect_id).unwrap();
}

/// A worker can be lost while it waits for a model, with a charge and no effect. The charge stays counted, and it is reserved no more.
#[test]
fn the_charge_of_an_ended_run_whose_worker_is_lost_is_no_longer_reserved() {
    let (_home, ledger) = setup();
    running(&ledger);
    let ask = Reservation {
        run_id: RUN.into(),
        attempt: 1,
        provider_id: "local".into(),
        tokens_high: 100,
        cost_usd_high: None,
        turn: None,
        model_id: None,
    };
    let entry = budget::reserve(&ledger, &ask).unwrap();
    let cancel = CancelRun {
        key: key("cancel"),
        run_id: RUN.into(),
        reason: "user_cancelled".into(),
        note: None,
    };
    runs::cancel(&ledger, &cancel).unwrap();
    let kind = || budget::get(&ledger, &entry.entry_id).unwrap().kind;
    assert!(!runs::abandon_ended(&ledger, RUN, ALIVE).unwrap());
    assert_eq!(kind(), BudgetEntryKind::Reserved);
    assert!(runs::abandon_ended(&ledger, RUN, LOST).unwrap());
    assert_eq!(kind(), BudgetEntryKind::Uncertain);
    assert_eq!(runs::get(&ledger, RUN).unwrap().lease_epoch, 1);
    assert_eq!(
        code(budget::refund(&ledger, &entry.entry_id, 0)),
        "ERR_STALE_LEASE",
        "nobody may say any more that it was not used"
    );
    assert!(!runs::abandon_ended(&ledger, RUN, LOST).unwrap());
}

#[test]
fn the_charge_of_a_lost_worker_stays_counted() {
    let (_home, ledger) = setup();
    running(&ledger);
    let entry = budget::reserve(
        &ledger,
        &Reservation {
            run_id: RUN.into(),
            attempt: 1,
            provider_id: "local".into(),
            tokens_high: 700,
            cost_usd_high: None,
            turn: None,
            model_id: None,
        },
    )
    .unwrap();
    runs::take_over(&ledger, &key("t"), RUN, LOST).unwrap();
    assert_eq!(
        budget::get(&ledger, &entry.entry_id).unwrap().kind,
        BudgetEntryKind::Uncertain
    );
    assert_eq!(
        code(budget::refund(&ledger, &entry.entry_id, 0)),
        "ERR_STALE_LEASE"
    );
}

#[test]
fn a_run_whose_worker_crashed_is_closed_with_what_it_left_open() {
    let (_home, ledger) = setup();
    running(&ledger);
    let sent = effects::prepare(&ledger, RUN, 0, &write_effect("σημειώσεις.md")).unwrap();
    effects::dispatch(&ledger, &sent.effect_id, 0).unwrap();
    let ended = runs::close(&ledger, &key("c"), RUN, LOST).unwrap().value;
    assert_eq!(ended.state, RunState::Failed);
    assert_eq!(ended.state_reason.as_deref(), Some("crashed"));
    let receipt = serde_json::to_value(ended.receipt.unwrap()).unwrap();
    assert_eq!(receipt["outstanding_effects"][0]["state"], json!("unknown"));
    assert_eq!(
        receipt["outstanding_effects"][0]["target"],
        json!("σημειώσεις.md")
    );
    assert_eq!(
        receipt["usage"]["output_tokens"],
        Value::Null,
        "unknown, not 0"
    );
    assert_eq!(
        last_payload(&ledger),
        json!({"terminal_state": "failed", "state_reason": "crashed"})
    );
    // The worker that comes back after all has lost the run.
    assert_eq!(
        code(effects::confirm(&ledger, &sent.effect_id, 0)),
        "ERR_STALE_LEASE"
    );
    let again = runs::close(&ledger, &key("c"), RUN, ALIVE).unwrap();
    assert!(again.replayed);
}

#[test]
fn a_run_that_reconciles_is_closed_only_when_nothing_is_open() {
    let (_home, ledger) = setup();
    running(&ledger);
    let sent = effects::prepare(&ledger, RUN, 0, &write_effect("a.txt")).unwrap();
    effects::dispatch(&ledger, &sent.effect_id, 0).unwrap();
    effects::mark_unknown(&ledger, &sent.effect_id, 0).unwrap();
    assert_eq!(
        code(runs::close(&ledger, &key("c"), RUN, LOST)),
        "ERR_RECONCILE_REQUIRED"
    );
    effects::reconcile(&ledger, &sent.effect_id).unwrap();
    let ended = runs::close(&ledger, &key("c"), RUN, LOST).unwrap().value;
    assert_eq!(ended.state, RunState::Failed);
    assert_eq!(ended.state_reason.as_deref(), Some("closed_by_reconcile"));
    let receipt = serde_json::to_value(ended.receipt.unwrap()).unwrap();
    assert_eq!(receipt["outstanding_effects"], json!([]));
}

#[test]
fn a_lost_run_can_be_closed_on_low_disk_but_not_taken_over() {
    let (_home, ledger) = setup();
    running(&ledger);
    ledger.set_min_free_bytes(u64::MAX);
    assert_eq!(
        code(runs::take_over(&ledger, &key("t"), RUN, LOST)),
        "ERR_LOW_DISK"
    );
    runs::close(&ledger, &key("c"), RUN, LOST).unwrap();
}

/// The verifying state has a worker too: it runs the checks.
#[test]
fn a_run_that_is_verified_can_be_taken_over() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    to_verifying(&ledger);
    let taken = runs::take_over(&ledger, &key("t"), RUN, LOST)
        .unwrap()
        .value;
    assert_eq!(taken.state, RunState::Verifying);
}
