//! Proposals: a candidate comes with its trial, its contract, its costs and the models that wrote it, or not at all.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::{RUN, SESSION, key, submit_goal};
use common::{fresh_clocked, hash_of, seed_session_on};
use harness_ledger::budget::{self, Reservation};
use harness_ledger::evolution::candidates::{
    self, CandidateStatus as S, Evidence, Mode, NewCandidate, TrustRing,
};
use harness_ledger::evolution::contracts::ChangeContract;
use harness_ledger::evolution::economics::Economics;
use harness_ledger::evolution::proposals::{self, Author, Filter, NewProposal, Proposal};
use harness_ledger::runs::{self, CancelRun};
use harness_ledger::trials::{self, NewTrial};
use harness_ledger::{FixedClock, Ledger, LedgerError};
use serde_json::json;
use std::sync::Arc;

struct World {
    _home: common::Home,
    ledger: Ledger,
    clock: Arc<FixedClock>,
}

/// A trial of an artifact, in a run that goes on.
fn world() -> World {
    let (home, ledger, clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit_goal(&ledger, "cmd-1", "goal").unwrap();
    World {
        _home: home,
        ledger,
        clock,
    }
}

impl World {
    fn trial(&self, artifact: &str, part: &str) -> String {
        let new = NewTrial {
            cluster_id: "case-1".into(),
            artifact_id: artifact.into(),
            part: part.into(),
            run_id: RUN.into(),
        };
        let begun = self
            .ledger
            .write(|tx| trials::begin_in(&self.ledger, tx, &new, 0, |_| Ok(())));
        begun.unwrap().trial_id
    }

    fn propose(&self, new: &NewProposal) -> Result<Proposal, LedgerError> {
        self.ledger
            .write(|tx| proposals::propose_in(&self.ledger, tx, new))
    }

    fn reject(&self, id: &str, reason: &str) -> Result<Proposal, LedgerError> {
        self.ledger
            .write(|tx| proposals::reject_in(&self.ledger, tx, id, reason))
    }

    fn ask_a_model(&self, attempt: i64, model: Option<&str>) -> String {
        let reservation = Reservation {
            run_id: RUN.into(),
            attempt,
            provider_id: "local".into(),
            tokens_high: 10,
            cost_usd_high: Some(0.0),
            turn: None,
            model_id: model.map(str::to_owned),
        };
        let entry = budget::reserve(&self.ledger, &reservation).unwrap();
        entry.entry_id
    }

    fn page(&self, filter: &Filter, limit: u32, after: Option<&str>) -> Vec<String> {
        let page = proposals::page(&self.ledger, filter, limit, after).unwrap();
        page.items
            .into_iter()
            .map(|one| one.candidate.candidate_id)
            .collect()
    }
}

fn proposal(id: &str, trial_id: &str, content: &str) -> NewProposal {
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

fn author(model: &str) -> Author {
    Author {
        provider_id: "local".into(),
        model_id: model.into(),
        version: "v1".into(),
        quantization: Some("8bit".into()),
    }
}

fn code<T: std::fmt::Debug>(result: Result<T, LedgerError>) -> &'static str {
    result.unwrap_err().code()
}

#[test]
fn a_proposal_is_read_back_as_it_was_made() {
    let world = world();
    world.ask_a_model(1, Some("qwen-3"));
    let trial = world.trial("rule.greek", "evolution");
    let mut new = proposal("cand-1", &trial, "v2");
    new.authors = vec![author("qwen-3"), author("gemma")];
    let made = world.propose(&new).unwrap();
    assert_eq!(made.candidate.status, S::Staged);
    assert_eq!(
        (&made.contract, &made.economics),
        (&new.contract, &new.economics)
    );
    assert_eq!(
        (
            &made.authors,
            &made.trial_id,
            &made.change_key,
            &made.reason
        ),
        (&new.authors, &trial, &new.change_key, &None)
    );
    let page = proposals::page(&world.ledger, &Filter::default(), 10, None).unwrap();
    assert_eq!(page.items, [made]);
}

/// Nothing of a refused proposal stays, so the next attempt is not in its way.
#[test]
fn a_proposal_that_lacks_a_part_leaves_nothing() {
    let world = world();
    let trial = world.trial("rule.greek", "evolution");
    let good = proposal("cand-1", &trial, "v2");
    let mut no_undo = good.clone();
    no_undo.contract.undo = vec![];
    assert_eq!(code(world.propose(&no_undo)), "ERR_SCHEMA_ITEMS");
    let mut no_fix = good.clone();
    no_fix.contract.expected_fixes = vec![];
    assert_eq!(code(world.propose(&no_fix)), "ERR_CONTRACT_RULE");
    let mut below_zero = good.clone();
    below_zero.economics.trial_cost_tokens = Some(-1);
    assert_eq!(code(world.propose(&below_zero)), "ERR_SCHEMA_RANGE");
    let mut other_id = good.clone();
    other_id.economics.candidate_id = "cand-2".into();
    assert_eq!(code(world.propose(&other_id)), "ERR_NOT_FOUND");
    let mut twice = good.clone();
    twice.authors = vec![author("gemma"), author("gemma")];
    assert_eq!(code(world.propose(&twice)), "ERR_CONTRACT_RULE");
    assert!(world.page(&Filter::default(), 10, None).is_empty());
    world.propose(&good).unwrap();
}

#[test]
fn the_trial_has_to_be_the_one_that_was_admitted_for_this() {
    let world = world();
    let trial = world.trial("rule.greek", "evolution");
    assert_eq!(
        code(world.propose(&proposal("cand-1", "trial-nobody", "v2"))),
        "ERR_NOT_FOUND"
    );
    for change in [
        |new: &mut NewProposal| new.candidate.cluster_id = "case-2".into(),
        |new: &mut NewProposal| new.candidate.artifact_id = "rule.other".into(),
        |new: &mut NewProposal| {
            new.candidate.mode = Mode::OrganicGrowth;
            new.contract.mode = Mode::OrganicGrowth;
        },
    ] {
        let mut new = proposal("cand-1", &trial, "v2");
        change(&mut new);
        assert_eq!(code(world.propose(&new)), "ERR_CONTRACT_RULE");
    }
    world.propose(&proposal("cand-1", &trial, "v2")).unwrap();
    world.reject("cand-1", "slower").unwrap();
    // One trial gives one candidate, also after a rejection.
    assert_eq!(
        code(world.propose(&proposal("cand-2", &trial, "v3"))),
        "ERR_CONTRACT_RULE"
    );
    // Nobody works for a run that has ended.
    let late = world.trial("rule.greek", "evolution");
    let end = CancelRun {
        key: key("cmd-end"),
        run_id: RUN.into(),
        reason: "user_cancelled".into(),
        note: None,
    };
    runs::cancel(&world.ledger, &end).unwrap();
    assert_eq!(
        code(world.propose(&proposal("cand-3", &late, "v3"))),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn one_artifact_has_one_open_change() {
    let world = world();
    let (first, second) = (
        world.trial("rule.greek", "evolution"),
        world.trial("Rule.Greek", "evolution"),
    );
    world.propose(&proposal("cand-1", &first, "v2")).unwrap();
    // On the usual disk `Rule.Greek` is the same folder.
    let mut other = proposal("cand-2", &second, "v3");
    other.candidate.artifact_id = "Rule.Greek".into();
    let refusal = world.propose(&other).unwrap_err();
    assert_eq!(refusal.code(), "ERR_CANDIDATE_OPEN");
    assert!(refusal.to_string().contains("cand-1"), "{refusal}");
    let none = Evidence::default();
    candidates::move_to(&world.ledger, "cand-1", S::Evaluating, &none).unwrap();
    assert_eq!(code(world.propose(&other)), "ERR_CANDIDATE_OPEN");
    // Without a clear result it does not keep the place, and takes it back only when it is free.
    candidates::move_to(&world.ledger, "cand-1", S::Undecided, &none).unwrap();
    world.propose(&other).unwrap();
    let back = candidates::move_to(&world.ledger, "cand-1", S::Evaluating, &none);
    assert_eq!(code(back), "ERR_CONTRACT_RULE");
}

#[test]
fn a_rejected_change_is_known_again_with_its_reason() {
    let world = world();
    let next = || world.trial("rule.greek", "evolution");
    world.propose(&proposal("cand-1", &next(), "v2")).unwrap();
    for (reason, wanted) in [
        ("  \n", "ERR_CONTRACT_RULE"),
        (&"λ".repeat(1001), "ERR_CONTRACT_RULE"),
    ] {
        assert_eq!(code(world.reject("cand-1", reason)), wanted);
    }
    let rejected = world.reject("cand-1", "Χάνει την αλλαγή έργου").unwrap();
    assert_eq!(rejected.candidate.status, S::Rejected);
    assert_eq!(rejected.reason.as_deref(), Some("Χάνει την αλλαγή έργου"));
    assert_eq!(
        code(world.reject("cand-1", "again")),
        "ERR_INVALID_TRANSITION"
    );

    // Another reason and other words around it do not make another change of it.
    let mut again = proposal("cand-2", &next(), "v2");
    again.contract.weakness = "Something else".into();
    let refusal = world.propose(&again).unwrap_err();
    assert_eq!(refusal.code(), "ERR_CHANGE_KNOWN");
    assert!(refusal.to_string().contains("Χάνει την αλλαγή έργου"));
    again.change_key = hash_of("v3");
    world.propose(&again).unwrap();
    // The same content is another change in another artifact.
    let mut elsewhere = proposal("cand-3", &world.trial("rule.other", "evolution"), "v2");
    elsewhere.candidate.artifact_id = "rule.other".into();
    world.propose(&elsewhere).unwrap();
}

/// Whoever was asked for text in this run has written a part of it, as far as anybody can know.
#[test]
fn a_model_that_was_asked_is_named() {
    let world = world();
    world.ask_a_model(1, Some("qwen-3"));
    // The runs that will compare the versions are set aside without a model, and what was given back was never asked.
    world.ask_a_model(2, None);
    let unused = world.ask_a_model(3, Some("gemma"));
    let epoch = runs::get(&world.ledger, RUN).unwrap().lease_epoch;
    budget::refund(&world.ledger, &unused, epoch).unwrap();
    let trial = world.trial("rule.greek", "evolution");
    let mut new = proposal("cand-1", &trial, "v2");
    let refusal = world.propose(&new).unwrap_err();
    assert_eq!(refusal.code(), "ERR_CONTRACT_RULE");
    assert!(refusal.to_string().contains("qwen-3"), "{refusal}");
    new.authors = vec![author("qwen-3")];
    world.propose(&new).unwrap();
}

#[test]
fn the_newest_come_first_and_a_page_ends() {
    let world = world();
    for (at, id) in ["cand-b", "cand-c", "cand-a"].iter().enumerate() {
        let trial = world.trial("rule.greek", "evolution");
        world
            .propose(&proposal(id, &trial, &format!("v{at}")))
            .unwrap();
        if at < 2 {
            world.reject(id, "slower").unwrap();
        }
        // Two of them have the same time.
        world.clock.advance(if at == 0 { 0 } else { 1000 });
    }
    let all = Filter::default();
    assert_eq!(world.page(&all, 10, None), ["cand-a", "cand-c", "cand-b"]);
    let first = proposals::page(&world.ledger, &all, 2, None).unwrap();
    assert_eq!(first.next_cursor.as_deref(), Some("cand-c"));
    assert_eq!(world.page(&all, 2, Some("cand-c")), ["cand-b"]);
    let some = |filter: Filter| world.page(&filter, 10, None);
    assert_eq!(
        some(Filter {
            status: Some(S::Rejected),
            ..Filter::default()
        }),
        ["cand-c", "cand-b"]
    );
    assert_eq!(
        some(Filter {
            artifact_id: Some("RULE.greek".into()),
            ..Filter::default()
        })
        .len(),
        3
    );
    assert!(
        some(Filter {
            cluster_id: Some("case-9".into()),
            ..Filter::default()
        })
        .is_empty()
    );
    let unknown = proposals::page(&world.ledger, &all, 2, Some("cand-z"));
    assert_eq!(code(unknown), "ERR_NOT_FOUND");
}
