//! Self-upgrade records: candidates with their gates, change contracts, canary, economics, ideas and organs.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{fresh, seed_session_on};
use harness_ledger::approvals::{self, ApprovalKind, Decision, NewApproval};
use harness_ledger::evolution::canary::{self, Verdict};
use harness_ledger::evolution::candidates::{
    self, CandidateStatus as S, Evidence, Mode, NewCandidate, TrustRing,
};
use harness_ledger::evolution::contracts::{self, NewContract};
use harness_ledger::evolution::economics::{self, Economics};
use harness_ledger::evolution::ideas::{self, IdeaState};
use harness_ledger::evolution::organs::{self, OrganMetrics, OrganState};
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
            effect_kind: None,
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
    approvals::decide(
        ledger,
        &record.approval_id,
        Decision::Approve,
        "owner",
        "studio",
    )
    .unwrap();
    record.approval_id
}

#[test]
fn a_candidate_moves_only_along_the_table_and_rejected_is_final() {
    let (_home, ledger) = fresh();
    candidates::propose(&ledger, &candidate("cand-1", TrustRing::Ring2a)).unwrap();
    assert_eq!(
        candidates::move_to(&ledger, "cand-1", S::Promoted, &Evidence::default())
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION",
        "staged does not jump to promoted"
    );
    walk_to_awaiting(&ledger, "cand-1");
    let rejected =
        candidates::move_to(&ledger, "cand-1", S::Rejected, &Evidence::default()).unwrap();
    assert_eq!(rejected.status, S::Rejected);
    assert_eq!(
        candidates::move_to(&ledger, "cand-1", S::Evaluating, &Evidence::default())
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn approving_a_change_needs_a_person_and_an_eval_receipt() {
    let (_home, ledger) = fresh();
    candidates::propose(&ledger, &candidate("cand-1", TrustRing::Ring2a)).unwrap();
    walk_to_awaiting(&ledger, "cand-1");
    let none = Evidence {
        eval_receipt_sha256: Some(common::hash_of("eval")),
        ..Evidence::default()
    };
    assert_eq!(
        candidates::move_to(&ledger, "cand-1", S::Approved, &none)
            .unwrap_err()
            .code(),
        "ERR_APPROVAL_REQUIRED"
    );
    let approval = approved_approval(&ledger);
    let without_receipt = Evidence {
        approval_id: Some(approval.clone()),
        ..Evidence::default()
    };
    assert_eq!(
        candidates::move_to(&ledger, "cand-1", S::Approved, &without_receipt)
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
    let ok = Evidence {
        approval_id: Some(approval),
        eval_receipt_sha256: Some(common::hash_of("eval")),
        ..Evidence::default()
    };
    assert_eq!(
        candidates::move_to(&ledger, "cand-1", S::Approved, &ok)
            .unwrap()
            .status,
        S::Approved
    );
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
        candidates::move_to(&ledger, "cand-1", S::Promoted, &evidence)
            .unwrap_err()
            .code(),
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
        candidates::move_to(&ledger, "cand-1", S::Promoted, &evidence)
            .unwrap_err()
            .code(),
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
    assert_eq!(
        candidates::move_to(&ledger, "cand-1", S::Promoted, &evidence)
            .unwrap()
            .status,
        S::Promoted
    );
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
        candidates::move_to(&ledger, "cand-2b", S::Promoted, &base)
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE",
        "ring 2B needs conformance"
    );
    let with_conformance = Evidence {
        conformance_receipt_sha256: Some(common::hash_of("conf")),
        ..base
    };
    assert_eq!(
        candidates::move_to(&ledger, "cand-2b", S::Promoted, &with_conformance)
            .unwrap()
            .status,
        S::Promoted
    );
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
    assert_eq!(
        contracts::write(&ledger, &contract).unwrap_err().code(),
        "ERR_COMMAND_CONFLICT"
    );
    contracts::record_result(&ledger, "cand-1", &json!({ "fixed": true })).unwrap();
    assert_eq!(
        contracts::record_result(&ledger, "cand-1", &json!({ "fixed": false }))
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
    let read = contracts::read(&ledger, "cand-1").unwrap();
    assert_eq!(read["result"], json!({ "fixed": true }));
    assert_eq!(read["weakness"], "Η αναζήτηση χάνει τόνους");
    let missing = NewContract {
        candidate_id: "nope".into(),
        ..contract
    };
    assert_eq!(
        contracts::write(&ledger, &missing).unwrap_err().code(),
        "ERR_NOT_FOUND"
    );
}

#[test]
fn a_canary_starts_only_in_the_canary_state_and_its_verdict_is_written_once() {
    let (_home, ledger) = fresh();
    candidates::propose(&ledger, &candidate("cand-1", TrustRing::Ring2a)).unwrap();
    assert_eq!(
        canary::start(&ledger, "cand-1", 0.1, None)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
    walk_to_awaiting(&ledger, "cand-1");
    assert_eq!(
        canary::start(&ledger, "cand-1", 0.1, None)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
    let (_home2, ledger2) = fresh();
    candidates::propose(&ledger2, &candidate("cand-1", TrustRing::Ring2a)).unwrap();
    candidates::move_to(&ledger2, "cand-1", S::Evaluating, &Evidence::default()).unwrap();
    candidates::move_to(&ledger2, "cand-1", S::Shadow, &Evidence::default()).unwrap();
    candidates::move_to(&ledger2, "cand-1", S::Canary, &Evidence::default()).unwrap();
    assert_eq!(
        canary::start(&ledger2, "cand-1", 1.5, None)
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
    let started = canary::start(&ledger2, "cand-1", 0.2, Some("project-one")).unwrap();
    assert_eq!((started.sessions_old, started.sessions_new), (0, 0));
    canary::count_session(&ledger2, "cand-1", true).unwrap();
    let counted = canary::count_session(&ledger2, "cand-1", false).unwrap();
    assert_eq!((counted.sessions_old, counted.sessions_new), (1, 1));
    canary::set_verdict(&ledger2, "cand-1", Verdict::Keep).unwrap();
    assert_eq!(
        canary::set_verdict(&ledger2, "cand-1", Verdict::RollBack)
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
}

#[test]
fn an_idea_is_untrusted_text_with_a_secure_source_and_a_rejection_needs_a_reason() {
    let (_home, ledger) = fresh();
    assert_eq!(
        ideas::add(&ledger, "http://example.org/x", None, None, "σύνοψη")
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
    let card = ideas::add(
        &ledger,
        "https://example.org/idea",
        Some("1.0"),
        Some("MIT"),
        "Ιδέα: cache",
    )
    .unwrap();
    assert_eq!(card.state, IdeaState::New);
    assert_eq!(
        ideas::move_to(&ledger, &card.idea_id, IdeaState::Adopted, None, None)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION",
        "an idea is tested before it is adopted"
    );
    ideas::move_to(&ledger, &card.idea_id, IdeaState::Testing, None, None).unwrap();
    assert_eq!(
        ideas::move_to(&ledger, &card.idea_id, IdeaState::Rejected, None, None)
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
    let rejected = ideas::move_to(
        &ledger,
        &card.idea_id,
        IdeaState::Rejected,
        Some("δεν ταιριάζει"),
        None,
    )
    .unwrap();
    assert_eq!(rejected.reason.as_deref(), Some("δεν ταιριάζει"));
    assert_eq!(
        rejected.summary, "Ιδέα: cache",
        "the summary is kept as text, never run"
    );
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
    assert_eq!(
        organs::set_state(&ledger, "pinned-one", OrganState::Archived)
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(
        organs::set_state(&ledger, "pinned-one", OrganState::Stale)
            .unwrap()
            .state,
        OrganState::Stale
    );
    assert_eq!(
        organs::set_state(&ledger, "unused-one", OrganState::Archived)
            .unwrap()
            .state,
        OrganState::Archived
    );
    let mut changed = organ("unused-one", false);
    changed.invocations_30d = 3;
    organs::upsert(&ledger, &changed).unwrap();
    assert_eq!(
        organs::get(&ledger, "unused-one").unwrap().invocations_30d,
        3
    );
}

#[test]
fn a_resolve_with_a_stale_expected_state_is_refused_and_changes_nothing() {
    let (_home, ledger) = fresh();
    let card = ideas::add(&ledger, "https://example.org/stale", None, None, "σύνοψη").unwrap();
    ideas::move_to(
        &ledger,
        &card.idea_id,
        IdeaState::Testing,
        None,
        Some(IdeaState::New),
    )
    .unwrap();
    // The caller still believes the idea is new: the state moved on, so the move is refused.
    assert_eq!(
        ideas::move_to(
            &ledger,
            &card.idea_id,
            IdeaState::Testing,
            None,
            Some(IdeaState::New)
        )
        .unwrap_err()
        .code(),
        "ERR_STALE_BASE"
    );
    assert_eq!(
        ideas::get(&ledger, &card.idea_id).unwrap().state,
        IdeaState::Testing
    );
}
