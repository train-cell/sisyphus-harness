//! The durable outbox, compaction handoffs, feature flags, model profiles and route decisions.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{contract, fresh_clocked, seed_session_on};
use harness_ledger::flags::{self, FlagSetting};
use harness_ledger::handoffs::{self, NewHandoff};
use harness_ledger::outbox::{self, OutboxState};
use harness_ledger::profiles;
use harness_ledger::routes::{self, NewDecision};
use harness_ledger::runs::{self, CommandKey, SubmitRun};
use serde_json::json;

const NOW: &str = "2026-12-23T18:00:00.000Z";
const LATER: &str = "2026-12-23T18:10:00.000Z";

#[test]
fn an_outbox_message_with_the_same_key_and_payload_is_one_message() {
    let (_home, ledger, _clock) = fresh_clocked();
    let payload = json!({ "text": "Καλημέρα", "to": "chat-1" });
    let (first, replayed) = outbox::enqueue(&ledger, "whatsapp", "key-1", &payload, NOW).unwrap();
    assert!(!replayed);
    let (again, replayed) = outbox::enqueue(&ledger, "whatsapp", "key-1", &payload, NOW).unwrap();
    assert!(replayed);
    assert_eq!(again.outbox_id, first.outbox_id);
    assert_eq!(
        outbox::enqueue(
            &ledger,
            "whatsapp",
            "key-1",
            &json!({ "text": "other" }),
            NOW
        )
        .unwrap_err()
        .code(),
        "ERR_COMMAND_CONFLICT"
    );
    assert_eq!(
        outbox::enqueue(&ledger, "email", "key-1", &payload, NOW)
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT",
        "another target under the same key is a conflict too"
    );
}

#[test]
fn a_due_message_is_acked_once_and_an_acked_one_does_not_move_again() {
    let (_home, ledger, _clock) = fresh_clocked();
    let (message, _) = outbox::enqueue(&ledger, "webhook", "key-1", &json!({}), NOW).unwrap();
    assert_eq!(outbox::due(&ledger, NOW, 10).unwrap().len(), 1);
    assert!(
        outbox::due(&ledger, "2026-12-23T17:59:00.000Z", 10)
            .unwrap()
            .is_empty(),
        "not due before its time"
    );
    let acked = outbox::ack(&ledger, &message.outbox_id).unwrap();
    assert_eq!(acked.state, OutboxState::Acked);
    assert_eq!(
        outbox::ack(&ledger, &message.outbox_id).unwrap_err().code(),
        "ERR_INVALID_TRANSITION"
    );
    assert!(outbox::due(&ledger, LATER, 10).unwrap().is_empty());
}

#[test]
fn failures_retry_later_and_the_last_attempt_is_a_dead_letter() {
    let (_home, ledger, _clock) = fresh_clocked();
    let (message, _) = outbox::enqueue(&ledger, "webhook", "key-1", &json!({}), NOW).unwrap();
    let once = outbox::fail(&ledger, &message.outbox_id, "503 Ο διακομιστής", LATER, 2).unwrap();
    assert_eq!((once.state, once.attempts), (OutboxState::Pending, 1));
    assert_eq!(once.last_error.as_deref(), Some("503 Ο διακομιστής"));
    let twice = outbox::fail(&ledger, &message.outbox_id, "503", LATER, 2).unwrap();
    assert_eq!(twice.state, OutboxState::DeadLetter);
    assert_eq!(
        outbox::ack(&ledger, &message.outbox_id).unwrap_err().code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn an_unknown_delivery_is_held_until_it_is_reconciled() {
    let (_home, ledger, _clock) = fresh_clocked();
    let (message, _) = outbox::enqueue(&ledger, "webhook", "key-1", &json!({}), NOW).unwrap();
    let held = outbox::mark_unknown(&ledger, &message.outbox_id, "timeout").unwrap();
    assert_eq!(held.state, OutboxState::Unknown);
    assert!(
        outbox::due(&ledger, LATER, 10).unwrap().is_empty(),
        "an unknown message is not sent again by itself"
    );
    let back = outbox::resolve_unknown(&ledger, &message.outbox_id, false, LATER).unwrap();
    assert_eq!(
        back.state,
        OutboxState::Pending,
        "not delivered: it may be retried"
    );
    outbox::mark_unknown(&ledger, &message.outbox_id, "timeout").unwrap();
    assert_eq!(
        outbox::resolve_unknown(&ledger, &message.outbox_id, true, LATER)
            .unwrap()
            .state,
        OutboxState::Acked
    );
}

fn handoff(epoch: i64, summary: &str) -> NewHandoff {
    NewHandoff {
        project_id: "project-one".into(),
        repo_root: "/Users/example/project".into(),
        git_branch: Some("main".into()),
        session_id: "session-one".into(),
        compaction_epoch: epoch,
        active_contract: Some(json!({ "run_id": "run-one" })),
        open_acs: None,
        pinned_state: json!({ "goal": "Διόρθωσε" }),
        summary_md: summary.into(),
    }
}

#[test]
fn one_handoff_per_session_and_epoch_and_a_repeat_returns_it() {
    let (_home, ledger, _clock) = fresh_clocked();
    let (first, replayed) = handoffs::write(&ledger, &handoff(1, "# Σύνοψη")).unwrap();
    assert!(!replayed);
    let (again, replayed) = handoffs::write(&ledger, &handoff(1, "# Σύνοψη")).unwrap();
    assert!(replayed);
    assert_eq!(again.handoff_id, first.handoff_id);
    assert_eq!(
        handoffs::write(&ledger, &handoff(1, "άλλη"))
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
    handoffs::write(&ledger, &handoff(2, "επόμενη")).unwrap();
    assert_eq!(
        handoffs::latest(&ledger, "session-one")
            .unwrap()
            .unwrap()
            .content
            .compaction_epoch,
        2
    );
    assert_eq!(
        handoffs::get(&ledger, "session-one", 1)
            .unwrap()
            .unwrap()
            .content
            .summary_md,
        "# Σύνοψη"
    );
    assert!(handoffs::get(&ledger, "session-one", 9).unwrap().is_none());
}

#[test]
fn a_flag_is_off_until_a_row_turns_it_on_and_a_model_row_beats_the_wildcard() {
    let (_home, ledger, _clock) = fresh_clocked();
    assert!(
        !flags::enabled(&ledger, "stream-tokens", "model-one").unwrap(),
        "default off"
    );
    flags::set(
        &ledger,
        &FlagSetting {
            flag_id: "stream-tokens".into(),
            model_id: "*".into(),
            value: switch(true),
            default_value: switch(false),
            expected: None,
            proven_benefit: false,
            evidence_run_id: None,
        },
    )
    .unwrap();
    assert!(flags::enabled(&ledger, "stream-tokens", "model-one").unwrap());
    flags::set(
        &ledger,
        &FlagSetting {
            flag_id: "stream-tokens".into(),
            model_id: "model-one".into(),
            value: switch(false),
            default_value: switch(false),
            expected: None,
            proven_benefit: false,
            evidence_run_id: None,
        },
    )
    .unwrap();
    assert!(!flags::enabled(&ledger, "stream-tokens", "model-one").unwrap());
    assert!(flags::enabled(&ledger, "stream-tokens", "model-two").unwrap());
}

#[test]
fn a_proven_benefit_needs_the_run_that_proved_it_and_firing_is_counted() {
    let (_home, ledger, _clock) = fresh_clocked();
    let unproven = FlagSetting {
        flag_id: "cache-first".into(),
        model_id: "*".into(),
        value: switch(true),
        default_value: switch(false),
        expected: None,
        proven_benefit: true,
        evidence_run_id: None,
    };
    assert_eq!(
        flags::set(&ledger, &unproven).unwrap_err().code(),
        "ERR_CONTRACT_RULE"
    );
    let proven = FlagSetting {
        evidence_run_id: Some("run-one".into()),
        ..unproven
    };
    flags::set(&ledger, &proven).unwrap();
    flags::record_fire(&ledger, "cache-first", "*").unwrap();
    flags::record_fire(&ledger, "cache-first", "*").unwrap();
    assert_eq!(flags::times_fired(&ledger, "cache-first", "*").unwrap(), 2);
}

#[test]
fn a_profile_starts_unverified_and_only_a_run_verifies_it() {
    let (_home, ledger, _clock) = fresh_clocked();
    let profile = profiles::stage(
        &ledger,
        &staging("profile-one", &json!({ "ctx": 8192 }), None),
    )
    .unwrap();
    assert_eq!(profile.status, profiles::ProfileStatus::Unverified);
    assert_eq!(
        profiles::verify(&ledger, "profile-one", "")
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
    let verified = profiles::verify(&ledger, "profile-one", "run-one").unwrap();
    assert_eq!(verified.status, profiles::ProfileStatus::Verified);
    assert_eq!(verified.evidence_run_id.as_deref(), Some("run-one"));
    profiles::retire(&ledger, "profile-one").unwrap();
    assert_eq!(
        profiles::verify(&ledger, "profile-one", "run-two")
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
    assert_eq!(
        profiles::retire(&ledger, "profile-one").unwrap_err().code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn a_restage_needs_the_revision_that_was_read_and_a_stale_one_is_refused() {
    let (_home, ledger, clock) = fresh_clocked();
    let first = profiles::stage(
        &ledger,
        &staging("profile-two", &json!({ "ctx": 8192 }), None),
    )
    .unwrap();
    profiles::verify(&ledger, "profile-two", "run-one").unwrap();
    clock.advance(1);
    assert_eq!(
        profiles::stage(
            &ledger,
            &staging(
                "profile-two",
                &json!({ "ctx": 4096 }),
                Some(&first.updated_at)
            )
        )
        .unwrap_err()
        .code(),
        "ERR_STALE_BASE"
    );
    let current = profiles::get(&ledger, "profile-two").unwrap();
    let restaged = profiles::stage(
        &ledger,
        &staging(
            "profile-two",
            &json!({ "ctx": 4096 }),
            Some(&current.updated_at),
        ),
    )
    .unwrap();
    assert_eq!(restaged.status, profiles::ProfileStatus::Unverified);
    assert_eq!(restaged.settings, json!({ "ctx": 4096 }));
    assert_ne!(
        restaged.updated_at, current.updated_at,
        "a change gives a new revision"
    );
}

fn staging(id: &str, settings: &serde_json::Value, expected: Option<&str>) -> profiles::Staging {
    profiles::Staging {
        profile_id: id.into(),
        model_id: "model-one".into(),
        model_version: "2026-12".into(),
        settings: settings.clone(),
        expected: expected.map(str::to_owned),
    }
}

fn decision(run: &str, step: i64, selected: &str) -> NewDecision {
    NewDecision {
        run_id: run.into(),
        step,
        task_class: "δοκιμή".into(),
        eligible: vec!["local-qwen".into(), "cloud-large".into()],
        selected: selected.into(),
        reason: "το φθηνότερο με επιτυχία".into(),
        shadow_choice: Some("cloud-large".into()),
        estimate: Some(json!({ "tokens": 900 })),
        actual: None,
    }
}

#[test]
fn a_route_decision_is_written_once_and_its_actual_figures_once() {
    let (_home, ledger, _clock) = fresh_clocked();
    seed_session_on(&ledger, "session-one");
    runs::submit(
        &ledger,
        SubmitRun {
            key: CommandKey {
                principal: "owner".into(),
                command_id: "cmd-1".into(),
            },
            contract: contract("run-one", "session-one", "Διόρθωσε", &[("tests", true)]),
            parent_run_id: None,
        },
    )
    .unwrap();
    let (first, replayed) = routes::record(&ledger, &decision("run-one", 1, "local-qwen")).unwrap();
    assert!(!replayed);
    assert_eq!(first.selected, "local-qwen");
    let (_, replayed) = routes::record(&ledger, &decision("run-one", 1, "local-qwen")).unwrap();
    assert!(replayed);
    assert_eq!(
        routes::record(&ledger, &decision("run-one", 1, "cloud-large"))
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
    let actual = routes::set_actual(&ledger, "run-one", 1, &json!({ "tokens": 870 })).unwrap();
    assert_eq!(actual.actual, Some(json!({ "tokens": 870 })));
    assert_eq!(
        routes::set_actual(&ledger, "run-one", 1, &json!({}))
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
    assert_eq!(routes::list(&ledger, "run-one").unwrap().len(), 1);
}

#[test]
fn a_route_outside_the_eligible_set_is_refused_so_a_choice_cannot_be_widened() {
    let (_home, ledger, _clock) = fresh_clocked();
    let widened = decision("run-one", 1, "external-unlisted");
    assert_eq!(
        routes::record(&ledger, &widened).unwrap_err().code(),
        "ERR_CONTRACT_RULE"
    );
}

fn switch(on: bool) -> serde_json::Value {
    serde_json::json!({"kind": "switch", "value": on})
}
