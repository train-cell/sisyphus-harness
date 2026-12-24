//! Appendix A, "Durable rules and how to test them", row by row. Each recovery check closes the ledger and opens
//! the same file again, so that what is checked is what survived, not what was in memory.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Home, contract, fresh_clocked, hash_of, seed_session_on};
use harness_ledger::approvals::{self, ApprovalKind, Decision, NewApproval};
use harness_ledger::budget::{self, Reservation};
use harness_ledger::cron::{self, HistoryQuery, MissedRunPolicy, Moment, NewJob, OriginKind};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::handoffs::{self, NewHandoff};
use harness_ledger::journal::{self, JournalState};
use harness_ledger::runs::{self, CommandKey, EventDraft, RunEventRequest, SubmitRun};
use harness_protocol::contracts_generated::run_generated::{EffectState, RunEventType, RunState};
use serde_json::{Map, json};

const RUN: &str = "run-one";
const SESSION: &str = "session-one";

fn key(command: &str) -> CommandKey {
    CommandKey {
        principal: "owner".into(),
        command_id: command.into(),
    }
}

fn submit(
    ledger: &harness_ledger::Ledger,
    goal: &str,
) -> harness_ledger::Result<runs::Answer<runs::RunRecord>> {
    runs::submit(
        ledger,
        SubmitRun {
            key: key("cmd-1"),
            contract: contract(RUN, SESSION, goal, &[("tests", true)]),
            parent_run_id: None,
        },
    )
}

/// Closes the ledger and opens the file again, as a restarted kernel does. A restarted kernel draws fresh ids,
/// so the reopened ledger uses random ids instead of the counter that restarts at 1 in the tests.
fn restart(home: &Home, ledger: harness_ledger::Ledger) -> harness_ledger::Ledger {
    drop(ledger);
    harness_ledger::Ledger::open(
        &home.ledger_path(),
        std::sync::Arc::new(harness_ledger::FixedClock::new(common::START_MS)),
        std::sync::Arc::new(harness_ledger::RandomIds),
    )
    .unwrap()
}

#[test]
fn run_and_command_a_repeated_command_returns_its_receipt_after_a_restart() {
    let (home, ledger, _clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    let first = submit(&ledger, "Διόρθωσε").unwrap();
    let ledger = restart(&home, ledger);
    let again = submit(&ledger, "Διόρθωσε").unwrap();
    assert!(again.replayed, "the receipt was stored, so it comes back");
    assert_eq!(again.value, first.value);
}

#[test]
fn run_and_command_the_same_key_with_other_content_conflicts_after_a_restart() {
    let (home, ledger, _clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit(&ledger, "Διόρθωσε").unwrap();
    let ledger = restart(&home, ledger);
    assert_eq!(
        submit(&ledger, "Διάγραψε τα πάντα").unwrap_err().code(),
        "ERR_COMMAND_CONFLICT"
    );
}

#[test]
fn run_and_command_a_stale_worker_loses_write_authority_after_a_restart() {
    let (home, ledger, _clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit(&ledger, "Διόρθωσε").unwrap();
    runs::take_lease(&ledger, RUN).unwrap();
    let ledger = restart(&home, ledger);
    let stale = runs::append_event(
        &ledger,
        &RunEventRequest {
            key: None,
            run_id: RUN.into(),
            lease_epoch: 0,
            draft: EventDraft {
                event_type: RunEventType::Status,
                payload: json!({ "note": "παλιός εργάτης" }),
                handle: None,
                correlation_id: None,
            },
            next_state: None,
            state_reason: None,
            effects: vec![],
        },
    )
    .unwrap_err();
    assert_eq!(stale.code(), "ERR_STALE_LEASE");
    assert_eq!(runs::get(&ledger, RUN).unwrap().lease_epoch, 1);
}

#[test]
fn event_and_snapshot_a_reconnecting_client_sees_one_logical_transition_after_a_restart() {
    let (home, ledger, _clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit(&ledger, "Διόρθωσε").unwrap();
    let request = RunEventRequest {
        key: Some(key("ev-1")),
        run_id: RUN.into(),
        lease_epoch: 0,
        draft: EventDraft {
            event_type: RunEventType::Status,
            payload: json!({ "note": "Καλημέρα" }),
            handle: None,
            correlation_id: None,
        },
        next_state: Some(RunState::Queued),
        state_reason: None,
        effects: vec![],
    };
    let written = runs::append_event(&ledger, &request).unwrap();
    let ledger = restart(&home, ledger);
    let replayed = runs::events_after(&ledger, RUN, 0, 10).unwrap();
    assert_eq!(replayed.len(), 1, "one event, not one per connection");
    assert_eq!(replayed[0].run_seq, written.value.run_seq);
    let retried = runs::append_event(&ledger, &request).unwrap();
    assert!(retried.replayed);
    assert_eq!(runs::events_after(&ledger, RUN, 0, 10).unwrap().len(), 1);
}

#[test]
fn approval_and_effect_a_consumed_approval_cannot_be_consumed_again_after_a_restart() {
    let (home, ledger, _clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit(&ledger, "Διόρθωσε").unwrap();
    let payload = json!({ "path": "src/lib.rs" });
    let approval = approvals::request(
        &ledger,
        &NewApproval {
            session_id: SESSION.into(),
            kind: ApprovalKind::ToolExec,
            summary: "Γράψε".into(),
            payload: payload.clone(),
            principal: "owner".into(),
            run_id: Some(RUN.into()),
            effect_kind: Some("file_write".into()),
            target: "src/lib.rs".into(),
            scopes: vec!["write".into()],
            policy_version: "policy-1".into(),
            nonce: "nonce-durable".into(),
            receipt_mac: "mac".into(),
            expires_at_utc: "2026-12-24T18:00:00.000Z".into(),
            base_revision: None,
        },
    )
    .unwrap();
    approvals::decide(
        &ledger,
        &approval.approval_id,
        Decision::Approve,
        "owner",
        "studio",
    )
    .unwrap();
    let digest = harness_protocol::canonical::canonical_sha256(&payload);
    let effect = NewEffect {
        kind: "file_write".into(),
        target: "src/lib.rs".into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    };
    approvals::consume(&ledger, &approval.approval_id, 0, &digest, None, &effect).unwrap();
    let ledger = restart(&home, ledger);
    assert_eq!(
        approvals::consume(&ledger, &approval.approval_id, 0, &digest, None, &effect)
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
    assert_eq!(
        effects::list_for_run(&ledger, RUN).unwrap().len(),
        1,
        "still one effect"
    );
}

#[test]
fn approval_and_effect_an_unknown_outcome_requires_reconciliation_after_a_restart() {
    let (home, ledger, _clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit(&ledger, "Διόρθωσε").unwrap();
    runs::append_event(
        &ledger,
        &RunEventRequest {
            key: None,
            run_id: RUN.into(),
            lease_epoch: 0,
            draft: EventDraft {
                event_type: RunEventType::Status,
                payload: json!({}),
                handle: None,
                correlation_id: None,
            },
            next_state: Some(RunState::Queued),
            state_reason: None,
            effects: vec![NewEffect {
                kind: "remote_merge".into(),
                target: "main".into(),
                before_sha256: None,
                after_sha256: None,
                approval_id: None,
            }],
        },
    )
    .unwrap();
    runs::append_event(
        &ledger,
        &RunEventRequest {
            key: None,
            run_id: RUN.into(),
            lease_epoch: 0,
            draft: EventDraft {
                event_type: RunEventType::Status,
                payload: json!({}),
                handle: None,
                correlation_id: None,
            },
            next_state: Some(RunState::Running),
            state_reason: None,
            effects: vec![],
        },
    )
    .unwrap();
    let effect = effects::list_for_run(&ledger, RUN).unwrap().remove(0);
    effects::dispatch(&ledger, &effect.effect_id, 0).unwrap();
    // The process dies while the remote call is out: no answer is recorded.
    let ledger = restart(&home, ledger);
    let after_restart = effects::get(&ledger, &effect.effect_id).unwrap();
    assert_eq!(
        after_restart.state,
        EffectState::Unknown,
        "a dispatched effect is never assumed to have failed"
    );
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
}

#[test]
fn spend_and_schedule_a_wake_up_twice_for_one_moment_is_one_logical_run_after_a_restart() {
    let (home, ledger, _clock) = fresh_clocked();
    let job = cron::register(
        &ledger,
        &NewJob {
            job_id: None,
            name: "δεκαπενθήμερο".into(),
            trigger: serde_json::json!({"kind": "cron_expression", "expression": "0 3 * * *"}),
            timezone: "Europe/Athens".into(),
            origin_kind: OriginKind::Human,
            blueprint_sha256: hash_of("blueprint"),
            delivery_channel: None,
            quiet_hours: None,
            missed_run_policy: MissedRunPolicy::Skip,
            permissions: serde_json::json!([]),
            next_run_utc: Some("2026-10-25T01:00:00.000Z".into()),
        },
    )
    .unwrap();
    let first = Moment {
        job_id: job.job_id.clone(),
        scheduled_utc: "2026-10-25T01:00:00.000Z".into(),
        at_utc: "2026-10-25T01:00:02.000Z".into(),
        next_run_utc: Some("2026-10-26T01:00:00.000Z".into()),
        answers_utc: None,
        summary: Map::new(),
    };
    let begun = cron::begin(&ledger, &first).unwrap();
    let ledger = restart(&home, ledger);
    let second = Moment {
        at_utc: "2026-10-25T01:00:09.000Z".into(),
        ..first
    };
    let refused = cron::begin(&ledger, &second).unwrap_err();
    assert_eq!(refused.code(), "ERR_COMMAND_CONFLICT");
    let query = HistoryQuery {
        job_id: job.job_id,
        status: None,
        before_utc: None,
        limit: 10,
    };
    assert_eq!(cron::history(&ledger, &query).unwrap(), [begun]);
}

#[test]
fn spend_and_schedule_a_crashed_worker_cannot_release_the_budget_of_another_after_a_restart() {
    let (home, ledger, _clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit(&ledger, "Διόρθωσε").unwrap();
    let entry = budget::reserve(
        &ledger,
        &Reservation {
            run_id: RUN.into(),
            attempt: 1,
            provider_id: "provider-one".into(),
            tokens_high: 400,
            cost_usd_high: None,
            turn: None,
            model_id: None,
        },
    )
    .unwrap();
    runs::take_lease(&ledger, RUN).unwrap();
    let ledger = restart(&home, ledger);
    assert_eq!(
        budget::refund(&ledger, &entry.entry_id, 0)
            .unwrap_err()
            .code(),
        "ERR_STALE_LEASE"
    );
    let totals = budget::totals_for_tree(&ledger, RUN).unwrap();
    assert_eq!(
        (totals.reserved_tokens, totals.uncertain_tokens),
        (0, 400),
        "the charge is still counted, and nobody knows whether the call was made"
    );
}

#[test]
fn promotion_and_evidence_an_interrupted_switch_is_reconciled_by_digest_and_a_hand_edit_is_kept_for_a_person()
 {
    let (home, ledger, _clock) = fresh_clocked();
    let old = hash_of("skill v1");
    let new = hash_of("skill v2");
    let row = journal::prepare(&ledger, "skill-greek-search", None, Some(&old), &new).unwrap();
    let ledger = restart(&home, ledger);
    assert_eq!(
        journal::open_rows(&ledger).unwrap().len(),
        1,
        "the unfinished switch survives the restart"
    );
    let by_hand = hash_of("skill v1 με χειροκίνητη αλλαγή");
    let kept_for_person = journal::reconcile(&ledger, &row.journal_id, &by_hand).unwrap();
    assert_eq!(
        kept_for_person.state,
        JournalState::NeedsReview,
        "a manual edit is not overwritten"
    );
    let other = journal::prepare(&ledger, "skill-other", None, Some(&old), &new).unwrap();
    assert_eq!(
        journal::reconcile(&ledger, &other.journal_id, &new)
            .unwrap()
            .state,
        JournalState::Switched
    );
}

#[test]
fn promotion_and_evidence_a_handoff_is_produced_once_per_session_and_epoch_across_restarts() {
    let (home, ledger, _clock) = fresh_clocked();
    let input = NewHandoff {
        project_id: "project-one".into(),
        repo_root: "/Users/example/project".into(),
        git_branch: None,
        session_id: SESSION.into(),
        compaction_epoch: 3,
        active_contract: None,
        open_acs: None,
        pinned_state: json!({}),
        summary_md: "# Σύνοψη".into(),
    };
    handoffs::write(&ledger, &input).unwrap();
    let ledger = restart(&home, ledger);
    let (_, replayed) = handoffs::write(&ledger, &input).unwrap();
    assert!(replayed, "one handoff for the epoch, even after a restart");
    assert_eq!(
        harness_ledger::handoffs::latest(&ledger, SESSION)
            .unwrap()
            .unwrap()
            .content
            .compaction_epoch,
        3
    );
}
