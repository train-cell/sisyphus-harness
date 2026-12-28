//! Runs, the success rules: required checks, open effects, the receipt, cancel, resume, and what a low or full disk does.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::*;
use common::{Home, contract, receipt};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::runs::{self, CancelRun, SubmitRun, TransitionRun};
use harness_protocol::contracts_generated::run_generated::RunState;
use harness_protocol::decode::decode;
use serde_json::json;

#[test]
fn success_needs_every_required_check_to_have_passed() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    to_verifying(&ledger);
    let not_passed = finish_with(
        &ledger,
        "fin-1",
        receipt(RUN, "succeeded", None, &[("tests", "failed")]),
    )
    .unwrap_err();
    assert_eq!(not_passed.code(), "ERR_CONTRACT_RULE");
    let missing = finish_with(&ledger, "fin-2", receipt(RUN, "succeeded", None, &[])).unwrap_err();
    assert_eq!(missing.code(), "ERR_CONTRACT_RULE");
    let passed = finish_with(
        &ledger,
        "fin-3",
        receipt(RUN, "succeeded", None, &[("tests", "passed")]),
    )
    .unwrap();
    assert_eq!(passed.value.state, RunState::Succeeded);
}

/// A check that is not required may be left out. One that was made and is red is no success, whoever says so (D219).
#[test]
fn success_is_refused_over_a_red_check_that_is_not_required() {
    let (_home, ledger) = setup();
    let wish = SubmitRun {
        key: key("cmd-1"),
        contract: contract(RUN, SESSION, "Fix", &[("tests", false)]),
        parent_run_id: None,
    };
    runs::submit(&ledger, wish).unwrap();
    to_verifying(&ledger);
    let end = |id: &str, outcome: &str| {
        let checks = [("tests", outcome)];
        finish_with(&ledger, id, receipt(RUN, "succeeded", None, &checks))
    };
    let red = end("fin-1", "failed").unwrap_err();
    assert_eq!(red.code(), "ERR_CONTRACT_RULE");
    let left_out = end("fin-2", "skipped").unwrap();
    assert_eq!(left_out.value.state, RunState::Succeeded);
}

#[test]
fn success_is_refused_while_an_effect_is_open() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    to_verifying(&ledger);
    effects::prepare(
        &ledger,
        RUN,
        0,
        &NewEffect {
            kind: "file_write".into(),
            target: "src/lib.rs".into(),
            before_sha256: None,
            after_sha256: None,
            approval_id: None,
        },
    )
    .unwrap();
    let error = finish_with(
        &ledger,
        "fin-1",
        receipt(RUN, "succeeded", None, &[("tests", "passed")]),
    )
    .unwrap_err();
    assert_eq!(error.code(), "ERR_RECONCILE_REQUIRED");
}

#[test]
fn a_receipt_is_written_once_and_never_changes() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    to_verifying(&ledger);
    let first = finish_with(
        &ledger,
        "fin-1",
        receipt(RUN, "succeeded", None, &[("tests", "passed")]),
    )
    .unwrap();
    let again = finish_with(
        &ledger,
        "fin-1",
        receipt(RUN, "succeeded", None, &[("tests", "passed")]),
    )
    .unwrap();
    assert!(again.replayed);
    assert_eq!(again.value, first.value);
    let other = finish_with(
        &ledger,
        "fin-2",
        receipt(RUN, "failed", Some("tests_failed"), &[]),
    )
    .unwrap_err();
    assert_eq!(other.code(), "ERR_INVALID_TRANSITION");
    let stored = runs::receipt(&ledger, RUN).unwrap().unwrap();
    assert_eq!(
        stored.terminal_state,
        harness_protocol::contracts_generated::run_generated::TerminalState::Succeeded
    );
}

#[test]
fn a_run_that_fails_needs_a_state_reason() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    let error = finish_with(&ledger, "fin-1", receipt(RUN, "failed", None, &[])).unwrap_err();
    assert_eq!(error.code(), "ERR_CONTRACT_RULE");
    let failed = finish_with(
        &ledger,
        "fin-2",
        receipt(RUN, "failed", Some("tests_failed"), &[]),
    )
    .unwrap();
    assert_eq!(failed.value.state_reason.as_deref(), Some("tests_failed"));
}

#[test]
fn cancel_writes_a_receipt_that_lists_the_open_effects() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    let open = effects::prepare(
        &ledger,
        RUN,
        0,
        &NewEffect {
            kind: "remote_merge".into(),
            target: "main".into(),
            before_sha256: None,
            after_sha256: None,
            approval_id: None,
        },
    )
    .unwrap();
    let cancelled = runs::cancel(
        &ledger,
        &CancelRun {
            key: key("cancel-1"),
            run_id: RUN.into(),
            reason: "user_cancelled".into(),
            note: None,
        },
    )
    .unwrap();
    assert_eq!(cancelled.value.state, RunState::Cancelled);
    let stored = cancelled.value.receipt.unwrap();
    assert_eq!(stored.outstanding_effects.len(), 1);
    assert_eq!(stored.outstanding_effects[0].effect_id.0, open.effect_id);
    let repeat = runs::cancel(
        &ledger,
        &CancelRun {
            key: key("cancel-1"),
            run_id: RUN.into(),
            reason: "user_cancelled".into(),
            note: None,
        },
    )
    .unwrap();
    assert!(repeat.replayed);
}

#[test]
fn a_cancelled_run_cannot_take_a_lease_or_resume() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    runs::cancel(
        &ledger,
        &CancelRun {
            key: key("cancel-1"),
            run_id: RUN.into(),
            reason: "user_cancelled".into(),
            note: None,
        },
    )
    .unwrap();
    assert_eq!(
        runs::take_lease(&ledger, RUN).unwrap_err().code(),
        "ERR_INVALID_TRANSITION"
    );
    let resume = runs::resume(&ledger, &key("resume-1"), RUN, |_| true).unwrap_err();
    assert_eq!(resume.code(), "ERR_INVALID_TRANSITION");
}

#[test]
fn a_waiting_run_resumes_to_queued_once() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    move_to(&ledger, RunState::Queued, 0);
    move_to(&ledger, RunState::Running, 0);
    runs::transition(
        &ledger,
        &TransitionRun {
            run_id: RUN.into(),
            lease_epoch: 0,
            to: RunState::WaitingInput,
            reason: Some("needs_answer".into()),
        },
    )
    .unwrap();
    let resumed = runs::resume(&ledger, &key("resume-1"), RUN, |_| true).unwrap();
    assert_eq!(resumed.value.state, RunState::Queued);
    let again = runs::resume(&ledger, &key("resume-1"), RUN, |_| true).unwrap();
    assert!(again.replayed);
}

#[test]
fn a_reconciling_run_resumes_only_after_its_unknown_effect_is_reconciled() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    move_to(&ledger, RunState::Queued, 0);
    move_to(&ledger, RunState::Running, 0);
    let effect = effects::prepare(
        &ledger,
        RUN,
        0,
        &NewEffect {
            kind: "file_write".into(),
            target: "src/lib.rs".into(),
            before_sha256: None,
            after_sha256: None,
            approval_id: None,
        },
    )
    .unwrap();
    effects::dispatch(&ledger, &effect.effect_id, 0).unwrap();
    effects::mark_unknown(&ledger, &effect.effect_id, 0).unwrap();
    assert_eq!(
        runs::get(&ledger, RUN).unwrap().state,
        RunState::Reconciling
    );
    assert_eq!(
        runs::resume(&ledger, &key("resume-1"), RUN, |_| true)
            .unwrap_err()
            .code(),
        "ERR_RECONCILE_REQUIRED"
    );
    effects::reconcile(&ledger, &effect.effect_id).unwrap();
    let resumed = runs::resume(&ledger, &key("resume-1"), RUN, |_| true).unwrap();
    assert_eq!(resumed.value.state, RunState::Queued);
}

#[test]
fn a_low_disk_refuses_new_runs_but_reads_still_work() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    ledger.set_min_free_bytes(u64::MAX);
    let error = runs::submit(
        &ledger,
        SubmitRun {
            key: key("cmd-2"),
            contract: contract("run-two", SESSION, "second", &[("tests", true)]),
            parent_run_id: None,
        },
    )
    .unwrap_err();
    assert_eq!(error.code(), "ERR_LOW_DISK");
    assert_eq!(runs::get(&ledger, RUN).unwrap().state, RunState::Accepted);
    ledger.set_min_free_bytes(0);
}

#[test]
fn a_full_disk_keeps_the_old_state_and_recovers_when_space_comes_back() {
    let (home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    let pages: i64 = rusqlite::Connection::open(home.ledger_path())
        .unwrap()
        .query_row("PRAGMA page_count", [], |row| row.get(0))
        .unwrap();
    ledger
        .set_page_quota(u32::try_from(pages).unwrap())
        .unwrap();
    // An event with 300 kB of text needs pages that the quota does not allow.
    let mut big = event(0, Some("ev-big"), None, vec![]);
    big.draft.payload = json!({ "text": "x".repeat(300_000) });
    let error = runs::append_event(&ledger, &big).unwrap_err();
    assert_eq!(error.code(), "ERR_LOW_DISK");
    assert_eq!(runs::get(&ledger, RUN).unwrap().last_seq, 0);
    ledger.set_page_quota(1_073_741_823).unwrap();
    let ok = runs::append_event(&ledger, &big).unwrap();
    assert_eq!(ok.value.run_seq, 1);
}

#[test]
fn the_receipt_of_a_submitted_contract_round_trips_its_json() {
    let (_home, ledger) = setup();
    let answer = submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    let value = serde_json::to_value(&answer.value.contract).unwrap();
    let back: harness_protocol::contracts_generated::run_generated::TaskContract =
        decode(&value).unwrap();
    assert_eq!(back.goal, "Fix");
    assert!(answer.value.receipt.is_none());
    let _ = Home::new();
}
