//! Rules of single records that a caller could break without noticing: an approval of a run that has ended or whose
//! time has passed, a time that does not exist, a revision of a record that is not there, a fork inside one turn, a
//! snapshot with other content, and which attributes of a span count as a credential.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::{RUN, SESSION, finish_with, key, submit_goal, to_verifying};
use common::talks::find;
use common::{fresh_clocked, receipt, seed_session_on};
use harness_ledger::approvals::{self, ApprovalKind, ApprovalStatus, Decision, NewApproval};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::entries::{self, NewEntry};
use harness_ledger::flags::{self, FlagSetting};
use harness_ledger::profiles::{self, Staging};
use harness_ledger::runs::{self, CancelRun};
use harness_ledger::sessions;
use harness_ledger::snapshots::{self, NewSnapshot};
use harness_ledger::{FixedClock, Ledger, LedgerError, Space};
use harness_protocol::contracts_generated::run_generated::{EffectState, RunState};
use serde_json::{Value, json};
use std::sync::Arc;

const EXPIRY: &str = "2026-12-23T18:05:00.000Z";

fn setup() -> (common::Home, Ledger, Arc<FixedClock>) {
    let (home, ledger, clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit_goal(&ledger, "cmd-1", "Γράψε το αρχείο").unwrap();
    (home, ledger, clock)
}

fn payload() -> Value {
    json!({ "path": "src/lib.rs", "text": "Καλημέρα" })
}

fn approval(expires: &str) -> NewApproval {
    NewApproval {
        session_id: SESSION.into(),
        kind: ApprovalKind::ToolExec,
        summary: "Γράψε το src/lib.rs".into(),
        payload: payload(),
        principal: "owner".into(),
        run_id: Some(RUN.into()),
        effect_kind: Some("file_write".into()),
        target: "src/lib.rs".into(),
        scopes: vec!["write".into()],
        policy_version: "policy-1".into(),
        nonce: "nonce-1".into(),
        receipt_mac: "mac-placeholder".into(),
        expires_at_utc: expires.into(),
        base_revision: None,
    }
}

fn effect(kind: &str) -> NewEffect {
    NewEffect {
        kind: kind.into(),
        target: "src/lib.rs".into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    }
}

fn consume(ledger: &Ledger, approval_id: &str) -> harness_ledger::Result<effects::EffectRecord> {
    let digest = harness_protocol::canonical::canonical_sha256(&payload());
    approvals::consume(ledger, approval_id, 0, &digest, None, &effect("file_write"))
}

fn cancel(ledger: &Ledger) -> runs::RunRecord {
    runs::cancel(
        ledger,
        &CancelRun {
            key: key("cmd-cancel"),
            run_id: RUN.into(),
            reason: "user_cancelled".into(),
            note: None,
        },
    )
    .unwrap()
    .value
}

#[test]
fn an_approval_of_a_run_that_has_ended_prepares_no_effect() {
    let (_home, ledger, _clock) = setup();
    let asked = approvals::request(&ledger, &approval(EXPIRY)).unwrap();
    approvals::decide(
        &ledger,
        &asked.approval_id,
        Decision::Approve,
        "owner",
        "tui",
    )
    .unwrap();
    cancel(&ledger);
    let error = consume(&ledger, &asked.approval_id).unwrap_err();
    assert_eq!(error.code(), "ERR_INVALID_TRANSITION");
    assert!(effects::list_for_run(&ledger, RUN).unwrap().is_empty());
}

/// The yes of a person must mean something: nothing of an ended run can be done any more, so its question is refused.
#[test]
fn a_question_of_a_run_that_has_ended_gets_no_yes() {
    let (_home, ledger, _clock) = setup();
    let asked = approvals::request(&ledger, &approval(EXPIRY)).unwrap();
    cancel(&ledger);
    let decide =
        |decision| approvals::decide(&ledger, &asked.approval_id, decision, "owner", "tui");
    let error = decide(Decision::Approve).unwrap_err();
    assert_eq!(error.code(), "ERR_INVALID_TRANSITION");
    assert_eq!(
        decide(Decision::Deny).unwrap().status,
        ApprovalStatus::Denied
    );
}

/// The clock of a computer can be set back. An approval that was once too old does not become good again.
#[test]
fn an_approval_that_ran_out_of_time_stays_so_when_the_clock_goes_back() {
    let (_home, ledger, clock) = setup();
    let ask = |nonce: &str| {
        let request = NewApproval {
            nonce: nonce.into(),
            ..approval(EXPIRY)
        };
        let id = approvals::request(&ledger, &request).unwrap().approval_id;
        approvals::decide(&ledger, &id, Decision::Approve, "owner", "tui").unwrap();
        id
    };
    let (used_late, never_used) = (ask("nonce-late"), ask("nonce-never"));
    let day = 24 * 60 * 60 * 1000;
    clock.advance(day);
    let late = consume(&ledger, &used_late).unwrap_err();
    assert_eq!(late.code(), "ERR_APPROVAL_EXPIRED");
    assert_eq!(approvals::expire_due(&ledger).unwrap(), 1);
    clock.advance(-day);
    for id in [used_late, never_used] {
        let again = consume(&ledger, &id).unwrap_err();
        assert_eq!(again.code(), "ERR_APPROVAL_EXPIRED");
    }
}

/// The payload of an approval is the same, but the worker is not, or what it does is not.
#[test]
fn an_approval_is_used_only_with_the_lease_of_its_run_and_for_the_kind_of_effect_it_allows() {
    let (_home, ledger, _clock) = setup();
    let asked = approvals::request(&ledger, &approval(EXPIRY)).unwrap();
    let id = asked.approval_id;
    approvals::decide(&ledger, &id, Decision::Approve, "owner", "tui").unwrap();
    runs::take_lease(&ledger, RUN).unwrap();
    let digest = harness_protocol::canonical::canonical_sha256(&payload());
    let usage = |epoch: i64, kind: &str| {
        approvals::consume(&ledger, &id, epoch, &digest, None, &effect(kind))
    };
    assert_eq!(
        usage(0, "file_write").unwrap_err().code(),
        "ERR_STALE_LEASE"
    );
    match usage(1, "shell_run").unwrap_err() {
        LedgerError::ContractRule { path, .. } => assert_eq!(path, "/kind"),
        other => panic!("the kind is refused: {other}"),
    }
    assert!(effects::list_for_run(&ledger, RUN).unwrap().is_empty());
    let used = usage(1, "file_write").unwrap();
    assert_eq!(used.approval_id, Some(id.clone()));
}

/// A cancel does not undo what was sent, so its outcome is still recorded, by the same worker. The receipt stays as
/// it was written, and nothing new begins.
#[test]
fn what_was_dispatched_before_a_cancel_is_still_settled_after_it() {
    let (_home, ledger, _clock) = setup();
    let prepare = |ledger: &Ledger| {
        let prepared = effects::prepare(ledger, RUN, 0, &effect("file_write"));
        prepared.unwrap().effect_id
    };
    let [arrived, lost, never_sent] = [0, 1, 2].map(|_| prepare(&ledger));
    effects::dispatch(&ledger, &arrived, 0).unwrap();
    effects::dispatch(&ledger, &lost, 0).unwrap();
    let ended = cancel(&ledger);
    let code = |result: harness_ledger::Result<effects::EffectRecord>| result.unwrap_err().code();
    assert_eq!(
        code(effects::confirm(&ledger, &arrived, 1)),
        "ERR_STALE_LEASE"
    );
    assert_eq!(
        code(effects::mark_unknown(&ledger, &lost, 1)),
        "ERR_STALE_LEASE"
    );
    assert_eq!(
        code(effects::dispatch(&ledger, &never_sent, 0)),
        "ERR_INVALID_TRANSITION"
    );
    let settled = effects::confirm(&ledger, &arrived, 0).unwrap();
    assert_eq!(settled.state, EffectState::Confirmed);
    effects::mark_unknown(&ledger, &lost, 0).unwrap();
    let looked_at = effects::reconcile(&ledger, &lost).unwrap();
    assert_eq!(looked_at.state, EffectState::Reconciled);
    assert_eq!(runs::get(&ledger, RUN).unwrap(), ended);
}

/// The receipt lists the open effects by their contract, so an effect that breaks it would let no run end.
#[test]
fn an_effect_that_its_contract_refuses_is_refused_before_it_is_stored() {
    let (_home, ledger, _clock) = setup();
    let mut long = effect("file_write");
    long.target = "x".repeat(4097);
    let mut digest = effect("file_write");
    digest.before_sha256 = Some("not-a-digest".into());
    for (wrong, at) in [
        (effect("File write"), "/kind"),
        (long, "/target"),
        (digest, "/expected_before_sha256"),
    ] {
        match effects::prepare(&ledger, RUN, 0, &wrong).unwrap_err() {
            LedgerError::Schema { path, .. } => assert_eq!(path, at),
            other => panic!("{at} is refused by its contract: {other}"),
        }
    }
    cancel(&ledger);
}

#[test]
fn the_receipt_of_a_cancel_names_the_approvals_that_the_run_used() {
    let (_home, ledger, _clock) = setup();
    let asked = approvals::request(&ledger, &approval(EXPIRY)).unwrap();
    approvals::decide(
        &ledger,
        &asked.approval_id,
        Decision::Approve,
        "owner",
        "tui",
    )
    .unwrap();
    consume(&ledger, &asked.approval_id).unwrap();
    let ended = cancel(&ledger);
    let used = serde_json::to_value(ended.receipt.unwrap()).unwrap();
    assert_eq!(used["approvals"], json!([asked.approval_id]));
}

#[test]
fn an_approval_whose_time_has_passed_does_not_hold_the_success_of_its_run() {
    let (_home, ledger, clock) = setup();
    approvals::request(&ledger, &approval(EXPIRY)).unwrap();
    to_verifying(&ledger);
    let done = receipt(RUN, "succeeded", None, &[("tests", "passed")]);
    assert_eq!(
        finish_with(&ledger, "finish-1", done.clone())
            .unwrap_err()
            .code(),
        "ERR_APPROVAL_REQUIRED",
        "it is still open"
    );
    clock.advance(10 * 60 * 1000);
    let ended = finish_with(&ledger, "finish-2", done).unwrap();
    assert_eq!(ended.value.state, RunState::Succeeded);
}

#[test]
fn an_expiry_that_is_no_time_is_refused() {
    let (_home, ledger, _clock) = setup();
    for text in [
        "9999-99-99T99:99:99.999Z",
        "2026-02-30T10:00:00.000Z",
        "2026-12-23T24:00:00.000Z",
    ] {
        let error = approvals::request(&ledger, &approval(text)).unwrap_err();
        assert_eq!(error.code(), "ERR_CONTRACT_RULE", "{text}");
    }
}

#[test]
fn a_revision_of_a_record_that_is_not_there_is_stale() {
    let (_home, ledger, _clock) = setup();
    let switch = |on: bool| json!({ "type": "switch", "enabled": on });
    let flag = flags::set(
        &ledger,
        &FlagSetting {
            flag_id: "stream-tokens".into(),
            model_id: "model-one".into(),
            value: switch(true),
            default_value: switch(false),
            proven_benefit: false,
            evidence_run_id: None,
            expected: Some("2026-12-23T18:00:00.000Z".into()),
        },
    );
    assert_eq!(flag.unwrap_err().code(), "ERR_STALE_BASE");
    let profile = profiles::stage(
        &ledger,
        &Staging {
            profile_id: "profile-new".into(),
            model_id: "model-one".into(),
            model_version: "2026-12".into(),
            settings: json!({}),
            expected: Some("2026-12-23T18:00:00.000Z".into()),
        },
    );
    assert_eq!(profile.unwrap_err().code(), "ERR_STALE_BASE");
}

#[test]
fn a_fork_keeps_the_parent_of_an_entry_of_the_same_turn_whatever_the_ids_are() {
    let (_home, ledger, _clock) = setup();
    let add = |id: &str, parent: Option<&str>, role: &str, body: &str| {
        entries::append(
            &ledger,
            &NewEntry {
                entry_id: Some(id.into()),
                session_id: SESSION.into(),
                parent_entry_id: parent.map(str::to_owned),
                turn_index: 1,
                role: role.into(),
                body: body.into(),
                project_id: Some("project-one".into()),
            },
        )
        .unwrap()
    };
    // Real IDs are random, so a child may sort before its parent.
    add("entry-z", None, "user", "Διόρθωσε το τεστ");
    add("entry-a", Some("entry-z"), "assistant", "Έγινε");
    let fork = sessions::fork(&ledger, SESSION, 1, Some("session-fork".into())).unwrap();
    let hits = find(&ledger, &fork.session_id, "εγινε");
    assert_eq!(hits.len(), 1, "the copy of the answer is found");
    let path = entries::branch(&ledger, &hits[0]).unwrap();
    assert_eq!(path.len(), 2, "the copied answer still has its question");
}

#[test]
fn a_snapshot_of_the_same_turn_with_another_tokenizer_or_commit_is_other_content() {
    let (_home, ledger, _clock) = setup();
    let first = NewSnapshot {
        session_id: SESSION.into(),
        turn_index: 1,
        parent_snapshot_id: None,
        project_id: Some("project-one".into()),
        git_branch: Some("main".into()),
        git_head_sha: Some("abc123".into()),
        model_id: "model-one".into(),
        tokenizer_profile_id: "tok-one".into(),
        context_budget: json!({ "system": 120 }),
        messages_manifest: json!([]),
        hooks_executed: json!([]),
        compaction_diff: None,
        pinned_state: json!({}),
    };
    snapshots::save(&ledger, &first).unwrap();
    snapshots::save(&ledger, &first).expect("the same content is a repeat");
    let mut tokenizer = first.clone();
    tokenizer.tokenizer_profile_id = "tok-two".into();
    let mut commit = first.clone();
    commit.git_head_sha = Some("def456".into());
    let mut project = first.clone();
    project.project_id = None;
    for other in [tokenizer, commit, project] {
        assert_eq!(
            snapshots::save(&ledger, &other).unwrap_err().code(),
            "ERR_COMMAND_CONFLICT"
        );
    }
}

/// Decision 0002: a repeat of a reviewed command is refused until the row is pruned, 30 days after it was written.
#[test]
fn a_reviewed_command_is_pruned_after_its_retention_and_an_open_intent_never_is() {
    use harness_ledger::commands::{Begun, CommandKey as LogKey};
    let (_home, ledger, clock) = setup();
    let log_key = |command: &str| LogKey {
        principal: "system".into(),
        project_id: String::new(),
        command_id: command.into(),
        method: "store.rollback".into(),
    };
    let request = json!({ "artifact_id": "skill-one" });
    for command in ["cmd-reviewed", "cmd-open"] {
        ledger
            .command_begin(Space::Normal, &log_key(command), &request, &json!({}))
            .unwrap();
    }
    ledger.command_review(&log_key("cmd-reviewed")).unwrap();
    let again = |command: &str| {
        ledger.command_begin(Space::Normal, &log_key(command), &request, &json!({}))
    };
    assert_eq!(
        again("cmd-reviewed").unwrap_err().code(),
        "ERR_NEEDS_REVIEW"
    );
    clock.advance(31 * 24 * 60 * 60 * 1000);
    harness_ledger::retention::prune_commands(&ledger).unwrap();
    assert_eq!(again("cmd-reviewed").unwrap(), Begun::Intent);
    assert!(again("cmd-open").is_err(), "an open intent is still there");
}
