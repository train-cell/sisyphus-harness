//! Self-upgrade records: candidates, change contracts, economics, ideas and organs. The way into use is in `rollout.rs`.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::fresh;
use harness_ledger::evolution::candidates::{
    self, CandidateStatus as S, Evidence, Mode, NewCandidate, TrustRing,
};
use harness_ledger::evolution::contracts::{self, ChangeContract};
use harness_ledger::evolution::economics::{self, Economics};
use harness_ledger::evolution::ideas::{self, IdeaState};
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

#[test]
fn a_candidate_moves_only_along_the_table_and_rejected_is_final() {
    let (_home, ledger) = fresh();
    candidates::propose(&ledger, &candidate("cand-1", TrustRing::Ring2a)).unwrap();
    let to = |to| candidates::move_to(&ledger, "cand-1", to, &Evidence::default());
    assert_eq!(
        to(S::Promoted).unwrap_err().code(),
        "ERR_INVALID_TRANSITION",
        "staged does not jump to promoted"
    );
    assert_eq!(to(S::Evaluating).unwrap().status, S::Evaluating);
    assert_eq!(to(S::Rejected).unwrap().status, S::Rejected);
    assert_eq!(
        to(S::Evaluating).unwrap_err().code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn an_unknown_reason_to_be_exempt_from_the_costs_is_refused() {
    let (_home, ledger) = fresh();
    candidates::propose(&ledger, &candidate("cand-1", TrustRing::Ring2a)).unwrap();
    let bad = Economics {
        candidate_id: "cand-1".into(),
        exempt_reason: Some("convenience".into()),
        ..Economics::default()
    };
    assert_eq!(
        economics::set(&ledger, &bad).unwrap_err().code(),
        "ERR_SCHEMA_ENUM"
    );
}

#[test]
fn a_change_contract_is_written_once_and_its_result_once() {
    let (_home, ledger) = fresh();
    candidates::propose(&ledger, &candidate("cand-1", TrustRing::Ring2a)).unwrap();
    let contract = ChangeContract {
        candidate_id: "cand-1".into(),
        mode: Mode::RepairOptimize,
        weakness: "Η αναζήτηση χάνει τόνους".into(),
        change: "Οι τόνοι φεύγουν πριν από τη σύγκριση".into(),
        expected_fixes: vec![json!({ "task_id": "accents", "outcome": "μνημη → μνήμη" })],
        expected_risks: vec![json!({ "task_id": "speed", "risk": "λίγο πιο αργή αναζήτηση" })],
        expected_cost_delta: Some(0.0),
        expected_time_delta: Some(-0.2),
        undo: vec![json!({ "step": 1, "action": "restore the version before" })],
        result: None,
    };
    for (broken, code) in [
        (
            ChangeContract {
                undo: vec![],
                ..contract.clone()
            },
            "ERR_SCHEMA_ITEMS",
        ),
        (
            ChangeContract {
                change: String::new(),
                ..contract.clone()
            },
            "ERR_SCHEMA_LENGTH",
        ),
        (
            ChangeContract {
                mode: Mode::OrganicGrowth,
                ..contract.clone()
            },
            "ERR_CONTRACT_RULE",
        ),
    ] {
        assert_eq!(contracts::write(&ledger, &broken).unwrap_err().code(), code);
    }
    contracts::write(&ledger, &contract).unwrap();
    assert_eq!(
        contracts::write(&ledger, &contract).unwrap_err().code(),
        "ERR_COMMAND_CONFLICT"
    );
    assert_eq!(contracts::get(&ledger, "cand-1").unwrap(), contract);
    let result = |fixes: u32| {
        json!({
            "expected_cost_delta": 0, "actual_cost_delta": 0.1, "expected_time_delta": -0.2, "actual_time_delta": null,
            "fixes_confirmed": fixes, "regressions_seen": 0, "notes": "Ο χρόνος δεν μετρήθηκε",
        })
    };
    contracts::record_result(&ledger, "cand-1", &result(1)).unwrap();
    assert_eq!(
        contracts::record_result(&ledger, "cand-1", &result(0))
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
    let read = contracts::get(&ledger, "cand-1").unwrap();
    assert_eq!(read.result, Some(result(1)));
    let missing = ChangeContract {
        candidate_id: "nope".into(),
        ..contract
    };
    assert_eq!(
        contracts::write(&ledger, &missing).unwrap_err().code(),
        "ERR_NOT_FOUND"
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
