//! Approvals: a decision works once, for the exact content, before it expires; two clients cannot both win.
//! Effects: prepared, dispatched, confirmed; an unknown outcome waits for reconciliation.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{contract, fresh_clocked, seed_session_on};
use harness_ledger::approvals::{self, ApprovalKind, ApprovalStatus, Decision, NewApproval};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::runs::{self, CommandKey, SubmitRun};
use harness_protocol::contracts_generated::run_generated::EffectState;
use serde_json::json;
use std::sync::Arc;

const RUN: &str = "run-one";
const EXPIRY: &str = "2026-12-23T18:05:00.000Z";

fn setup() -> (
    common::Home,
    harness_ledger::Ledger,
    Arc<harness_ledger::FixedClock>,
) {
    let (home, ledger, clock) = fresh_clocked();
    seed_session_on(&ledger, "session-one");
    runs::submit(
        &ledger,
        SubmitRun {
            key: CommandKey {
                principal: "owner".into(),
                command_id: "cmd-1".into(),
            },
            contract: contract(RUN, "session-one", "Γράψε το αρχείο", &[("tests", true)]),
            parent_run_id: None,
        },
    )
    .unwrap();
    (home, ledger, clock)
}

fn approval(nonce: &str, payload: &serde_json::Value, target: &str, expires: &str) -> NewApproval {
    NewApproval {
        session_id: "session-one".into(),
        kind: ApprovalKind::ToolExec,
        summary: "Γράψε το src/lib.rs".into(),
        payload: payload.clone(),
        principal: "owner".into(),
        run_id: Some(RUN.into()),
        effect_kind: Some("file_write".into()),
        target: target.into(),
        scopes: vec!["write".into()],
        policy_version: "policy-1".into(),
        nonce: nonce.into(),
        receipt_mac: "mac-placeholder".into(),
        expires_at_utc: expires.into(),
        base_revision: Some("rev-1".into()),
    }
}

fn effect(target: &str) -> NewEffect {
    NewEffect {
        kind: "file_write".into(),
        target: target.into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    }
}

fn digest_of(payload: &serde_json::Value) -> String {
    harness_protocol::canonical::canonical_sha256(payload)
}

#[test]
fn a_request_is_pending_and_listed_for_its_run() {
    let (_home, ledger, _clock) = setup();
    let payload = json!({ "path": "src/lib.rs", "text": "Καλημέρα" });
    let record = approvals::request(
        &ledger,
        &approval("nonce-1", &payload, "src/lib.rs", EXPIRY),
    )
    .unwrap();
    assert_eq!(record.status, ApprovalStatus::Pending);
    assert_eq!(record.payload_sha256, digest_of(&payload));
    assert_eq!(
        approvals::list_pending(&ledger, Some(RUN)).unwrap().len(),
        1
    );
    assert!(
        approvals::list_pending(&ledger, Some("other"))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn a_nonce_is_used_once() {
    let (_home, ledger, _clock) = setup();
    let payload = json!({ "path": "a" });
    approvals::request(&ledger, &approval("nonce-1", &payload, "a", EXPIRY)).unwrap();
    let again =
        approvals::request(&ledger, &approval("nonce-1", &payload, "a", EXPIRY)).unwrap_err();
    assert_eq!(again.code(), "ERR_COMMAND_CONFLICT");
}

#[test]
fn a_bad_expiry_is_refused() {
    let (_home, ledger, _clock) = setup();
    let error =
        approvals::request(&ledger, &approval("nonce-1", &json!({}), "a", "tomorrow")).unwrap_err();
    assert_eq!(error.code(), "ERR_CONTRACT_RULE");
}

#[test]
fn only_the_named_principal_can_decide() {
    let (_home, ledger, _clock) = setup();
    let record =
        approvals::request(&ledger, &approval("nonce-1", &json!({}), "a", EXPIRY)).unwrap();
    let error = approvals::decide(
        &ledger,
        &record.approval_id,
        Decision::Approve,
        "someone-else",
        "studio",
    )
    .unwrap_err();
    assert_eq!(error.code(), "ERR_APPROVAL_REQUIRED");
    assert_eq!(
        approvals::get(&ledger, &record.approval_id).unwrap().status,
        ApprovalStatus::Pending
    );
}

#[test]
fn two_clients_deciding_at_once_leave_exactly_one_decision() {
    let (_home, ledger, _clock) = setup();
    let record =
        approvals::request(&ledger, &approval("nonce-1", &json!({}), "a", EXPIRY)).unwrap();
    let ledger = Arc::new(ledger);
    let handles: Vec<_> = [("studio", Decision::Approve), ("mobile", Decision::Deny)]
        .into_iter()
        .map(|(surface, decision)| {
            let ledger = Arc::clone(&ledger);
            let id = record.approval_id.clone();
            std::thread::spawn(move || approvals::decide(&ledger, &id, decision, "owner", surface))
        })
        .collect();
    let results: Vec<_> = handles
        .into_iter()
        .map(|handle| handle.join().unwrap())
        .collect();
    assert_eq!(
        results.iter().filter(|result| result.is_ok()).count(),
        1,
        "one decision wins"
    );
    let loser = results
        .iter()
        .find_map(|result| result.as_ref().err())
        .unwrap();
    assert_eq!(loser.code(), "ERR_COMMAND_CONFLICT");
    let stored = approvals::get(&ledger, &record.approval_id).unwrap();
    assert!(matches!(
        stored.status,
        ApprovalStatus::Approved | ApprovalStatus::Denied
    ));
    assert!(stored.resolved_by_surface.is_some());
}

#[test]
fn a_decision_after_the_expiry_is_refused_and_the_record_becomes_expired() {
    let (_home, ledger, clock) = setup();
    let record =
        approvals::request(&ledger, &approval("nonce-1", &json!({}), "a", EXPIRY)).unwrap();
    clock.advance(10 * 60 * 1000);
    let error = approvals::decide(
        &ledger,
        &record.approval_id,
        Decision::Approve,
        "owner",
        "studio",
    )
    .unwrap_err();
    assert_eq!(error.code(), "ERR_APPROVAL_EXPIRED");
    assert_eq!(
        approvals::get(&ledger, &record.approval_id).unwrap().status,
        ApprovalStatus::Expired
    );
}

#[test]
fn expire_due_marks_only_the_approvals_whose_time_has_passed() {
    let (_home, ledger, clock) = setup();
    approvals::request(&ledger, &approval("nonce-1", &json!({}), "a", EXPIRY)).unwrap();
    approvals::request(
        &ledger,
        &approval("nonce-2", &json!({}), "b", "2026-12-23T19:00:00.000Z"),
    )
    .unwrap();
    clock.advance(10 * 60 * 1000);
    assert_eq!(approvals::expire_due(&ledger).unwrap(), 1);
    assert_eq!(
        approvals::list_pending(&ledger, Some(RUN)).unwrap().len(),
        1
    );
}

#[test]
fn an_approved_decision_prepares_one_effect_and_cannot_be_used_twice() {
    let (_home, ledger, _clock) = setup();
    let payload = json!({ "path": "src/lib.rs", "text": "Καλημέρα" });
    let record = approvals::request(
        &ledger,
        &approval("nonce-1", &payload, "src/lib.rs", EXPIRY),
    )
    .unwrap();
    approvals::decide(
        &ledger,
        &record.approval_id,
        Decision::Approve,
        "owner",
        "studio",
    )
    .unwrap();
    let digest = digest_of(&payload);
    let prepared = approvals::consume(
        &ledger,
        &record.approval_id,
        0,
        &digest,
        Some("rev-1"),
        &effect("src/lib.rs"),
    )
    .unwrap();
    assert_eq!(prepared.state, EffectState::Prepared);
    assert_eq!(
        prepared.approval_id.as_deref(),
        Some(record.approval_id.as_str())
    );
    assert!(
        approvals::get(&ledger, &record.approval_id)
            .unwrap()
            .consumed_at_utc
            .is_some()
    );
    let again = approvals::consume(
        &ledger,
        &record.approval_id,
        0,
        &digest,
        Some("rev-1"),
        &effect("src/lib.rs"),
    )
    .unwrap_err();
    assert_eq!(again.code(), "ERR_COMMAND_CONFLICT");
    assert_eq!(
        effects::list_for_run(&ledger, RUN).unwrap().len(),
        1,
        "one approval, one effect"
    );
}

#[test]
fn changed_content_or_target_or_base_is_refused_at_consume() {
    let (_home, ledger, _clock) = setup();
    let payload = json!({ "text": "αρχικό" });
    let record = approvals::request(
        &ledger,
        &approval("nonce-1", &payload, "src/lib.rs", EXPIRY),
    )
    .unwrap();
    approvals::decide(
        &ledger,
        &record.approval_id,
        Decision::Approve,
        "owner",
        "studio",
    )
    .unwrap();
    let digest = digest_of(&payload);
    let other_digest = digest_of(&json!({ "text": "άλλο" }));
    assert_eq!(
        approvals::consume(
            &ledger,
            &record.approval_id,
            0,
            &other_digest,
            Some("rev-1"),
            &effect("src/lib.rs")
        )
        .unwrap_err()
        .code(),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(
        approvals::consume(
            &ledger,
            &record.approval_id,
            0,
            &digest,
            Some("rev-1"),
            &effect("src/other.rs")
        )
        .unwrap_err()
        .code(),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(
        approvals::consume(
            &ledger,
            &record.approval_id,
            0,
            &digest,
            Some("rev-2"),
            &effect("src/lib.rs")
        )
        .unwrap_err()
        .code(),
        "ERR_STALE_BASE"
    );
    assert!(
        effects::list_for_run(&ledger, RUN).unwrap().is_empty(),
        "nothing was prepared by the refusals"
    );
    approvals::consume(
        &ledger,
        &record.approval_id,
        0,
        &digest,
        Some("rev-1"),
        &effect("src/lib.rs"),
    )
    .expect("the exact match still works afterwards");
}

#[test]
fn a_pending_denied_or_expired_approval_cannot_be_consumed() {
    let (_home, ledger, clock) = setup();
    let payload = json!({});
    let digest = digest_of(&payload);
    let pending = approvals::request(&ledger, &approval("nonce-1", &payload, "a", EXPIRY)).unwrap();
    assert_eq!(
        approvals::consume(
            &ledger,
            &pending.approval_id,
            0,
            &digest,
            Some("rev-1"),
            &effect("a")
        )
        .unwrap_err()
        .code(),
        "ERR_APPROVAL_REQUIRED"
    );
    let denied = approvals::request(&ledger, &approval("nonce-2", &payload, "a", EXPIRY)).unwrap();
    approvals::decide(
        &ledger,
        &denied.approval_id,
        Decision::Deny,
        "owner",
        "studio",
    )
    .unwrap();
    assert_eq!(
        approvals::consume(
            &ledger,
            &denied.approval_id,
            0,
            &digest,
            Some("rev-1"),
            &effect("a")
        )
        .unwrap_err()
        .code(),
        "ERR_INVALID_TRANSITION"
    );
    let approved =
        approvals::request(&ledger, &approval("nonce-3", &payload, "a", EXPIRY)).unwrap();
    approvals::decide(
        &ledger,
        &approved.approval_id,
        Decision::Approve,
        "owner",
        "studio",
    )
    .unwrap();
    clock.advance(10 * 60 * 1000);
    assert_eq!(
        approvals::consume(
            &ledger,
            &approved.approval_id,
            0,
            &digest,
            Some("rev-1"),
            &effect("a")
        )
        .unwrap_err()
        .code(),
        "ERR_APPROVAL_EXPIRED"
    );
}

#[test]
fn an_approval_gives_a_run_that_has_ended_no_effect() {
    let (_home, ledger, _clock) = setup();
    let payload = json!({"path": "src/lib.rs"});
    let asked = approvals::request(
        &ledger,
        &approval("nonce-1", &payload, "src/lib.rs", EXPIRY),
    )
    .unwrap();
    let (id, yes) = (&asked.approval_id, Decision::Approve);
    approvals::decide(&ledger, id, yes, "owner", "studio").unwrap();
    let cancel = runs::CancelRun {
        key: CommandKey {
            principal: "owner".into(),
            command_id: "cancel".into(),
        },
        run_id: RUN.into(),
        reason: "user_cancelled".into(),
        note: None,
    };
    runs::cancel(&ledger, &cancel).unwrap();
    let used = approvals::consume(
        &ledger,
        id,
        0,
        &digest_of(&payload),
        Some("rev-1"),
        &effect("src/lib.rs"),
    );
    assert_eq!(used.unwrap_err().code(), "ERR_INVALID_TRANSITION");
}

#[test]
fn an_effect_moves_prepared_dispatched_confirmed_and_not_backwards() {
    let (_home, ledger, _clock) = setup();
    let prepared = effects::prepare(&ledger, RUN, 0, &effect("src/lib.rs")).unwrap();
    assert_eq!(prepared.state, EffectState::Prepared);
    let dispatched = effects::dispatch(&ledger, &prepared.effect_id, 0).unwrap();
    assert_eq!(dispatched.state, EffectState::Dispatched);
    let confirmed = effects::confirm(&ledger, &prepared.effect_id, 0).unwrap();
    assert_eq!(confirmed.state, EffectState::Confirmed);
    assert_eq!(
        effects::dispatch(&ledger, &prepared.effect_id, 0)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
    assert_eq!(
        effects::mark_unknown(&ledger, &prepared.effect_id, 0)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn confirming_before_dispatch_is_refused_and_an_old_lease_cannot_move_an_effect() {
    let (_home, ledger, _clock) = setup();
    let prepared = effects::prepare(&ledger, RUN, 0, &effect("src/lib.rs")).unwrap();
    assert_eq!(
        effects::confirm(&ledger, &prepared.effect_id, 0)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
    assert_eq!(
        effects::dispatch(&ledger, &prepared.effect_id, 7)
            .unwrap_err()
            .code(),
        "ERR_STALE_LEASE"
    );
}

#[test]
fn an_unknown_effect_waits_for_reconciliation_and_its_run_is_reconciling() {
    let (_home, ledger, _clock) = setup();
    let prepared = effects::prepare(&ledger, RUN, 0, &effect("src/lib.rs")).unwrap();
    effects::dispatch(&ledger, &prepared.effect_id, 0).unwrap();
    let unknown = effects::mark_unknown(&ledger, &prepared.effect_id, 0).unwrap();
    assert_eq!(unknown.state, EffectState::Unknown);
    assert_eq!(
        runs::get(&ledger, RUN).unwrap().state,
        harness_protocol::contracts_generated::run_generated::RunState::Reconciling
    );
    assert_eq!(
        effects::dispatch(&ledger, &prepared.effect_id, 0)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION",
        "never sent again"
    );
    let reconciled = effects::reconcile(&ledger, &prepared.effect_id).unwrap();
    assert_eq!(reconciled.state, EffectState::Reconciled);
    assert_eq!(
        effects::reconcile(&ledger, &prepared.effect_id)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn a_direct_effect_cannot_carry_an_approval_and_a_missing_effect_is_not_found() {
    let (_home, ledger, _clock) = setup();
    let mut with_approval = effect("a");
    with_approval.approval_id = Some("approval-x".into());
    assert_eq!(
        effects::prepare(&ledger, RUN, 0, &with_approval)
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(
        effects::get(&ledger, "no-effect").unwrap_err().code(),
        "ERR_NOT_FOUND"
    );
}
