//! Proposals in a real ledger: an admitted trial, and one whole change for it.

use super::hash_of;
use super::runs::RUN;
use harness_ledger::Ledger;
use harness_ledger::evolution::candidates::{Mode, NewCandidate, TrustRing};
use harness_ledger::evolution::contracts::ChangeContract;
use harness_ledger::evolution::economics::Economics;
use harness_ledger::evolution::proposals::NewProposal;
use harness_ledger::trials::{self, NewTrial};
use serde_json::json;

/// A trial that the limits have admitted, in a run that goes on.
pub fn trial(ledger: &Ledger, artifact: &str, part: &str) -> String {
    let new = NewTrial {
        cluster_id: "case-1".into(),
        artifact_id: artifact.into(),
        part: part.into(),
        run_id: RUN.into(),
    };
    let begun = ledger.write(|tx| trials::begin_in(ledger, tx, &new, 0, |_| Ok(())));
    begun.unwrap().trial_id
}

pub fn proposal(id: &str, trial_id: &str, content: &str) -> NewProposal {
    NewProposal {
        trial_id: trial_id.into(),
        change_key: hash_of(content),
        authors: vec![],
        candidate: NewCandidate {
            candidate_id: Some(id.into()),
            mode: Mode::RepairOptimize,
            cluster_id: "case-1".into(),
            artifact_id: "rule.greek".into(),
            organ_kind: None,
            artifact_type: "prompt_module".into(),
            trust_ring: TrustRing::Ring2a,
            baseline_sha256: Some(hash_of("v1")),
            candidate_sha256: hash_of(content),
            summary: json!({}),
        },
        contract: ChangeContract {
            candidate_id: id.into(),
            mode: Mode::RepairOptimize,
            weakness: "Χάνει το έργο μετά τη σύμπτυξη".into(),
            change: "Κρατά το έργο πριν από τη σύνοψη".into(),
            expected_fixes: vec![json!({"task_id": "follow-up-el", "outcome": "solved"})],
            expected_risks: vec![],
            expected_cost_delta: None,
            expected_time_delta: None,
            undo: vec![json!({"step": 1, "action": "roll back to the version before"})],
            result: None,
        },
        economics: Economics {
            candidate_id: id.into(),
            trial_cost_tokens: Some(120_000),
            expected_saving_30d_tokens: Some(123_000),
            ..Economics::default()
        },
    }
}
