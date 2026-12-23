//! Every end of a run writes exactly one terminal event, in the same transaction as the state change: `done` for a
//! run that succeeded, `error` for every other end, with the terminal state in its payload. A run that has ended
//! gets no event after its terminal one, and a second end is refused and adds nothing.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::receipt;
use common::runs::*;
use harness_ledger::runs::{self, CancelRun};
use harness_protocol::contracts_generated::run_generated::RunState;
use serde_json::Value;

/// The events of the run, as JSON, oldest first.
fn events(ledger: &harness_ledger::Ledger) -> Vec<Value> {
    runs::feed(ledger, RUN, 0, 1000)
        .unwrap()
        .events
        .iter()
        .map(|event| serde_json::to_value(event).unwrap())
        .collect()
}

/// The run has exactly one terminal event, it is the last event, and it says how the run ended.
fn assert_one_terminal(ledger: &harness_ledger::Ledger, kind: &str, terminal_state: &str) {
    let all = events(ledger);
    let terminal: Vec<&Value> = all
        .iter()
        .filter(|event| matches!(event["event_type"].as_str(), Some("done" | "error")))
        .collect();
    assert_eq!(terminal.len(), 1, "one terminal event: {all:?}");
    assert_eq!(
        all.last(),
        Some(terminal[0]),
        "the terminal event is the last one"
    );
    assert_eq!(terminal[0]["event_type"], kind, "{:?}", terminal[0]);
    assert_eq!(
        terminal[0]["payload"]["terminal_state"], terminal_state,
        "{:?}",
        terminal[0]
    );
    assert_eq!(
        runs::get(ledger, RUN).unwrap().last_seq,
        terminal[0]["run_seq"].as_i64().unwrap(),
        "the run's mark is the terminal event"
    );
}

fn run_to_running(ledger: &harness_ledger::Ledger) {
    move_to(ledger, RunState::Queued, 0);
    move_to(ledger, RunState::Running, 0);
}

#[test]
fn a_run_that_succeeds_ends_with_one_done_event_and_a_second_end_adds_nothing() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    to_verifying(&ledger);
    finish_with(
        &ledger,
        "fin-1",
        receipt(RUN, "succeeded", None, &[("tests", "passed")]),
    )
    .unwrap();
    assert_one_terminal(&ledger, "done", "succeeded");
    let again = finish_with(
        &ledger,
        "fin-2",
        receipt(RUN, "succeeded", None, &[("tests", "passed")]),
    );
    assert!(again.is_err(), "a run that ended is not ended again");
    assert_one_terminal(&ledger, "done", "succeeded");
}

#[test]
fn a_run_that_fails_ends_with_one_error_event_with_its_state() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    run_to_running(&ledger);
    finish_with(
        &ledger,
        "fin-1",
        receipt(RUN, "failed", Some("repeated_failure"), &[]),
    )
    .unwrap();
    assert_one_terminal(&ledger, "error", "failed");
}

#[test]
fn a_run_that_exhausts_its_budget_ends_with_one_error_event_with_its_state() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    run_to_running(&ledger);
    finish_with(
        &ledger,
        "fin-1",
        receipt(RUN, "budget_exhausted", Some("budget_exhausted"), &[]),
    )
    .unwrap();
    assert_one_terminal(&ledger, "error", "budget_exhausted");
}

#[test]
fn a_cancelled_run_ends_with_one_error_event_after_its_note_and_nothing_after_it() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    runs::cancel(
        &ledger,
        &CancelRun {
            key: key("cancel-1"),
            run_id: RUN.into(),
            reason: "user_cancelled".into(),
            note: Some("stop now".into()),
        },
    )
    .unwrap();
    assert_one_terminal(&ledger, "error", "cancelled");
    let all = events(&ledger);
    assert_eq!(all.len(), 2, "the note, then the terminal event: {all:?}");
    assert_eq!(all[0]["event_type"], "status", "the note comes first");
    let again = runs::cancel(
        &ledger,
        &CancelRun {
            key: key("cancel-2"),
            run_id: RUN.into(),
            reason: "user_cancelled".into(),
            note: None,
        },
    );
    assert!(
        again.is_err(),
        "a run that was cancelled is not cancelled again"
    );
    assert_one_terminal(&ledger, "error", "cancelled");
}
