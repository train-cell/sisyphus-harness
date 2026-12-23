//! When a lease ends without a take-over (decision 0002, "A lost worker"): a run that waited and is resumed, and a start that
//! finds an effect that may have happened.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::{RUN, count, key, move_to, setup, submit_goal};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::runs::{self, CancelRun, RunRecord};
use harness_ledger::{Ledger, LedgerError};
use harness_protocol::contracts_generated::run_generated::{EffectState, RunState};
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

/// A worker that waits for a person or for memory still holds its run. Only a run whose worker is gone is given away.
#[test]
fn a_run_that_waits_is_resumed_only_when_its_worker_is_lost() {
    for (index, waits) in [
        RunState::WaitingInput,
        RunState::WaitingApproval,
        RunState::Paused,
    ]
    .into_iter()
    .enumerate()
    {
        let (home, ledger) = setup();
        running(&ledger);
        move_to(&ledger, waits, 0);
        let before = (
            runs::get(&ledger, RUN).unwrap(),
            count(&home, "stream_events"),
        );
        assert_eq!(
            code(runs::resume(&ledger, &key("r"), RUN, ALIVE)),
            "ERR_WORKER_ALIVE",
            "{index}"
        );
        let after = (
            runs::get(&ledger, RUN).unwrap(),
            count(&home, "stream_events"),
        );
        assert_eq!(before, after, "a refusal changes nothing");
        let resumed = runs::resume(&ledger, &key("r"), RUN, LOST).unwrap().value;
        assert_eq!((resumed.state, resumed.lease_epoch), (RunState::Queued, 1));
    }
}

/// An effect can be on its way while the run waits. The next worker did not send it, so it cannot say what came of it.
#[test]
fn what_was_on_its_way_when_a_run_waited_is_unknown_after_its_resume() {
    let (_home, ledger) = setup();
    running(&ledger);
    let sent = effects::prepare(&ledger, RUN, 0, &write_effect("sent.txt")).unwrap();
    effects::dispatch(&ledger, &sent.effect_id, 0).unwrap();
    let ready = effects::prepare(&ledger, RUN, 0, &write_effect("ready.txt")).unwrap();
    move_to(&ledger, RunState::WaitingApproval, 0);
    let resumed = runs::resume(&ledger, &key("r"), RUN, LOST).unwrap().value;
    assert_eq!(
        (resumed.state, resumed.state_reason.as_deref()),
        (RunState::Reconciling, Some("worker_lost"))
    );
    assert_eq!(
        last_payload(&ledger),
        json!({"state": "reconciling", "state_reason": "worker_lost"})
    );
    for effect in [&sent, &ready] {
        assert_eq!(
            effects::get(&ledger, &effect.effect_id).unwrap().state,
            EffectState::Unknown
        );
        assert_eq!(
            code(effects::dispatch(&ledger, &effect.effect_id, 1)),
            "ERR_INVALID_TRANSITION"
        );
        assert_eq!(
            code(effects::confirm(&ledger, &effect.effect_id, 1)),
            "ERR_INVALID_TRANSITION"
        );
    }
}

/// The commands of a worker are kept under its lease, and a repeat gets the first answer. If the lease stayed the same after a
/// start that made an effect unknown, a repeated dispatch would still hear "dispatched" and send it.
#[test]
fn a_start_that_leaves_an_effect_unknown_ends_the_lease_of_its_run() {
    let (home, ledger) = setup();
    let effect_of = |run: &str| {
        let effect = effects::prepare(&ledger, run, 0, &write_effect("a.txt")).unwrap();
        effects::dispatch(&ledger, &effect.effect_id, 0).unwrap();
        effect.effect_id
    };
    let runs = ["run-works", "run-looks", "run-ended", "run-idle"];
    for run in runs {
        let request = runs::SubmitRun {
            key: key(run),
            contract: common::contract(run, common::runs::SESSION, "Fix", &[("tests", true)]),
            parent_run_id: None,
        };
        runs::submit(&ledger, request).unwrap();
    }
    effect_of("run-works");
    let second = effect_of("run-looks");
    effects::mark_unknown(&ledger, &effect_of("run-looks"), 0).unwrap();
    // Its worker may still live, and comes back to its run.
    effects::confirm(&ledger, &effect_of("run-idle"), 0).unwrap();
    effect_of("run-ended");
    runs::cancel(
        &ledger,
        &CancelRun {
            key: key("cancel"),
            run_id: "run-ended".into(),
            reason: "user_cancelled".into(),
            note: None,
        },
    )
    .unwrap();
    drop(ledger);
    let ledger = common::open_at(&home.ledger_path());
    assert_eq!(
        effects::get(&ledger, &second).unwrap().state,
        EffectState::Unknown
    );
    let epochs = runs.map(|run| runs::get(&ledger, run).unwrap().lease_epoch);
    assert_eq!(
        epochs,
        [1, 1, 1, 0],
        "a run with nothing open keeps its lease"
    );
    drop(ledger);
    let ledger = common::open_at(&home.ledger_path());
    let epochs = runs.map(|run| runs::get(&ledger, run).unwrap().lease_epoch);
    assert_eq!(epochs, [1, 1, 1, 0], "once for each effect");
}
