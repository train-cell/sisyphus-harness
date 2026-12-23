//! Runs: submit and its key, events with their state and effects, the lease, the success rules, cancel,
//! resume, and what a full or low disk does.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{contract, seed_session};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::runs::{self, CommandKey, SubmitRun, TransitionRun};
use harness_protocol::contracts_generated::run_generated::RunState;
use std::sync::Arc;

use common::runs::*;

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
    assert_eq!(count(&home, "commands"), 1);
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
    let answer = runs::append_event(
        &ledger,
        &event(0, Some("ev-1"), Some(RunState::Queued), vec![effect]),
    )
    .unwrap();
    assert_eq!(answer.value.run_seq, 1);
    assert_eq!(answer.value.state, RunState::Queued);
    let run = runs::get(&ledger, RUN).unwrap();
    assert_eq!((run.state, run.last_seq), (RunState::Queued, 1));
    let effects = effects::list_for_run(&ledger, RUN).unwrap();
    assert_eq!(effects.len(), 1);
    assert_eq!(
        effects[0].state,
        harness_protocol::contracts_generated::run_generated::EffectState::Prepared
    );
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
    let error = runs::append_event(
        &ledger,
        &event(0, None, Some(RunState::WaitingInput), vec![effect]),
    )
    .unwrap_err();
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

/// A session that names no project belongs to the home project. It is as unknown to a run of a project as one that is not there.
#[test]
fn a_run_enters_only_a_session_of_its_own_project() {
    let (home, ledger) = setup();
    seed_session(&home, "session-home");
    rusqlite::Connection::open(home.ledger_path())
        .unwrap()
        .execute(
            "UPDATE sessions SET project_id = NULL WHERE session_id = 'session-home'",
            [],
        )
        .unwrap();
    let submit = |project: &str, session: &str| {
        let run = format!("{project}-{session}");
        let mut contract = contract(&run, session, "Διόρθωσε", &[("tests", true)]);
        contract.project.project_id.0 = project.into();
        let request = SubmitRun {
            key: key(&run),
            contract,
            parent_run_id: None,
        };
        runs::submit(&ledger, request).map(|answer| answer.value.state)
    };
    assert_eq!(submit("project-one", SESSION).unwrap(), RunState::Accepted);
    assert_eq!(submit("home", "session-home").unwrap(), RunState::Accepted);
    for (project, session) in [
        ("home", SESSION),
        ("project-one", "session-home"),
        ("project-one", "session-none"),
    ] {
        let refused = submit(project, session).unwrap_err();
        assert_eq!(refused.code(), "ERR_NOT_FOUND", "{project} {session}");
        assert_eq!(
            refused.to_string(),
            format!("session {session} was not found")
        );
    }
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
    // The same for a worker, with an event that has nothing else to be refused for.
    let bad = runs::append_event(&ledger, &event(0, None, Some(RunState::Paused), vec![]));
    assert_eq!(bad.unwrap_err().code(), "ERR_INVALID_TRANSITION");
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

/// A resume starts a new lease epoch, so the worker that held the run before is stale. The same resume again
/// gives the stored answer, with the same epoch.
#[test]
fn a_resume_starts_a_new_lease_epoch_and_the_old_one_is_stale() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    let lease = runs::take_lease(&ledger, RUN).unwrap();
    assert_eq!(lease.lease_epoch, 1);
    for to in [RunState::Running, RunState::WaitingInput] {
        runs::transition(
            &ledger,
            &TransitionRun {
                run_id: RUN.into(),
                lease_epoch: 1,
                to,
                reason: None,
            },
        )
        .unwrap();
    }
    let key = CommandKey {
        principal: "owner".into(),
        command_id: "cmd-resume".into(),
    };
    let resumed = runs::resume(&ledger, &key, RUN, |_| true).unwrap();
    assert_eq!(resumed.value.lease_epoch, 2, "a new lease epoch");
    assert_eq!(resumed.value.state, RunState::Queued);
    let stale = runs::append_event(&ledger, &event(1, None, None, vec![])).unwrap_err();
    assert_eq!(stale.code(), "ERR_STALE_LEASE");
    let again = runs::resume(&ledger, &key, RUN, |_| true).unwrap();
    assert_eq!(
        again.value.lease_epoch, 2,
        "the same command gives the stored answer"
    );
}

#[test]
fn a_feed_reports_a_gap_when_a_row_after_the_cursor_is_missing() {
    let (home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix the parser").unwrap();
    for n in 0..5 {
        runs::append_event(&ledger, &event(0, Some(&format!("ev-{n}")), None, vec![])).unwrap();
    }
    let whole = runs::feed(&ledger, RUN, 0, 10).unwrap();
    assert!(whole.contiguous, "no row is missing");
    assert_eq!(
        whole.record.last_seq, 5,
        "the committed mark of the same commit"
    );
    assert_eq!(whole.events.len(), 5);
    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    connection
        .execute(
            "DELETE FROM stream_events WHERE run_id = ?1 AND run_seq = 3",
            [RUN],
        )
        .unwrap();
    drop(connection);
    assert!(
        !runs::feed(&ledger, RUN, 0, 10).unwrap().contiguous,
        "a row after 0 is missing"
    );
    assert!(
        !runs::feed(&ledger, RUN, 2, 10).unwrap().contiguous,
        "the gap is right after 2"
    );
    let after = runs::feed(&ledger, RUN, 3, 10).unwrap();
    assert!(
        after.contiguous,
        "after the missing row the rows follow without a gap"
    );
    let seqs: Vec<i64> = after.events.iter().map(|event| event.run_seq).collect();
    assert_eq!(seqs, vec![4, 5]);
    assert!(
        !runs::feed(&ledger, RUN, 6, 10).unwrap().contiguous,
        "a cursor ahead of the committed mark is not contiguous"
    );
    let at_head = runs::feed(&ledger, RUN, 5, 10).unwrap();
    assert!(at_head.contiguous && at_head.events.is_empty());
}
