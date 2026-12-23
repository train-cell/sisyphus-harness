//! The stream: token text as frames of at most 64 code points, replay from a cursor, pruning of finished frames
//! that keeps the sequence gap-free, and the low-disk order (diagnostics shed, mutations refused, reads kept).
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{contract, fresh_clocked, seed_session_on};
use harness_ledger::effects::NewEffect;
use harness_ledger::retention;
use harness_ledger::runs::{self, CancelRun, CommandKey, EventDraft, RunEventRequest, SubmitRun};
use harness_ledger::stream::{self, FRAME_CODE_POINTS};
use harness_protocol::contracts_generated::run_generated::{RunEventType, RunState};
use serde_json::json;

const RUN: &str = "run-one";
const EIGHT_DAYS_MS: i64 = 8 * 24 * 60 * 60 * 1000;

fn key(command: &str) -> CommandKey {
    CommandKey {
        principal: "owner".into(),
        command_id: command.into(),
    }
}

fn running_run(ledger: &harness_ledger::Ledger) {
    seed_session_on(ledger, "session-one");
    runs::submit(
        ledger,
        SubmitRun {
            key: key("cmd-1"),
            contract: contract(RUN, "session-one", "Γράψε", &[("tests", true)]),
            parent_run_id: None,
        },
    )
    .unwrap();
    for (state, command) in [(RunState::Queued, "q"), (RunState::Running, "r")] {
        runs::append_event(
            ledger,
            &RunEventRequest {
                key: Some(key(command)),
                run_id: RUN.into(),
                lease_epoch: 0,
                draft: EventDraft {
                    event_type: RunEventType::Status,
                    payload: json!({ "note": "ξεκινά" }),
                    handle: None,
                    correlation_id: None,
                },
                next_state: Some(state),
                state_reason: None,
                effects: Vec::<NewEffect>::new(),
            },
        )
        .unwrap();
    }
}

fn greek_text(characters: usize) -> String {
    "αβγδεζηθικλμνξοπρστυφχψω"
        .chars()
        .cycle()
        .take(characters)
        .collect()
}

#[test]
fn token_text_becomes_frames_of_at_most_64_code_points_each_with_its_own_sequence_number() {
    let (_home, ledger, _clock) = fresh_clocked();
    running_run(&ledger);
    let text = greek_text(150);
    let written = stream::append_text(&ledger, RUN, 0, &text).unwrap();
    assert_eq!(written.value, 3, "64 + 64 + 22 code points");
    let events = stream::replay(&ledger, RUN, 2, 100).unwrap();
    assert_eq!(events.len(), 3);
    assert_eq!(
        events.iter().map(|e| e.run_seq).collect::<Vec<_>>(),
        vec![3, 4, 5],
        "no gap in the run"
    );
    let joined: String = events
        .iter()
        .map(|event| event.payload["text"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        joined, text,
        "the frames rebuild the text, Greek letters whole"
    );
    assert!(
        events.iter().all(
            |event| event.payload["text"].as_str().unwrap().chars().count() <= FRAME_CODE_POINTS
        )
    );
}

#[test]
fn a_cursor_replays_only_what_came_after_it() {
    let (_home, ledger, _clock) = fresh_clocked();
    running_run(&ledger);
    stream::append_text(&ledger, RUN, 0, &greek_text(70)).unwrap();
    // 70 code points are two frames (64 and 6), so the run has sequences 1 and 2 from setup, then 3 and 4.
    let after = stream::replay(&ledger, RUN, 3, 100).unwrap();
    assert_eq!(after.iter().map(|e| e.run_seq).collect::<Vec<_>>(), vec![4]);
    assert_eq!(stream::replay(&ledger, RUN, 4, 100).unwrap().len(), 0);
}

#[test]
fn text_for_a_finished_run_or_with_an_old_lease_is_refused() {
    let (_home, ledger, _clock) = fresh_clocked();
    running_run(&ledger);
    assert_eq!(
        stream::append_text(&ledger, RUN, 9, "x")
            .unwrap_err()
            .code(),
        "ERR_STALE_LEASE"
    );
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
        stream::append_text(&ledger, RUN, 0, "x")
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn pruning_removes_the_text_of_finished_frames_after_seven_days_and_keeps_the_rows_and_the_control_events()
 {
    let (_home, ledger, clock) = fresh_clocked();
    running_run(&ledger);
    stream::append_text(&ledger, RUN, 0, &greek_text(130)).unwrap();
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
    let before = stream::replay(&ledger, RUN, 0, 100).unwrap().len();
    clock.advance(EIGHT_DAYS_MS);
    let report = retention::prune_expired(&ledger).unwrap();
    assert_eq!(
        report.frames_pruned, 3,
        "the three token frames of the finished run"
    );
    let events = stream::replay(&ledger, RUN, 0, 100).unwrap();
    assert_eq!(
        events.len(),
        before,
        "no row was deleted, so the sequence has no gap"
    );
    assert!(
        events
            .iter()
            .filter(|e| e.event_type == RunEventType::TokenDelta)
            .all(|e| e.payload.get("pruned") == Some(&json!(true)) && e.payload.len() == 1)
    );
    assert!(
        events
            .iter()
            .any(|e| e.event_type == RunEventType::Status && e.payload["note"] == "ξεκινά"),
        "status events stay"
    );
    assert_eq!(
        retention::prune_expired(&ledger).unwrap().frames_pruned,
        0,
        "a second pass finds nothing new"
    );
}

#[test]
fn a_running_runs_frames_are_kept_however_old_they_are() {
    let (_home, ledger, clock) = fresh_clocked();
    running_run(&ledger);
    stream::append_text(&ledger, RUN, 0, "ζωντανό κείμενο").unwrap();
    clock.advance(EIGHT_DAYS_MS);
    assert_eq!(retention::prune_expired(&ledger).unwrap().frames_pruned, 0);
    assert_eq!(stream::replay(&ledger, RUN, 2, 10).unwrap().len(), 1);
}

#[test]
fn on_low_disk_token_frames_are_shed_while_a_run_can_still_be_read() {
    let (_home, ledger, _clock) = fresh_clocked();
    running_run(&ledger);
    ledger.set_min_free_bytes(u64::MAX);
    let shed = stream::append_text(&ledger, RUN, 0, "δεν θα γραφτεί").unwrap();
    assert_eq!(
        shed.value, 0,
        "diagnostics are shed first, without an error"
    );
    assert_eq!(
        runs::get(&ledger, RUN).unwrap().last_seq,
        2,
        "reading still works"
    );
    ledger.set_min_free_bytes(0);
    assert_eq!(stream::replay(&ledger, RUN, 2, 10).unwrap().len(), 0);
}

#[test]
fn on_low_disk_new_mutations_are_refused_and_reads_keep_working() {
    let (_home, ledger, _clock) = fresh_clocked();
    running_run(&ledger);
    ledger.set_min_free_bytes(u64::MAX);
    let refused = runs::append_event(
        &ledger,
        &RunEventRequest {
            key: Some(key("ev-new")),
            run_id: RUN.into(),
            lease_epoch: 0,
            draft: EventDraft {
                event_type: RunEventType::Status,
                payload: json!({ "note": "νέο" }),
                handle: None,
                correlation_id: None,
            },
            next_state: None,
            state_reason: None,
            effects: vec![],
        },
    )
    .unwrap_err();
    assert_eq!(refused.code(), "ERR_LOW_DISK");
    assert_eq!(
        harness_ledger::sessions::get(&ledger, "session-one")
            .unwrap()
            .session_id,
        "session-one"
    );
    assert_eq!(
        runs::get(&ledger, RUN).unwrap().last_seq,
        2,
        "nothing new was written"
    );
    ledger.set_min_free_bytes(0);
}

#[test]
fn a_replay_of_a_stored_receipt_still_works_on_low_disk() {
    let (_home, ledger, _clock) = fresh_clocked();
    running_run(&ledger);
    let request = RunEventRequest {
        key: Some(key("q")),
        run_id: RUN.into(),
        lease_epoch: 0,
        draft: EventDraft {
            event_type: RunEventType::Status,
            payload: json!({ "note": "ξεκινά" }),
            handle: None,
            correlation_id: None,
        },
        next_state: Some(RunState::Queued),
        state_reason: None,
        effects: vec![],
    };
    ledger.set_min_free_bytes(u64::MAX);
    let again = runs::append_event(&ledger, &request).unwrap();
    assert!(
        again.replayed,
        "a repeat changes nothing, so it is answered from the stored receipt"
    );
    ledger.set_min_free_bytes(0);
}
