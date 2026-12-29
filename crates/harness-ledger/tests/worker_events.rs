//! What a worker may say about its own run. A follower believes the state and the end that an event tells, and a person
//! decides from the receipt, so only the ledger writes them (decision 0002, "What a worker writes").
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::receipt;
use common::runs::{
    RUN, count, event, finish_with, key, move_to, setup, submit_goal, to_verifying,
};
use harness_ledger::effects::{self, MAX_OPEN_EFFECTS, NewEffect, Outcome};
use harness_ledger::runs::{self, SubmitRun};
use harness_ledger::{Ledger, LedgerError};
use harness_protocol::contracts_generated::run_generated::{EffectState, RunEventType, RunState};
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

fn running(ledger: &Ledger) {
    submit_goal(ledger, "cmd-1", "Fix").unwrap();
    move_to(ledger, RunState::Running, 0);
}

fn code<T: std::fmt::Debug>(result: Result<T, LedgerError>) -> &'static str {
    result.unwrap_err().code()
}

fn path_of<T: std::fmt::Debug>(result: Result<T, LedgerError>) -> String {
    match result.unwrap_err() {
        LedgerError::ContractRule { path, .. } => path,
        other => panic!("{other}"),
    }
}

#[test]
fn an_event_cannot_say_how_the_run_stands_or_that_it_has_ended() {
    let (home, ledger) = setup();
    running(&ledger);
    let before = count(&home, "stream_events");
    for member in [
        "state",
        "state_reason",
        "terminal_state",
        "cancel_note",
        "pruned",
        "used",
    ] {
        let mut forged = event(0, Some("forged"), None, vec![]);
        forged.draft.event_type = RunEventType::Error;
        forged.draft.payload = json!({ member: "succeeded" });
        assert_eq!(
            path_of(runs::append_event(&ledger, &forged)),
            format!("/payload/{member}")
        );
    }
    let mut done = event(0, Some("done"), None, vec![]);
    done.draft.event_type = RunEventType::Done;
    assert_eq!(path_of(runs::append_event(&ledger, &done)), "/event_type");
    assert_eq!(count(&home, "stream_events"), before);
}

#[test]
fn an_event_with_a_new_state_tells_it_and_needs_a_typed_reason() {
    let (_home, ledger) = setup();
    running(&ledger);
    let mut wait = event(0, Some("wait"), None, vec![]);
    wait.next_state = Some(RunState::WaitingApproval);
    wait.state_reason = Some("Please look at this!".into());
    assert_eq!(
        code(runs::append_event(&ledger, &wait)),
        "ERR_SCHEMA_PATTERN"
    );
    wait.state_reason = Some("approval_required".into());
    runs::append_event(&ledger, &wait).unwrap();
    let told = runs::events_after(&ledger, RUN, 0, 100)
        .unwrap()
        .pop()
        .unwrap();
    let payload = serde_json::to_value(&told.payload).unwrap();
    assert_eq!(payload["state"], json!("waiting_approval"));
    assert_eq!(payload["state_reason"], json!("approval_required"));
    let mut alone = event(0, Some("alone"), None, vec![]);
    alone.state_reason = Some("no_state".into());
    assert_eq!(
        path_of(runs::append_event(&ledger, &alone)),
        "/state_reason"
    );
}

#[test]
fn an_event_names_the_effects_that_it_prepared_and_never_uses_an_approval() {
    let (home, ledger) = setup();
    running(&ledger);
    let mut start = event(0, Some("start"), None, vec![]);
    start.effects = vec![write_effect(), write_effect()];
    let answer = runs::append_event(&ledger, &start).unwrap().value;
    let stored = effects::list_for_run(&ledger, RUN).unwrap();
    assert_eq!(answer.effect_ids.len(), 2);
    assert!(
        stored
            .iter()
            .all(|effect| answer.effect_ids.contains(&effect.effect_id))
    );
    assert_eq!(
        runs::append_event(&ledger, &start).unwrap().value,
        answer,
        "a repeat names the same effects"
    );
    assert_eq!(count(&home, "effects"), 2);
    let mut forged = event(0, Some("forged"), None, vec![]);
    forged.effects = vec![NewEffect {
        approval_id: Some("approval-that-nobody-gave".into()),
        ..write_effect()
    }];
    assert_eq!(path_of(runs::append_event(&ledger, &forged)), "/effects");
    assert_eq!(count(&home, "effects"), 2);
}

/// The receipt of a run lists its open effects in the form of the protocol. One that does not fit would stand in the way of every
/// end of the run, so it is refused before it begins.
#[test]
fn an_effect_that_no_receipt_could_name_is_refused() {
    let (home, ledger) = setup();
    running(&ledger);
    for (kind, target) in [
        ("File Write", "src/lib.rs".to_owned()),
        ("", "src/lib.rs".to_owned()),
        ("file_write", String::new()),
        ("file_write", "x".repeat(4097)),
    ] {
        let effect = NewEffect {
            kind: kind.into(),
            target,
            ..write_effect()
        };
        assert!(effects::prepare(&ledger, RUN, 0, &effect).is_err());
        let mut told = event(0, None, None, vec![]);
        told.effects = vec![write_effect(), effect];
        assert!(runs::append_event(&ledger, &told).is_err());
    }
    assert_eq!(count(&home, "effects"), 0, "the whole event is refused");
    runs::close(&ledger, &key("c"), RUN, |_| true).unwrap();
}

#[test]
fn a_run_that_waits_prepares_and_dispatches_nothing() {
    let (home, ledger) = setup();
    running(&ledger);
    let ready = effects::prepare(&ledger, RUN, 0, &write_effect()).unwrap();
    let mut wait = event(0, Some("wait"), None, vec![]);
    wait.next_state = Some(RunState::WaitingApproval);
    // Not in the same step either: the state after the event counts.
    let mut both = wait.clone();
    both.key = Some(key("both"));
    both.effects = vec![write_effect()];
    assert_eq!(
        code(runs::append_event(&ledger, &both)),
        "ERR_INVALID_TRANSITION"
    );
    runs::append_event(&ledger, &wait).unwrap();
    assert_eq!(
        code(effects::dispatch(&ledger, &ready.effect_id, 0)),
        "ERR_INVALID_TRANSITION"
    );
    assert_eq!(
        code(effects::prepare(&ledger, RUN, 0, &write_effect())),
        "ERR_INVALID_TRANSITION"
    );
    assert_eq!(count(&home, "effects"), 1);
}

/// Both runs have lease epoch 0, so the epoch alone does not tell them apart.
#[test]
fn the_effect_of_another_run_is_not_found() {
    let (_home, ledger) = setup();
    running(&ledger);
    let other = common::contract(
        "run-other",
        common::runs::SESSION,
        "Other",
        &[("tests", true)],
    );
    runs::submit(
        &ledger,
        SubmitRun {
            key: key("cmd-other"),
            contract: other,
            parent_run_id: None,
        },
    )
    .unwrap();
    let effect = effects::prepare(&ledger, RUN, 0, &write_effect()).unwrap();
    let id = effect.effect_id.as_str();
    let foreign = ledger.write(|tx| effects::dispatch_in(&ledger, tx, Some("run-other"), id, 0));
    assert_eq!(code(foreign), "ERR_NOT_FOUND");
    ledger
        .write(|tx| effects::dispatch_in(&ledger, tx, Some(RUN), id, 0))
        .unwrap();
    let foreign = ledger
        .write(|tx| effects::settle_in(&ledger, tx, Some("run-other"), id, 0, Outcome::Confirmed));
    assert_eq!(code(foreign), "ERR_NOT_FOUND");
}

/// Only what stands open can be closed as never begun, and it is closed in one step: no moment in which the run would wait for a look.
#[test]
fn an_effect_that_was_never_begun_is_closed_from_open_states_only() {
    let (home, ledger) = setup();
    running(&ledger);
    let settle = |id: &str, outcome| {
        ledger.write(|tx| effects::settle_in(&ledger, tx, Some(RUN), id, 0, outcome))
    };
    let made = |is_sent: bool| {
        let effect = effects::prepare(&ledger, RUN, 0, &write_effect()).unwrap();
        if is_sent {
            effects::dispatch(&ledger, &effect.effect_id, 0).unwrap();
        }
        effect.effect_id
    };
    let events = count(&home, "stream_events");
    for is_sent in [false, true] {
        let id = made(is_sent);
        let closed = settle(&id, Outcome::NotApplied).unwrap();
        assert_eq!(closed.state, EffectState::Reconciled, "sent: {is_sent}");
        // It is over, so it is no open effect of the run and nothing more is said about it.
        for more in [Outcome::NotApplied, Outcome::Confirmed, Outcome::Unknown] {
            assert_eq!(code(settle(&id, more)), "ERR_INVALID_TRANSITION");
        }
    }
    assert_eq!(runs::get(&ledger, RUN).unwrap().state, RunState::Running);
    assert_eq!(count(&home, "stream_events"), events);
    for known in [Outcome::Confirmed, Outcome::Unknown] {
        let id = made(true);
        settle(&id, known).unwrap();
        assert_eq!(
            code(settle(&id, Outcome::NotApplied)),
            "ERR_INVALID_TRANSITION",
            "{known:?}"
        );
    }
}

#[test]
fn a_receipt_that_hides_an_open_effect_or_changes_the_base_is_refused() {
    let (_home, ledger) = setup();
    running(&ledger);
    let sent = effects::prepare(&ledger, RUN, 0, &write_effect()).unwrap();
    effects::dispatch(&ledger, &sent.effect_id, 0).unwrap();
    let failed = |change: &dyn Fn(&mut Value)| {
        let mut value = receipt(RUN, "failed", Some("tests_failed"), &[]);
        change(&mut value);
        value
    };
    let open = json!([{
        "effect_id": sent.effect_id, "run_id": RUN, "kind": "file_write",
        "target": "src/κώδικας.rs", "state": "dispatched"
    }]);
    assert_eq!(
        path_of(finish_with(&ledger, "f-1", failed(&|_| {}))),
        "/outstanding_effects"
    );
    let told_wrong = failed(&|value| {
        value["outstanding_effects"] = open.clone();
        value["outstanding_effects"][0]["state"] = json!("prepared");
    });
    assert_eq!(
        path_of(finish_with(&ledger, "f-2", told_wrong)),
        "/outstanding_effects"
    );
    let approved = failed(&|value| {
        value["outstanding_effects"] = open.clone();
        value["approvals"] = json!(["approval-that-nobody-gave"]);
    });
    assert_eq!(path_of(finish_with(&ledger, "f-3", approved)), "/approvals");
    let based = failed(&|value| {
        value["outstanding_effects"] = open.clone();
        value["base_revision"] = json!("a".repeat(40));
    });
    assert_eq!(
        path_of(finish_with(&ledger, "f-4", based)),
        "/base_revision"
    );
    assert_eq!(
        runs::get(&ledger, RUN).unwrap().state,
        RunState::Running,
        "no refusal ended the run"
    );
    let true_one = failed(&|value| value["outstanding_effects"] = open.clone());
    finish_with(&ledger, "f-5", true_one).unwrap();
}

/// The receipt holds 10,000 open effects. A run with more could never end, so far fewer may be open.
#[test]
fn a_run_with_as_many_open_effects_as_allowed_gets_no_more_and_can_end() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    to_verifying(&ledger);
    let mut many = event(0, Some("many"), None, vec![]);
    many.effects = vec![write_effect(); usize::try_from(MAX_OPEN_EFFECTS).unwrap()];
    runs::append_event(&ledger, &many).unwrap();
    assert_eq!(
        path_of(effects::prepare(&ledger, RUN, 0, &write_effect())),
        "/effects"
    );
    runs::close(&ledger, &key("c"), RUN, |_| true).unwrap();
}

/// A cancel lets nothing more go out, and does not undo what was sent. Its worker still says what it knows, and the run stays as it ended.
#[test]
fn a_run_that_ended_sends_nothing_more_and_the_outcome_of_what_it_sent_is_kept() {
    let (home, ledger) = setup();
    running(&ledger);
    let sent = ["unknown", "confirmed"].map(|_| {
        let effect = effects::prepare(&ledger, RUN, 0, &write_effect()).unwrap();
        effects::dispatch(&ledger, &effect.effect_id, 0).unwrap();
        effect.effect_id
    });
    let not_sent = effects::prepare(&ledger, RUN, 0, &write_effect()).unwrap();
    let cancel = runs::CancelRun {
        key: key("cancel"),
        run_id: RUN.into(),
        reason: "user_cancelled".into(),
        note: None,
    };
    let ended = runs::cancel(&ledger, &cancel).unwrap().value;
    let events = count(&home, "stream_events");
    // The worker may not have heard of the end yet: nothing goes out any more.
    let sends = effects::dispatch(&ledger, &not_sent.effect_id, 0);
    assert_eq!(code(sends), "ERR_INVALID_TRANSITION");
    let prepares = effects::prepare(&ledger, RUN, 0, &write_effect());
    assert_eq!(code(prepares), "ERR_INVALID_TRANSITION");
    let nobody_knows = effects::mark_unknown(&ledger, &sent[0], 0).unwrap();
    let it_happened = effects::confirm(&ledger, &sent[1], 0).unwrap();
    assert_eq!(
        (nobody_knows.state, it_happened.state),
        (EffectState::Unknown, EffectState::Confirmed)
    );
    assert_eq!(runs::get(&ledger, RUN).unwrap(), ended);
    assert_eq!(count(&home, "stream_events"), events);
}
