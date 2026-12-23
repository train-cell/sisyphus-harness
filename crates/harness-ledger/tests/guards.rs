//! Refusals that no other test needs: each test here turns red when its one check is taken out of the source. The table
//! often refuses the same value with the same code, so the member in the refusal is part of the proof.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use harness_ledger::approvals::{self, ApprovalKind, NewApproval};
use harness_ledger::arena::{self, NewArenaRun, NewExperiment, NewResult, Usage};
use harness_ledger::cron::{self, MissedRunPolicy, NewJob, OriginKind};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::evolution::canary;
use harness_ledger::evolution::candidates::{self, Mode, NewCandidate, TrustRing};
use harness_ledger::evolution::economics::{self, Economics};
use harness_ledger::memory::{self, Layer, NoteDraft};
use harness_ledger::outbox;
use harness_ledger::profiles::{self, ProfileStatus, Staging};
use harness_ledger::routes::{self, NewDecision};
use harness_ledger::runs::{self, CancelRun, CommandKey, EventDraft, RunEventRequest, SubmitRun};
use harness_ledger::{Ledger, LedgerError, blobs, sessions, spans};
use harness_protocol::contracts_generated::run_generated::{EffectState, RunEventType, RunState};
use serde_json::json;

const RUN: &str = "run-one";
const NOW: &str = "2026-12-23T18:00:00.000Z";

fn key(command_id: &str) -> CommandKey {
    CommandKey {
        principal: "owner".into(),
        command_id: command_id.into(),
    }
}

/// A ledger with one session and one run that is accepted.
fn with_run() -> (common::Home, Ledger) {
    let (home, ledger) = common::fresh();
    common::seed_session_on(&ledger, "session-one");
    submit(&ledger, RUN, "session-one").unwrap();
    (home, ledger)
}

fn submit(ledger: &Ledger, run: &str, session: &str) -> Result<(), LedgerError> {
    let request = SubmitRun {
        key: key(&format!("submit-{run}")),
        contract: common::contract(run, session, "Διόρθωσε το τεστ", &[("tests", true)]),
        parent_run_id: None,
    };
    runs::submit(ledger, request).map(|_| ())
}

fn cancel(ledger: &Ledger, note: Option<String>) -> Result<(), LedgerError> {
    let request = CancelRun {
        key: key("cancel-one"),
        run_id: RUN.into(),
        reason: "user_cancelled".into(),
        note,
    };
    runs::cancel(ledger, &request).map(|_| ())
}

fn event(ledger: &Ledger, next_state: Option<RunState>) -> Result<(), LedgerError> {
    let request = RunEventRequest {
        key: None,
        run_id: RUN.into(),
        lease_epoch: 0,
        draft: EventDraft {
            event_type: RunEventType::Status,
            payload: json!({}),
            handle: None,
            correlation_id: None,
        },
        next_state,
        state_reason: next_state.map(|_| "user_cancelled".into()),
        effects: vec![],
    };
    runs::append_event(ledger, &request).map(|_| ())
}

fn effect(approval_id: Option<String>) -> NewEffect {
    NewEffect {
        kind: "file_write".into(),
        target: "src/lib.rs".into(),
        before_sha256: None,
        after_sha256: None,
        approval_id,
    }
}

/// The member that a contract rule names.
fn refused_member<T: std::fmt::Debug>(result: Result<T, LedgerError>) -> String {
    match result {
        Err(LedgerError::ContractRule { path, .. } | LedgerError::Schema { path, .. }) => path,
        other => panic!("a contract rule is expected: {other:?}"),
    }
}

fn code<T: std::fmt::Debug>(result: Result<T, LedgerError>) -> &'static str {
    result.unwrap_err().code()
}

#[test]
fn a_run_that_has_ended_takes_no_event_and_no_effect() {
    let (_home, ledger) = with_run();
    cancel(&ledger, None).unwrap();
    let last = runs::get(&ledger, RUN).unwrap().last_seq;
    assert_eq!(code(event(&ledger, None)), "ERR_INVALID_TRANSITION");
    assert_eq!(
        code(effects::prepare(&ledger, RUN, 0, &effect(None))),
        "ERR_INVALID_TRANSITION"
    );
    assert_eq!(runs::get(&ledger, RUN).unwrap().last_seq, last);
}

#[test]
fn an_event_cannot_end_a_run_because_an_end_needs_a_receipt() {
    let (_home, ledger) = with_run();
    for state in [RunState::Cancelled, RunState::Failed, RunState::Succeeded] {
        assert_eq!(refused_member(event(&ledger, Some(state))), "/next_state");
    }
    let run = runs::get(&ledger, RUN).unwrap();
    assert_eq!((run.state, run.last_seq), (RunState::Accepted, 0));
}

#[test]
fn a_run_needs_a_session_that_exists() {
    let (_home, ledger) = common::fresh();
    assert_eq!(code(submit(&ledger, RUN, "session-none")), "ERR_NOT_FOUND");
}

#[test]
fn a_cancel_note_has_at_most_500_characters_in_any_language() {
    let (_home, ledger) = with_run();
    let long = cancel(&ledger, Some("ώ".repeat(501)));
    assert_eq!(refused_member(long), "/reason");
    cancel(&ledger, Some("ώ".repeat(500))).unwrap();
}

#[test]
fn a_direct_effect_cannot_carry_an_approval_that_exists() {
    let (_home, ledger) = with_run();
    let request = NewApproval {
        session_id: "session-one".into(),
        kind: ApprovalKind::ToolExec,
        summary: "Γράψε το src/lib.rs".into(),
        payload: json!({}),
        principal: "owner".into(),
        run_id: Some(RUN.into()),
        effect_kind: Some("file_write".into()),
        target: "src/lib.rs".into(),
        scopes: vec!["write".into()],
        policy_version: "policy-1".into(),
        nonce: "nonce-one".into(),
        receipt_mac: "mac-placeholder".into(),
        expires_at_utc: "2099-01-01T00:00:00Z".into(),
        base_revision: None,
    };
    let approval = approvals::request(&ledger, &request).unwrap();
    let carried = effects::prepare(&ledger, RUN, 0, &effect(Some(approval.approval_id)));
    assert_eq!(refused_member(carried), "/approval_id");
    assert!(effects::list_for_run(&ledger, RUN).unwrap().is_empty());
}

#[test]
fn an_effect_is_reconciled_only_under_its_own_run() {
    let (_home, ledger) = with_run();
    let prepared = effects::prepare(&ledger, RUN, 0, &effect(None)).unwrap();
    effects::mark_unknown(&ledger, &prepared.effect_id, 0).unwrap();
    let reconcile = |run: &str| {
        ledger.write(|tx| effects::reconcile_in(&ledger, tx, Some(run), &prepared.effect_id))
    };
    assert_eq!(code(reconcile("run-other")), "ERR_NOT_FOUND");
    let now = effects::get(&ledger, &prepared.effect_id).unwrap().state;
    assert_eq!(now, EffectState::Unknown);
    assert_eq!(reconcile(RUN).unwrap().state, EffectState::Reconciled);
}

fn experiment(max_attempts: i64) -> NewExperiment {
    NewExperiment {
        experiment_id: "exp-one".into(),
        hypothesis: "η νέα εντολή λύνει περισσότερα".into(),
        primary_outcome: "solved".into(),
        margin: 0.05,
        max_attempts,
        stopping_rule: "after 3 looks".into(),
        scorer_sha256: common::hash_of("scorer"),
        registered_utc: NOW.into(),
        verdict: None,
    }
}

fn arena_run(cache_state: &str) -> NewArenaRun {
    NewArenaRun {
        arena_run_id: "arena-one".into(),
        experiment_id: Some("exp-one".into()),
        purpose: "candidate".into(),
        arm: "harness-v2".into(),
        model_id: "model-one".into(),
        suite_id: "suite-one".into(),
        suite_sha256: common::hash_of("suite"),
        started_utc: NOW.into(),
        settings: json!({}),
        cache_state: cache_state.into(),
        finished_utc: None,
        attempts: vec![],
        report: None,
    }
}

fn attempt(outcome: &str) -> NewResult {
    NewResult {
        task_id: "task-one".into(),
        repetition: 1,
        attempt: 1,
        isolation: None,
        outcome: outcome.into(),
        turns: None,
        tool_errors: None,
        wall_ms: None,
        evidence_sha256: common::hash_of("evidence"),
        usage: Usage {
            input_uncached_tokens: None,
            input_cached_tokens: None,
            cache_write_tokens: None,
            output_tokens: None,
            reasoning_tokens: None,
            cost_usd: None,
            cost_source: None,
        },
    }
}

#[test]
fn the_values_of_the_arena_are_checked_with_their_member() {
    let (_home, ledger) = common::fresh();
    let none = arena::register(&ledger, &experiment(0));
    assert_eq!(refused_member(none), "/max_attempts");
    arena::register(&ledger, &experiment(1)).unwrap();
    let cache = arena::record_run(&ledger, &arena_run("lukewarm"));
    assert_eq!(refused_member(cache), "/cache_state");
    let mut ended = arena_run("cold");
    ended.finished_utc = Some("2026-12-23T17:59:59Z".into());
    assert_eq!(
        refused_member(arena::record_run(&ledger, &ended)),
        "/finished_utc"
    );
    let mut twice = arena_run("cold");
    twice.attempts = vec![attempt("solved"), attempt("failed")];
    assert_eq!(
        refused_member(arena::record_run(&ledger, &twice)),
        "/attempts/1"
    );
    arena::record_run(&ledger, &arena_run("cold")).unwrap();
    let outcome = arena::record_result(&ledger, "arena-one", &attempt("almost"));
    assert_eq!(refused_member(outcome), "/outcome");
    arena::record_result(&ledger, "arena-one", &attempt("solved")).unwrap();
    let verdict = arena::set_verdict(&ledger, "exp-one", "splendid");
    assert_eq!(refused_member(verdict), "/verdict");
}

#[test]
fn a_blob_is_named_by_a_digest_and_kept_for_a_known_owner() {
    let (_home, ledger) = common::fresh();
    let digest = common::hash_of("content");
    assert_eq!(
        refused_member(blobs::find(&ledger, "not-a-digest")),
        "/sha256"
    );
    let negative = blobs::put(&ledger, &digest, "project-one", -1, "session");
    assert_eq!(refused_member(negative), "/bytes");
    blobs::put(&ledger, &digest, "project-one", 7, "session").unwrap();
    let owner = blobs::add_ref(&ledger, &digest, "nobody", "x");
    assert_eq!(refused_member(owner), "/owner_kind");
}

#[test]
fn a_job_is_not_paused_from_a_state_that_it_does_not_have() {
    let (_home, ledger) = common::fresh();
    let job = NewJob {
        job_id: Some("job-one".into()),
        name: "πρωινό".into(),
        trigger: json!({"kind": "once", "at_utc": "2026-12-24T06:00:00Z"}),
        timezone: "Europe/Athens".into(),
        origin_kind: OriginKind::Human,
        blueprint_sha256: common::hash_of("blueprint"),
        delivery_channel: None,
        quiet_hours: None,
        missed_run_policy: MissedRunPolicy::Skip,
        permissions: json!([]),
        next_run_utc: None,
    };
    cron::register(&ledger, &job).unwrap();
    let stale = cron::set_enabled(&ledger, "job-one", false, Some(false));
    assert_eq!(code(stale), "ERR_STALE_BASE");
    let paused = cron::set_enabled(&ledger, "job-one", false, Some(true)).unwrap();
    assert!(!paused.unwrap().enabled);
}

fn candidate() -> NewCandidate {
    NewCandidate {
        candidate_id: Some("cand-one".into()),
        mode: Mode::RepairOptimize,
        cluster_id: "cluster-one".into(),
        artifact_id: "skill-greek-search".into(),
        organ_kind: None,
        artifact_type: "skill".into(),
        trust_ring: TrustRing::Ring1,
        baseline_sha256: None,
        candidate_sha256: common::hash_of("v2"),
        summary: json!({}),
    }
}

fn costs(candidate: &str, trial: f64) -> Economics {
    Economics {
        candidate_id: candidate.into(),
        trial_cost_usd: trial,
        expected_saving_30d_usd: None,
        measured_saving_30d_usd: None,
        exempt_reason: None,
    }
}

#[test]
fn a_candidate_is_proposed_once_and_its_records_need_it() {
    let (_home, ledger) = common::fresh();
    let unknown = economics::set(&ledger, &costs("cand-one", 1.0));
    assert_eq!(code(unknown), "ERR_NOT_FOUND");
    let uncounted = canary::count_session(&ledger, "cand-one", true);
    assert!(matches!(uncounted, Err(LedgerError::NotFound(name)) if name.contains("canary")));
    candidates::propose(&ledger, &candidate()).unwrap();
    let twice = candidates::propose(&ledger, &candidate());
    assert_eq!(code(twice), "ERR_COMMAND_CONFLICT");
    let negative = economics::set(&ledger, &costs("cand-one", -1.0));
    assert_eq!(refused_member(negative), "/trial_cost_usd");
}

#[test]
fn a_note_has_a_confidence_from_zero_to_one() {
    let (_home, ledger) = common::fresh();
    let draft = |confidence: f64| NoteDraft {
        rel_path: "Notes/σημείωση.md".into(),
        project_id: "project-one".into(),
        layer: Layer::Semantic,
        title: "Σημείωση".into(),
        body: "Η αναζήτηση".into(),
        tags: vec![],
        valid_from: NOW.into(),
        pinned: false,
        ai_visible: true,
        probation: false,
        confidence,
        origin_id: "user".into(),
        evidence: vec![],
    };
    assert_eq!(
        refused_member(memory::upsert(&ledger, &draft(1.5))),
        "/confidence"
    );
    assert_eq!(
        refused_member(memory::upsert(&ledger, &draft(f64::NAN))),
        "/confidence"
    );
    memory::upsert(&ledger, &draft(1.0)).unwrap();
}

#[test]
fn a_message_that_was_delivered_does_not_fail_afterwards() {
    let (_home, ledger) = common::fresh();
    let (message, _) = outbox::enqueue(&ledger, "vault", "key-one", &json!({}), NOW).unwrap();
    outbox::ack(&ledger, &message.outbox_id).unwrap();
    let late = outbox::fail(&ledger, &message.outbox_id, "timeout", NOW, 3);
    assert_eq!(code(late), "ERR_INVALID_TRANSITION");
    let stored = outbox::get(&ledger, &message.outbox_id).unwrap();
    assert_eq!((stored.attempts, stored.last_error), (0, None));
}

#[test]
fn a_route_that_was_not_eligible_is_refused() {
    let (_home, ledger) = with_run();
    let decision = NewDecision {
        run_id: RUN.into(),
        step: 1,
        task_class: "δοκιμή".into(),
        eligible: vec!["local-qwen".into()],
        selected: "cloud-large".into(),
        reason: "faster".into(),
        shadow_choice: None,
        estimate: None,
        actual: None,
    };
    assert_eq!(
        refused_member(routes::record(&ledger, &decision)),
        "/selected"
    );
}

#[test]
fn a_fork_does_not_take_the_id_of_a_session_and_a_period_is_not_negative() {
    let (_home, ledger) = common::fresh();
    common::seed_session_on(&ledger, "session-one");
    common::seed_session_on(&ledger, "session-two");
    let taken = sessions::fork(&ledger, "session-one", 0, Some("session-two".into()));
    assert_eq!(code(taken), "ERR_COMMAND_CONFLICT");
    assert_eq!(refused_member(spans::roll_up(&ledger, -1)), "/seconds");
}

#[test]
fn a_migration_that_is_recorded_out_of_order_is_damage() {
    let (home, ledger) = common::fresh();
    drop(ledger);
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    raw.execute(
        "UPDATE schema_migrations SET version = version + 100 WHERE version = 1",
        [],
    )
    .unwrap();
    drop(raw);
    let refused = Ledger::open(
        &home.ledger_path(),
        std::sync::Arc::new(harness_ledger::FixedClock::new(common::START_MS)),
        std::sync::Arc::new(harness_ledger::FixedIds::new()),
    );
    let error = refused.err().expect("a wrong order is refused");
    assert!(error.to_string().contains("out of order"), "{error}");
}

#[test]
fn a_retired_profile_is_not_staged_again() {
    let (_home, ledger) = common::fresh();
    let staging = Staging {
        profile_id: "profile-one".into(),
        model_id: "model-one".into(),
        model_version: "2026-12".into(),
        settings: common::profile_settings(),
        expected: None,
    };
    profiles::stage(&ledger, &staging).unwrap();
    profiles::retire(&ledger, "profile-one").unwrap();
    assert_eq!(
        code(profiles::stage(&ledger, &staging)),
        "ERR_INVALID_TRANSITION"
    );
    let stored = profiles::get(&ledger, "profile-one").unwrap();
    assert_eq!(stored.status, ProfileStatus::Retired);
}
