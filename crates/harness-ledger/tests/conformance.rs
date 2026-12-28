//! The receipts of the kit for plugins (plan §12, H3, decision D50): the newest one counts, it belongs to one version, and it comes before
//! the word of the gate.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::candidates::{proposal, trial};
use common::runs::{SESSION, submit_goal};
use common::{Home, fresh_clocked, hash_of, seed_session_on};
use harness_ledger::evolution::proposals::{self, Proposal};
use harness_ledger::evolution::{candidates, conformance, gate};
use harness_ledger::{Ledger, LedgerError};
use serde_json::{Value, json};

const ID: &str = "cand-1";

struct World {
    home: Home,
    ledger: Ledger,
}

/// A candidate that was just proposed.
fn world() -> World {
    let (home, ledger, _clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit_goal(&ledger, "cmd-1", "goal").unwrap();
    let trial_id = trial(&ledger, "rule.greek", "evolution");
    ledger
        .write(|tx| proposals::propose_in(&ledger, tx, &proposal(ID, &trial_id, "v2")))
        .unwrap();
    World { home, ledger }
}

impl World {
    fn note(&self, receipt: &Value) -> Result<(), LedgerError> {
        self.ledger
            .write(|tx| conformance::note_in(&self.ledger, tx, receipt))
    }

    /// What the gate hears.
    fn heard(&self) -> Option<Value> {
        gate::known(&self.ledger, ID, "plan-one")
            .unwrap()
            .conformance
    }

    fn decide(&self, word: &str, code: &str) -> Proposal {
        let state = if word == "accept" { "passed" } else { "failed" };
        let check = json!({"check": "contracts", "state": state, "code": code, "text": "λόγος", "value": null, "needed": null});
        let decision = json!({
            "format": "gate_decision/1", "candidate_id": ID, "artifact_id": "rule.greek", "trust_ring": "ring_2a",
            "candidate_sha256": hash_of("v2"), "baseline_sha256": hash_of("v1"), "experiment_id": "plan-one",
            "decision": word, "decides": "owner", "checks": vec![check; 14],
            "policy_sha256": hash_of("policy"), "evidence_sha256": hash_of("evidence"),
        });
        self.ledger
            .write(|tx| gate::decide_in(&self.ledger, tx, &decision, false))
            .unwrap()
    }

    fn raw(&self, sql: &str) {
        let connection = rusqlite::Connection::open(self.home.ledger_path()).unwrap();
        connection.execute(sql, []).unwrap();
    }
}

/// A receipt with so many refusals of eleven.
fn receipt(name: &str, version: &str, refused: u32) -> Value {
    let passed = refused == 11;
    let failed = json!({"check_id": "negative_battery", "detail": "not refused as stated: n-1"});
    json!({
        "receipt_id": name, "candidate_id": ID, "candidate_sha256": hash_of(version), "kit_sha256": hash_of("kit"),
        "checks_total": 18, "checks_passed": if passed { 18 } else { 17 }, "negative_total": 11, "negative_refused": refused,
        "passed": passed, "failed": if passed { vec![] } else { vec![failed] }, "checked_utc": "2026-12-25T01:00:00Z",
    })
}

#[test]
fn the_newest_receipt_counts_and_stands_with_the_candidate() {
    let world = world();
    assert_eq!(world.heard(), None);
    let (bad, good) = (receipt("r-1", "v2", 10), receipt("r-2", "v2", 11));
    for one in [&bad, &good, &bad] {
        world.note(one).unwrap();
        assert_eq!(world.heard().as_ref(), Some(one));
        let kept = candidates::get(&world.ledger, ID).unwrap();
        let mark = harness_protocol::canonical::canonical_sha256(one);
        assert_eq!(kept.conformance_receipt_sha256, Some(mark));
    }
}

#[test]
fn a_receipt_belongs_to_one_version_of_one_candidate_and_has_its_form() {
    let world = world();
    let error = world.note(&receipt("r-1", "v3", 11)).unwrap_err();
    assert!(matches!(error, LedgerError::StaleBase), "{error:?}");
    let mut strange = receipt("r-1", "v2", 11);
    strange["candidate_id"] = json!("cand-9");
    let error = world.note(&strange).unwrap_err();
    assert!(matches!(error, LedgerError::NotFound(_)), "{error:?}");
    let mut more = receipt("r-1", "v2", 11);
    more["verdict"] = json!("accept");
    let error = world.note(&more).unwrap_err();
    assert!(matches!(error, LedgerError::Schema { .. }), "{error:?}");
    assert_eq!(world.heard(), None, "nothing was kept");
}

/// The word of the gate stands on the receipt of that moment, so a later one cannot stand beside it.
#[test]
fn nothing_is_checked_again_once_the_gate_has_accepted_or_refused() {
    let accepted = world();
    let good = receipt("r-1", "v2", 11);
    accepted.note(&good).unwrap();
    conformance::waiting(&accepted.ledger, ID).unwrap();
    assert_eq!(conformance::accepted(&accepted.ledger, ID).unwrap(), None);
    accepted.decide("accept", "PASS");
    for error in [
        accepted.note(&receipt("r-2", "v2", 10)).unwrap_err(),
        conformance::waiting(&accepted.ledger, ID).unwrap_err(),
    ] {
        assert_eq!(error.code(), "ERR_GATE_HAS_ACCEPTED");
    }
    assert_eq!(accepted.heard(), Some(good.clone()));
    let stands = conformance::accepted(&accepted.ledger, ID).unwrap();
    assert_eq!(stands, Some(good), "whoever asks later hears the same one");

    let refused = world();
    refused.decide("reject", "REJECT_CONTRACT");
    let error = refused.note(&receipt("r-1", "v2", 11)).unwrap_err();
    let is_over = matches!(error, LedgerError::InvalidTransition { .. });
    assert!(is_over, "{error:?}");
}

/// The receipt stands on every change that was checked. Only the word of the gate makes it one on which a change was accepted.
#[test]
fn a_refused_version_has_no_receipt_on_which_it_was_accepted() {
    for word in ["defer", "reject"] {
        let world = world();
        world.note(&receipt("r-1", "v2", 11)).unwrap();
        world.decide(word, "REJECT_CONTRACT");
        let kept = candidates::get(&world.ledger, ID).unwrap();
        assert!(kept.conformance_receipt_sha256.is_some(), "it is kept");
        assert_eq!(conformance::accepted(&world.ledger, ID).unwrap(), None);
    }
}

#[test]
fn a_damaged_receipt_is_none_and_a_new_one_counts() {
    let world = world();
    let good = receipt("r-1", "v2", 11);
    for damage in [
        "receipt_json = replace(receipt_json, '\"negative_refused\":11', '\"negative_refused\":12')",
        "receipt_json = '{'",
        "receipt_json = x'00ff'",
        "receipt_sha256 = replace(printf('%064d', 0), '0', 'a')",
    ] {
        world.note(&good).unwrap();
        assert_eq!(world.heard().as_ref(), Some(&good));
        world.raw(&format!("UPDATE conformance_receipts SET {damage}"));
        assert_eq!(world.heard(), None, "{damage}");
    }
    world.note(&good).unwrap();
    assert_eq!(world.heard(), Some(good));
}
