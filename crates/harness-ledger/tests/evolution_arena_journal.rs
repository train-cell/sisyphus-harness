//! Self-upgrade records (candidates with gates, contracts, canary, economics, ideas, organs), the arena
//! (registration before the first run, counted looks, one sealed confirmation), and the promotion journal.

mod common;

use common::{fresh, seed_session_on};
use harness_ledger::approvals::{self, ApprovalKind, Decision, NewApproval};
use harness_ledger::arena::{self, NewArenaRun, NewExperiment, NewResult, Split};
use harness_ledger::evolution::canary::{self, Verdict};
use harness_ledger::evolution::candidates::{self, CandidateStatus as S, Evidence, Mode, NewCandidate, TrustRing};
use harness_ledger::evolution::contracts::{self, NewContract};
use harness_ledger::evolution::economics::{self, Economics};
use harness_ledger::evolution::ideas::{self, IdeaState};
use harness_ledger::evolution::organs::{self, OrganMetrics, OrganState};
use harness_ledger::journal::{self, JournalState};
use serde_json::json;

fn candidate(id: &str, ring: TrustRing) -> NewCandidate {
    NewCandidate {
        candidate_id: Some(id.into()),
        mode: Mode::RepairOptimize,
        cluster_id: "cluster-one".into(),
        artifact_id: "skill-greek-search".into(),
        organ_kind: Some("skill_hook".into()),
        artifact_type: "skill".into(),
        trust_ring: ring,
        baseline_sha256: Some(common::hash_of("v1")),
        candidate_sha256: common::hash_of("v2"),
        summary: json!({ "fixes": "Η αναζήτηση με τόνους" }),
    }
}

fn walk_to_awaiting(ledger: &harness_ledger::Ledger, id: &str) {
    candidates::move_to(ledger, id, S::Evaluating, &Evidence::default()).unwrap();
    candidates::move_to(ledger, id, S::Shadow, &Evidence::default()).unwrap();
    candidates::move_to(ledger, id, S::Canary, &Evidence::default()).unwrap();
    candidates::move_to(ledger, id, S::AwaitingApproval, &Evidence::default()).unwrap();
}

/// A pending approval, decided by its principal, so that the candidate can be approved against it.
fn approved_approval(ledger: &harness_ledger::Ledger) -> String {
    seed_session_on(ledger, "session-one");
    let record = approvals::request(
        ledger,
        &NewApproval {
            session_id: "session-one".into(),
            kind: ApprovalKind::ExternalAction,
            summary: "Η αλλαγή του skill".into(),
            payload: json!({ "candidate": "cand" }),
            principal: "owner".into(),
            run_id: None,
            target: "skill-greek-search".into(),
            scopes: vec!["promote".into()],
            policy_version: "policy-1".into(),
            nonce: common::hash_of(&format!("nonce-{}", ledger.now())),
            receipt_mac: "mac".into(),
            expires_at_utc: "2026-12-24T18:00:00.000Z".into(),
            base_revision: None,
        },
    )
    .unwrap();
    approvals::decide(ledger, &record.approval_id, Decision::Approve, "owner", "studio").unwrap();
    record.approval_id
}

#[test]
fn a_candidate_moves_only_along_the_table_and_rejected_is_final() {
    let (_home, ledger) = fresh();
    candidates::propose(&ledger, &candidate("cand-1", TrustRing::Ring2a)).unwrap();
    assert_eq!(
        candidates::move_to(&ledger, "cand-1", S::Promoted, &Evidence::default()).unwrap_err().code(),
        "ERR_INVALID_TRANSITION",
        "staged does not jump to promoted"
    );
    walk_to_awaiting(&ledger, "cand-1");
    let rejected = candidates::move_to(&ledger, "cand-1", S::Rejected, &Evidence::default()).unwrap();
    assert_eq!(rejected.status, S::Rejected);
    assert_eq!(
        candidates::move_to(&ledger, "cand-1", S::Evaluating, &Evidence::default()).unwrap_err().code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn approving_a_change_needs_a_person_and_an_eval_receipt() {
    let (_home, ledger) = fresh();
    candidates::propose(&ledger, &candidate("cand-1", TrustRing::Ring2a)).unwrap();
    walk_to_awaiting(&ledger, "cand-1");
    let none = Evidence { eval_receipt_sha256: Some(common::hash_of("eval")), ..Evidence::default() };
    assert_eq!(candidates::move_to(&ledger, "cand-1", S::Approved, &none).unwrap_err().code(), "ERR_APPROVAL_REQUIRED");
    let approval = approved_approval(&ledger);
    let without_receipt = Evidence { approval_id: Some(approval.clone()), ..Evidence::default() };
    assert_eq!(
        candidates::move_to(&ledger, "cand-1", S::Approved, &without_receipt).unwrap_err().code(),
        "ERR_CONTRACT_RULE"
    );
    let ok = Evidence {
        approval_id: Some(approval),
        eval_receipt_sha256: Some(common::hash_of("eval")),
        ..Evidence::default()
    };
    assert_eq!(candidates::move_to(&ledger, "cand-1", S::Approved, &ok).unwrap().status, S::Approved);
}

#[test]
fn promotion_needs_economics_that_pay_back_or_an_exempt_reason() {
    let (_home, ledger) = fresh();
    candidates::propose(&ledger, &candidate("cand-1", TrustRing::Ring2a)).unwrap();
    walk_to_awaiting(&ledger, "cand-1");
    let approval = approved_approval(&ledger);
    let evidence = Evidence {
        approval_id: Some(approval),
        eval_receipt_sha256: Some(common::hash_of("eval")),
        ..Evidence::default()
    };
    candidates::move_to(&ledger, "cand-1", S::Approved, &evidence).unwrap();
    assert_eq!(
        candidates::move_to(&ledger, "cand-1", S::Promoted, &evidence).unwrap_err().code(),
        "ERR_CONTRACT_RULE",
        "no economics record"
    );
    economics::set(
        &ledger,
        &Economics {
            candidate_id: "cand-1".into(),
            trial_cost_usd: 2.0,
            expected_saving_30d_usd: Some(5.0),
            measured_saving_30d_usd: Some(1.5),
            exempt_reason: None,
        },
    )
    .unwrap();
    assert_eq!(
        candidates::move_to(&ledger, "cand-1", S::Promoted, &evidence).unwrap_err().code(),
        "ERR_CONTRACT_RULE",
        "savings below the trial cost"
    );
    economics::set(
        &ledger,
        &Economics {
            candidate_id: "cand-1".into(),
            trial_cost_usd: 2.0,
            expected_saving_30d_usd: None,
            measured_saving_30d_usd: Some(0.5),
            exempt_reason: Some("safety".into()),
        },
    )
    .unwrap();
    assert_eq!(candidates::move_to(&ledger, "cand-1", S::Promoted, &evidence).unwrap().status, S::Promoted);
}

#[test]
fn a_riskier_ring_needs_a_conformance_receipt_and_an_unknown_exemption_is_refused() {
    let (_home, ledger) = fresh();
    candidates::propose(&ledger, &candidate("cand-2b", TrustRing::Ring2b)).unwrap();
    walk_to_awaiting(&ledger, "cand-2b");
    let approval = approved_approval(&ledger);
    let base = Evidence {
        approval_id: Some(approval),
        eval_receipt_sha256: Some(common::hash_of("eval")),
        ..Evidence::default()
    };
    candidates::move_to(&ledger, "cand-2b", S::Approved, &base).unwrap();
    economics::set(
        &ledger,
        &Economics {
            candidate_id: "cand-2b".into(),
            trial_cost_usd: 0.0,
            expected_saving_30d_usd: None,
            measured_saving_30d_usd: None,
            exempt_reason: Some("correctness".into()),
        },
    )
    .unwrap();
    assert_eq!(
        candidates::move_to(&ledger, "cand-2b", S::Promoted, &base).unwrap_err().code(),
        "ERR_CONTRACT_RULE",
        "ring 2B needs conformance"
    );
    let with_conformance = Evidence {
        conformance_receipt_sha256: Some(common::hash_of("conf")),
        ..base
    };
    assert_eq!(candidates::move_to(&ledger, "cand-2b", S::Promoted, &with_conformance).unwrap().status, S::Promoted);
    let bad = economics::set(
        &ledger,
        &Economics {
            candidate_id: "cand-2b".into(),
            trial_cost_usd: 1.0,
            expected_saving_30d_usd: None,
            measured_saving_30d_usd: None,
            exempt_reason: Some("convenience".into()),
        },
    );
    assert_eq!(bad.unwrap_err().code(), "ERR_CONTRACT_RULE");
}

#[test]
fn a_change_contract_is_written_once_and_its_result_once() {
    let (_home, ledger) = fresh();
    candidates::propose(&ledger, &candidate("cand-1", TrustRing::Ring2a)).unwrap();
    let contract = NewContract {
        candidate_id: "cand-1".into(),
        weakness: "Η αναζήτηση χάνει τόνους".into(),
        expected_fixes: vec!["μνημη → μνήμη".into()],
        expected_risks: vec!["λίγο πιο αργή αναζήτηση".into()],
        expected_cost_delta: Some(0.0),
        expected_time_delta: Some(-0.2),
        undo: json!({ "restore": "sha-v1" }),
    };
    contracts::write(&ledger, &contract).unwrap();
    assert_eq!(contracts::write(&ledger, &contract).unwrap_err().code(), "ERR_COMMAND_CONFLICT");
    contracts::record_result(&ledger, "cand-1", &json!({ "fixed": true })).unwrap();
    assert_eq!(
        contracts::record_result(&ledger, "cand-1", &json!({ "fixed": false })).unwrap_err().code(),
        "ERR_COMMAND_CONFLICT"
    );
    let read = contracts::read(&ledger, "cand-1").unwrap();
    assert_eq!(read["result"], json!({ "fixed": true }));
    assert_eq!(read["weakness"], "Η αναζήτηση χάνει τόνους");
    let missing = NewContract { candidate_id: "nope".into(), ..contract };
    assert_eq!(contracts::write(&ledger, &missing).unwrap_err().code(), "ERR_NOT_FOUND");
}

#[test]
fn a_canary_starts_only_in_the_canary_state_and_its_verdict_is_written_once() {
    let (_home, ledger) = fresh();
    candidates::propose(&ledger, &candidate("cand-1", TrustRing::Ring2a)).unwrap();
    assert_eq!(canary::start(&ledger, "cand-1", 0.1, None).unwrap_err().code(), "ERR_INVALID_TRANSITION");
    walk_to_awaiting(&ledger, "cand-1");
    assert_eq!(canary::start(&ledger, "cand-1", 0.1, None).unwrap_err().code(), "ERR_INVALID_TRANSITION");
    let (_home2, ledger2) = fresh();
    candidates::propose(&ledger2, &candidate("cand-1", TrustRing::Ring2a)).unwrap();
    candidates::move_to(&ledger2, "cand-1", S::Evaluating, &Evidence::default()).unwrap();
    candidates::move_to(&ledger2, "cand-1", S::Shadow, &Evidence::default()).unwrap();
    candidates::move_to(&ledger2, "cand-1", S::Canary, &Evidence::default()).unwrap();
    assert_eq!(canary::start(&ledger2, "cand-1", 1.5, None).unwrap_err().code(), "ERR_CONTRACT_RULE");
    let started = canary::start(&ledger2, "cand-1", 0.2, Some("project-one")).unwrap();
    assert_eq!((started.sessions_old, started.sessions_new), (0, 0));
    canary::count_session(&ledger2, "cand-1", true).unwrap();
    let counted = canary::count_session(&ledger2, "cand-1", false).unwrap();
    assert_eq!((counted.sessions_old, counted.sessions_new), (1, 1));
    canary::set_verdict(&ledger2, "cand-1", Verdict::Keep).unwrap();
    assert_eq!(canary::set_verdict(&ledger2, "cand-1", Verdict::RollBack).unwrap_err().code(), "ERR_COMMAND_CONFLICT");
}

#[test]
fn an_idea_is_untrusted_text_with_a_secure_source_and_a_rejection_needs_a_reason() {
    let (_home, ledger) = fresh();
    assert_eq!(
        ideas::add(&ledger, "http://example.org/x", None, None, "σύνοψη").unwrap_err().code(),
        "ERR_CONTRACT_RULE"
    );
    let card = ideas::add(&ledger, "https://example.org/idea", Some("1.0"), Some("MIT"), "Ιδέα: cache").unwrap();
    assert_eq!(card.state, IdeaState::New);
    assert_eq!(
        ideas::move_to(&ledger, &card.idea_id, IdeaState::Adopted, None).unwrap_err().code(),
        "ERR_INVALID_TRANSITION",
        "an idea is tested before it is adopted"
    );
    ideas::move_to(&ledger, &card.idea_id, IdeaState::Testing, None).unwrap();
    assert_eq!(
        ideas::move_to(&ledger, &card.idea_id, IdeaState::Rejected, None).unwrap_err().code(),
        "ERR_CONTRACT_RULE"
    );
    let rejected = ideas::move_to(&ledger, &card.idea_id, IdeaState::Rejected, Some("δεν ταιριάζει")).unwrap();
    assert_eq!(rejected.reason.as_deref(), Some("δεν ταιριάζει"));
    assert_eq!(rejected.summary, "Ιδέα: cache", "the summary is kept as text, never run");
}

fn organ(id: &str, pinned: bool) -> OrganMetrics {
    OrganMetrics {
        organ_id: id.into(),
        organ_kind: "toolpack".into(),
        provenance: "human".into(),
        state: OrganState::Active,
        pinned,
        invocations_30d: 0,
        errors_30d: 0,
        avg_prompt_tokens: 120,
        avg_wall_ms: 40,
        last_used_utc: None,
        installed_sha256: common::hash_of(id),
    }
}

#[test]
fn a_pinned_organ_is_never_archived_or_disabled_by_homeostasis() {
    let (_home, ledger) = fresh();
    organs::upsert(&ledger, &organ("pinned-one", true)).unwrap();
    organs::upsert(&ledger, &organ("unused-one", false)).unwrap();
    assert_eq!(organs::set_state(&ledger, "pinned-one", OrganState::Archived).unwrap_err().code(), "ERR_CONTRACT_RULE");
    assert_eq!(organs::set_state(&ledger, "pinned-one", OrganState::Stale).unwrap().state, OrganState::Stale);
    assert_eq!(organs::set_state(&ledger, "unused-one", OrganState::Archived).unwrap().state, OrganState::Archived);
    let mut changed = organ("unused-one", false);
    changed.invocations_30d = 3;
    organs::upsert(&ledger, &changed).unwrap();
    assert_eq!(organs::get(&ledger, "unused-one").unwrap().invocations_30d, 3);
}

#[test]
fn an_experiment_is_registered_once_before_its_first_run_and_its_looks_are_counted() {
    let (_home, ledger) = fresh();
    let experiment = NewExperiment {
        experiment_id: "exp-greek".into(),
        hypothesis: "Η αναζήτηση με τόνους βοηθά".into(),
        primary_outcome: "solved".into(),
        margin: 0.05,
        max_attempts: 2,
        stopping_rule: "μετά από 2 ερωτήματα".into(),
        scorer_sha256: common::hash_of("scorer"),
        registered_utc: "2026-12-23T18:00:00.000Z".into(),
    };
    arena::register(&ledger, &experiment).unwrap();
    assert_eq!(arena::register(&ledger, &experiment).unwrap_err().code(), "ERR_COMMAND_CONFLICT");
    let early = NewArenaRun {
        arena_run_id: "run-early".into(),
        experiment_id: Some("exp-greek".into()),
        purpose: "candidate".into(),
        arm: "harness-v2".into(),
        model_id: "model-one".into(),
        suite_id: "suite-one".into(),
        suite_sha256: common::hash_of("suite"),
        started_utc: "2026-12-23T17:00:00.000Z".into(),
    };
    assert_eq!(arena::start_run(&ledger, &early).unwrap_err().code(), "ERR_CONTRACT_RULE", "before the registration");
    let on_time = NewArenaRun { arena_run_id: "run-one".into(), started_utc: "2026-12-23T19:00:00.000Z".into(), ..early };
    arena::start_run(&ledger, &on_time).unwrap();
    assert!(arena::ask(&ledger, "exp-greek", Split::PrivateValidation, &common::hash_of("c1")).is_ok());
    assert!(arena::ask(&ledger, "exp-greek", Split::PrivateValidation, &common::hash_of("c2")).is_ok());
    assert_eq!(
        arena::ask(&ledger, "exp-greek", Split::PrivateValidation, &common::hash_of("c3")).unwrap_err().code(),
        "ERR_BUDGET_EXHAUSTED",
        "the third look is refused"
    );
    arena::ask(&ledger, "exp-greek", Split::SealedConfirmation, &common::hash_of("c1")).unwrap();
    assert_eq!(
        arena::ask(&ledger, "exp-greek", Split::SealedConfirmation, &common::hash_of("c1")).unwrap_err().code(),
        "ERR_BUDGET_EXHAUSTED",
        "one sealed confirmation"
    );
    assert_eq!(arena::ask(&ledger, "unknown", Split::PrivateValidation, "x").unwrap_err().code(), "ERR_NOT_FOUND");
}

#[test]
fn arena_results_count_every_attempt_per_arm_and_an_outcome_is_one_of_four() {
    let (_home, ledger) = fresh();
    arena::register(
        &ledger,
        &NewExperiment {
            experiment_id: "exp-count".into(),
            hypothesis: "h".into(),
            primary_outcome: "solved".into(),
            margin: 0.1,
            max_attempts: 5,
            stopping_rule: "s".into(),
            scorer_sha256: common::hash_of("s"),
            registered_utc: "2026-12-23T18:00:00.000Z".into(),
        },
    )
    .unwrap();
    arena::start_run(
        &ledger,
        &NewArenaRun {
            arena_run_id: "run-a".into(),
            experiment_id: Some("exp-count".into()),
            purpose: "candidate".into(),
            arm: "arm-a".into(),
            model_id: "m".into(),
            suite_id: "suite".into(),
            suite_sha256: common::hash_of("suite"),
            started_utc: "2026-12-23T19:00:00.000Z".into(),
        },
    )
    .unwrap();
    let result = |task: &str, outcome: &str, cost: Option<f64>| NewResult {
        task_id: task.into(),
        repetition: 1,
        outcome: outcome.into(),
        cost_usd: cost,
        input_uncached_tokens: None,
        input_cached_tokens: None,
        output_tokens: Some(10),
        turns: Some(2),
        tool_errors: Some(0),
        wall_ms: Some(900),
        evidence_sha256: common::hash_of(task),
    };
    arena::record_result(&ledger, "run-a", &result("task-1", "solved", None)).unwrap();
    arena::record_result(&ledger, "run-a", &result("task-2", "failed", Some(0.01))).unwrap();
    arena::record_result(&ledger, "run-a", &result("task-3", "failed", None)).unwrap();
    assert_eq!(
        arena::record_result(&ledger, "run-a", &result("task-1", "solved", None)).unwrap_err().code(),
        "ERR_COMMAND_CONFLICT",
        "a task and repetition has one result"
    );
    assert_eq!(
        arena::record_result(&ledger, "run-a", &result("task-4", "lost", None)).unwrap_err().code(),
        "ERR_CONTRACT_RULE"
    );
    let counts = arena::outcome_counts(&ledger, "exp-count").unwrap();
    assert!(counts.contains(&("arm-a".into(), "failed".into(), 2)));
    assert!(counts.contains(&("arm-a".into(), "solved".into(), 1)));
    arena::finish_run(&ledger, "run-a", "2026-12-23T20:00:00.000Z", &json!({ "ok": true })).unwrap();
    assert_eq!(
        arena::finish_run(&ledger, "run-a", "2026-12-23T20:01:00.000Z", &json!({})).unwrap_err().code(),
        "ERR_COMMAND_CONFLICT"
    );
    arena::set_verdict(&ledger, "exp-count", "undecided").unwrap();
    assert_eq!(arena::set_verdict(&ledger, "exp-count", "better").unwrap_err().code(), "ERR_COMMAND_CONFLICT");
}

#[test]
fn a_switch_is_journaled_before_it_runs_and_recovery_compares_digests() {
    let (_home, ledger) = fresh();
    let old = common::hash_of("old");
    let new = common::hash_of("new");
    let prepared = journal::prepare(&ledger, "skill-greek-search", None, Some(&old), &new).unwrap();
    assert_eq!(prepared.state, JournalState::Prepared);
    let open = journal::open_rows(&ledger).unwrap();
    assert_eq!(open.len(), 1, "an unfinished switch is visible to recovery");
    let switched = journal::reconcile(&ledger, &prepared.journal_id, &new).unwrap();
    assert_eq!(switched.state, JournalState::Switched);
    let finalized = journal::move_to(&ledger, &prepared.journal_id, JournalState::Finalized).unwrap();
    assert_eq!(finalized.state, JournalState::Finalized);
    assert!(journal::open_rows(&ledger).unwrap().is_empty());
    assert_eq!(
        journal::move_to(&ledger, &prepared.journal_id, JournalState::Reverted).unwrap_err().code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn a_switch_that_found_the_old_digest_is_reverted_and_an_unknown_digest_needs_a_person() {
    let (_home, ledger) = fresh();
    let old = common::hash_of("old");
    let new = common::hash_of("new");
    let back = journal::prepare(&ledger, "a", None, Some(&old), &new).unwrap();
    assert_eq!(journal::reconcile(&ledger, &back.journal_id, &old).unwrap().state, JournalState::Reverted);
    let strange = journal::prepare(&ledger, "b", None, Some(&old), &new).unwrap();
    let human = journal::reconcile(&ledger, &strange.journal_id, &common::hash_of("by hand")).unwrap();
    assert_eq!(human.state, JournalState::NeedsReview);
    assert_eq!(journal::open_rows(&ledger).unwrap().len(), 1);
}
