//! Every change of a run's state is one event in the same transaction, a repeated command is one change also at the
//! same moment, and recovery works on low disk (plan Appendix A, "Durable rules" and "Storage limits").
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::open_at;
use common::runs::{RUN, count, event, key, move_to, setup, submit_goal};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::runs::{self, CancelRun, TransitionRun};
use harness_ledger::{Ledger, journal, retention};
use harness_protocol::contracts_generated::run_generated::RunState;
use serde_json::{Value, json};

fn write_effect() -> NewEffect {
    NewEffect {
        kind: "file_write".into(),
        target: "src/κώδικας.rs".into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    }
}

/// The state that each event of the run tells, in order, for the events that tell one.
fn told(ledger: &Ledger) -> Vec<Value> {
    runs::events_after(ledger, RUN, 0, 100)
        .unwrap()
        .into_iter()
        .filter_map(|event| {
            serde_json::to_value(&event.payload)
                .unwrap()
                .get("state")
                .cloned()
        })
        .collect()
}

#[test]
fn a_transition_and_a_resume_each_leave_one_event_with_the_new_state() {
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
    let answer = runs::resume(&ledger, &key("resume-1"), RUN, |_| true).unwrap();
    assert_eq!(
        told(&ledger),
        vec![
            json!("queued"),
            json!("running"),
            json!("waiting_input"),
            json!("queued")
        ]
    );
    assert_eq!(
        answer.value.last_seq, 4,
        "the answer counts the event of the resume itself"
    );
    let again = runs::resume(&ledger, &key("resume-1"), RUN, |_| true).unwrap();
    assert!(again.replayed);
    assert_eq!(told(&ledger).len(), 4, "a repeat tells nothing new");
}

#[test]
fn an_unknown_effect_and_a_restart_tell_that_the_run_reconciles() {
    let (home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    move_to(&ledger, RunState::Queued, 0);
    move_to(&ledger, RunState::Running, 0);
    let first = effects::prepare(&ledger, RUN, 0, &write_effect()).unwrap();
    effects::dispatch(&ledger, &first.effect_id, 0).unwrap();
    effects::mark_unknown(&ledger, &first.effect_id, 0).unwrap();
    assert_eq!(told(&ledger).last(), Some(&json!("reconciling")));

    effects::reconcile(&ledger, &first.effect_id).unwrap();
    runs::resume(&ledger, &key("resume-1"), RUN, |_| true).unwrap();
    effects::prepare(&ledger, RUN, 1, &write_effect()).unwrap();
    let before = told(&ledger).len();
    drop(ledger);
    let ledger = open_at(&home.ledger_path());
    let after = told(&ledger);
    assert_eq!(after.len(), before + 1);
    assert_eq!(after.last(), Some(&json!("reconciling")));
    let run = runs::get(&ledger, RUN).unwrap();
    let sequence: Vec<i64> = runs::events_after(&ledger, RUN, 0, 100)
        .unwrap()
        .iter()
        .map(|event| event.run_seq)
        .collect();
    assert_eq!(sequence, (1..=run.last_seq).collect::<Vec<_>>());
}

#[test]
fn the_same_event_command_at_the_same_moment_is_one_event_with_one_answer() {
    let (home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    for round in 0..40 {
        let command = format!("ev-{round}");
        let barrier = std::sync::Barrier::new(6);
        let answers: Vec<_> = std::thread::scope(|scope| {
            let workers: Vec<_> = (0..6)
                .map(|_| {
                    scope.spawn(|| {
                        barrier.wait();
                        runs::append_event(&ledger, &event(0, Some(&command), None, vec![]))
                    })
                })
                .collect();
            workers
                .into_iter()
                .map(|worker| worker.join().unwrap())
                .collect()
        });
        for answer in answers {
            let answer = answer.expect("a repeat gets the stored answer");
            assert_eq!(answer.value.run_seq, round + 1);
        }
    }
    assert_eq!(count(&home, "stream_events"), 40);
}

#[test]
fn on_low_disk_what_has_begun_can_end_and_nothing_new_begins() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    move_to(&ledger, RunState::Queued, 0);
    move_to(&ledger, RunState::Running, 0);
    let effect = effects::prepare(&ledger, RUN, 0, &write_effect()).unwrap();
    effects::dispatch(&ledger, &effect.effect_id, 0).unwrap();
    ledger.set_min_free_bytes(u64::MAX);
    assert_eq!(
        effects::prepare(&ledger, RUN, 0, &write_effect())
            .unwrap_err()
            .code(),
        "ERR_LOW_DISK",
        "a new effect does not begin"
    );
    effects::confirm(&ledger, &effect.effect_id, 0).expect("the outcome of an effect is kept");
    let ended = runs::cancel(
        &ledger,
        &CancelRun {
            key: key("cmd-cancel"),
            run_id: RUN.into(),
            reason: "user_cancelled".into(),
            note: None,
        },
    )
    .expect("the reserve is there for the receipt");
    assert!(ended.value.receipt.is_some());
    retention::prune_expired(&ledger).expect("a cleanup frees space");
    harness_ledger::blobs::reclaim(&ledger, "2026-01-01T00:00:00.000Z")
        .expect("a cleanup frees space");
    assert!(journal::open_rows(&ledger).unwrap().is_empty());
}
