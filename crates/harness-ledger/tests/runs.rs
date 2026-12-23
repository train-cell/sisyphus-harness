//! Runs: submit and its key, events with their state and effects, the lease, the success rules, cancel,
//! resume, and what a full or low disk does.

mod common;

use common::{Home, contract, fresh, receipt, seed_session};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::runs::{
    self, CancelRun, CommandKey, EventDraft, FinishRun, RunEventRequest, SubmitRun, TransitionRun,
};
use harness_protocol::contracts_generated::run_generated::{ResultReceipt, RunEventType, RunState};
use harness_protocol::decode::decode;
use serde_json::json;
use std::sync::Arc;

const RUN: &str = "run-one";
const SESSION: &str = "session-one";

fn key(command: &str) -> CommandKey {
    CommandKey {
        principal: "owner".into(),
        command_id: command.into(),
    }
}

fn submit_goal(ledger: &harness_ledger::Ledger, command: &str, goal: &str) -> harness_ledger::Result<runs::Answer<runs::RunRecord>> {
    runs::submit(
        ledger,
        SubmitRun {
            key: key(command),
            contract: contract(RUN, SESSION, goal, &[("tests", true)]),
            parent_run_id: None,
        },
    )
}

fn setup() -> (Home, harness_ledger::Ledger) {
    let (home, ledger) = fresh();
    seed_session(&home, SESSION);
    (home, ledger)
}

fn status_event() -> EventDraft {
    EventDraft {
        event_type: RunEventType::Status,
        payload: json!({ "note": "working" }),
        handle: None,
        correlation_id: None,
    }
}

fn event(run_epoch: i64, command: Option<&str>, next: Option<RunState>, effects: Vec<NewEffect>) -> RunEventRequest {
    RunEventRequest {
        key: command.map(key),
        run_id: RUN.into(),
        lease_epoch: run_epoch,
        draft: status_event(),
        next_state: next,
        state_reason: None,
        effects,
    }
}

fn move_to(ledger: &harness_ledger::Ledger, to: RunState, epoch: i64) {
    runs::transition(
        ledger,
        &TransitionRun {
            run_id: RUN.into(),
            lease_epoch: epoch,
            to,
            reason: None,
        },
    )
    .unwrap();
}

/// Brings a fresh run to `verifying`, the only state from which it can succeed.
fn to_verifying(ledger: &harness_ledger::Ledger) {
    let state = runs::get(ledger, RUN).unwrap().state;
    if state == RunState::Accepted {
        move_to(ledger, RunState::Queued, 0);
    }
    if runs::get(ledger, RUN).unwrap().state == RunState::Queued {
        move_to(ledger, RunState::Running, 0);
    }
    move_to(ledger, RunState::Verifying, 0);
}

fn finish_with(ledger: &harness_ledger::Ledger, command: &str, value: serde_json::Value) -> harness_ledger::Result<runs::Answer<runs::RunRecord>> {
    let typed: ResultReceipt = decode(&value).unwrap();
    runs::finish(
        ledger,
        &FinishRun {
            key: key(command),
            lease_epoch: 0,
            receipt: typed,
        },
    )
}

fn count(home: &Home, table: &str) -> i64 {
    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    connection
        .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| row.get(0))
        .unwrap()
}

#[test]
fn submit_creates_the_run_in_accepted_with_its_key() {
    let (home, ledger) = setup();
    let answer = submit_goal(&ledger, "cmd-1", "Fix the parser").unwrap();
    assert!(!answer.replayed);
    assert_eq!(answer.value.state, RunState::Accepted);
    assert_eq!(answer.value.last_seq, 0);
    assert_eq!(answer.value.lease_epoch, 0);
    assert_eq!(answer.value.session_id, SESSION);
    assert_eq!(count(&home, "runs"), 1);
    assert_eq!(count(&home, "run_commands"), 1);
}

#[test]
fn a_repeated_submit_returns_the_first_receipt_and_creates_nothing_new() {
    let (home, ledger) = setup();
    let first = submit_goal(&ledger, "cmd-1", "Fix the parser").unwrap();
    let again = submit_goal(&ledger, "cmd-1", "Fix the parser").unwrap();
    assert!(again.replayed);
    assert_eq!(again.value, first.value);
    assert_eq!(count(&home, "runs"), 1);
}

#[test]
fn the_same_key_with_other_content_is_a_conflict() {
    let (home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix the parser").unwrap();
    let error = submit_goal(&ledger, "cmd-1", "Delete everything").unwrap_err();
    assert_eq!(error.code(), "ERR_COMMAND_CONFLICT");
    assert_eq!(count(&home, "runs"), 1);
}

#[test]
fn a_new_key_for_a_run_that_exists_is_a_conflict() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix the parser").unwrap();
    let error = submit_goal(&ledger, "cmd-2", "Fix the parser").unwrap_err();
    assert_eq!(error.code(), "ERR_COMMAND_CONFLICT");
}

#[test]
fn a_parent_that_does_not_exist_is_refused_as_not_found() {
    let (_home, ledger) = setup();
    let error = runs::submit(
        &ledger,
        SubmitRun {
            key: key("cmd-1"),
            contract: contract(RUN, SESSION, "child", &[("tests", true)]),
            parent_run_id: Some("no-such-run".into()),
        },
    )
    .unwrap_err();
    assert_eq!(error.code(), "ERR_NOT_FOUND");
}

#[test]
fn a_contract_outside_the_schema_is_refused_with_its_protocol_code() {
    let (_home, ledger) = setup();
    let mut bad = contract(RUN, SESSION, "x", &[("tests", true)]);
    bad.goal = String::new();
    let error = runs::submit(
        &ledger,
        SubmitRun {
            key: key("cmd-1"),
            contract: bad,
            parent_run_id: None,
        },
    )
    .unwrap_err();
    assert!(error.code().starts_with("ERR_SCHEMA_"), "{}", error.code());
}

#[test]
fn a_greek_goal_is_stored_and_read_back_as_written() {
    let (_home, ledger) = setup();
    let goal = "Διόρθωσε τον αναλυτή — fix the parser";
    submit_goal(&ledger, "cmd-1", goal).unwrap();
    assert_eq!(runs::get(&ledger, RUN).unwrap().contract.goal, goal);
}

#[test]
fn an_event_writes_its_state_its_sequence_and_its_effect_together() {
    let (home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    let effect = NewEffect {
        kind: "file_write".into(),
        target: "src/lib.rs".into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    };
    let answer = runs::append_event(&ledger, &event(0, Some("ev-1"), Some(RunState::Queued), vec![effect])).unwrap();
    assert_eq!(answer.value.run_seq, 1);
    assert_eq!(answer.value.state, RunState::Queued);
    let run = runs::get(&ledger, RUN).unwrap();
    assert_eq!((run.state, run.last_seq), (RunState::Queued, 1));
    let effects = effects::list_for_run(&ledger, RUN).unwrap();
    assert_eq!(effects.len(), 1);
    assert_eq!(effects[0].state, harness_protocol::contracts_generated::run_generated::EffectState::Prepared);
    assert_eq!(count(&home, "stream_events"), 1);
}

#[test]
fn a_refused_event_leaves_no_row_behind() {
    let (home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    // accepted -> waiting_input is not in the table, so the event with it is refused as a whole.
    let effect = NewEffect {
        kind: "file_write".into(),
        target: "src/lib.rs".into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    };
    let error = runs::append_event(&ledger, &event(0, None, Some(RunState::WaitingInput), vec![effect])).unwrap_err();
    assert_eq!(error.code(), "ERR_INVALID_TRANSITION");
    assert_eq!(count(&home, "stream_events"), 0);
    assert_eq!(count(&home, "effects"), 0);
    assert_eq!(runs::get(&ledger, RUN).unwrap().last_seq, 0);
}

#[test]
fn a_repeated_event_with_its_command_id_returns_the_first_receipt() {
    let (home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    let first = runs::append_event(&ledger, &event(0, Some("ev-1"), None, vec![])).unwrap();
    let again = runs::append_event(&ledger, &event(0, Some("ev-1"), None, vec![])).unwrap();
    assert!(again.replayed);
    assert_eq!(again.value, first.value);
    assert_eq!(count(&home, "stream_events"), 1);
}

#[test]
fn run_sequence_has_no_gaps_and_no_repeats_under_many_threads() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    let ledger = Arc::new(ledger);
    let threads: Vec<_> = (0..8)
        .map(|_| {
            let ledger = Arc::clone(&ledger);
            std::thread::spawn(move || {
                for _ in 0..25 {
                    runs::append_event(&ledger, &event(0, None, None, vec![])).unwrap();
                }
            })
        })
        .collect();
    for thread in threads {
        thread.join().unwrap();
    }
    let run = runs::get(&ledger, RUN).unwrap();
    assert_eq!(run.last_seq, 200);
    let events = runs::events_after(&ledger, RUN, 0, 1000).unwrap();
    let sequence: Vec<i64> = events.iter().map(|event| event.run_seq).collect();
    assert_eq!(sequence, (1..=200).collect::<Vec<i64>>());
}

#[test]
fn events_after_a_cursor_come_back_in_order() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    for _ in 0..5 {
        runs::append_event(&ledger, &event(0, None, None, vec![])).unwrap();
    }
    let after_two: Vec<i64> = runs::events_after(&ledger, RUN, 2, 100)
        .unwrap()
        .iter()
        .map(|event| event.run_seq)
        .collect();
    assert_eq!(after_two, vec![3, 4, 5]);
}

#[test]
fn a_worker_with_an_old_lease_loses_its_right_to_write() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    let first = runs::append_event(&ledger, &event(0, None, None, vec![])).unwrap();
    assert_eq!(first.value.run_seq, 1);
    let lease = runs::take_lease(&ledger, RUN).unwrap();
    assert_eq!(lease.lease_epoch, 1);
    let stale = runs::append_event(&ledger, &event(0, None, None, vec![])).unwrap_err();
    assert_eq!(stale.code(), "ERR_STALE_LEASE");
    let fresh_write = runs::append_event(&ledger, &event(1, None, None, vec![])).unwrap();
    assert_eq!(fresh_write.value.run_seq, 2);
}

#[test]
fn a_state_outside_the_table_is_refused_and_a_terminal_state_needs_a_receipt() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    let bad = runs::transition(
        &ledger,
        &TransitionRun {
            run_id: RUN.into(),
            lease_epoch: 0,
            to: RunState::Paused,
            reason: None,
        },
    )
    .unwrap_err();
    assert_eq!(bad.code(), "ERR_INVALID_TRANSITION");
    let terminal = runs::transition(
        &ledger,
        &TransitionRun {
            run_id: RUN.into(),
            lease_epoch: 0,
            to: RunState::Succeeded,
            reason: None,
        },
    )
    .unwrap_err();
    assert_eq!(terminal.code(), "ERR_CONTRACT_RULE");
}

#[test]
fn success_needs_every_required_check_to_have_passed() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    to_verifying(&ledger);
    let not_passed = finish_with(&ledger, "fin-1", receipt(RUN, "succeeded", None, &[("tests", "failed")])).unwrap_err();
    assert_eq!(not_passed.code(), "ERR_CONTRACT_RULE");
    let missing = finish_with(&ledger, "fin-2", receipt(RUN, "succeeded", None, &[])).unwrap_err();
    assert_eq!(missing.code(), "ERR_CONTRACT_RULE");
    let passed = finish_with(&ledger, "fin-3", receipt(RUN, "succeeded", None, &[("tests", "passed")])).unwrap();
    assert_eq!(passed.value.state, RunState::Succeeded);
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
    let error = finish_with(&ledger, "fin-1", receipt(RUN, "succeeded", None, &[("tests", "passed")])).unwrap_err();
    assert_eq!(error.code(), "ERR_RECONCILE_REQUIRED");
}

#[test]
fn a_receipt_is_written_once_and_never_changes() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    to_verifying(&ledger);
    let first = finish_with(&ledger, "fin-1", receipt(RUN, "succeeded", None, &[("tests", "passed")])).unwrap();
    let again = finish_with(&ledger, "fin-1", receipt(RUN, "succeeded", None, &[("tests", "passed")])).unwrap();
    assert!(again.replayed);
    assert_eq!(again.value, first.value);
    let other = finish_with(&ledger, "fin-2", receipt(RUN, "failed", Some("tests_failed"), &[])).unwrap_err();
    assert_eq!(other.code(), "ERR_INVALID_TRANSITION");
    let stored = runs::receipt(&ledger, RUN).unwrap().unwrap();
    assert_eq!(stored.terminal_state, harness_protocol::contracts_generated::run_generated::TerminalState::Succeeded);
}

#[test]
fn a_run_that_fails_needs_a_state_reason() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    let error = finish_with(&ledger, "fin-1", receipt(RUN, "failed", None, &[])).unwrap_err();
    assert_eq!(error.code(), "ERR_CONTRACT_RULE");
    let failed = finish_with(&ledger, "fin-2", receipt(RUN, "failed", Some("tests_failed"), &[])).unwrap();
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
        },
    )
    .unwrap();
    assert_eq!(runs::take_lease(&ledger, RUN).unwrap_err().code(), "ERR_INVALID_TRANSITION");
    let resume = runs::resume(&ledger, &key("resume-1"), RUN).unwrap_err();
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
    let resumed = runs::resume(&ledger, &key("resume-1"), RUN).unwrap();
    assert_eq!(resumed.value.state, RunState::Queued);
    let again = runs::resume(&ledger, &key("resume-1"), RUN).unwrap();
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
    assert_eq!(runs::get(&ledger, RUN).unwrap().state, RunState::Reconciling);
    assert_eq!(
        runs::resume(&ledger, &key("resume-1"), RUN).unwrap_err().code(),
        "ERR_RECONCILE_REQUIRED"
    );
    effects::reconcile(&ledger, &effect.effect_id).unwrap();
    let resumed = runs::resume(&ledger, &key("resume-1"), RUN).unwrap();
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
    ledger.set_page_quota(u32::try_from(pages).unwrap()).unwrap();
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
