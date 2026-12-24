//! What the gate gets from the ledger and what it leaves there (plan §10.3, H11): every word is kept, a candidate moves by it, unseen
//! tasks are seen last, and the answer of the critic is looked up and never handed in.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::candidates::{proposal, trial};
use common::exams::{Work, ran, work};
use common::runs::{SESSION, submit_goal};
use common::{Home, fresh_clocked, hash_of, seed_session_on};
use harness_ledger::arena::{self, Allowance, NewExperiment, Split};
use harness_ledger::evolution::candidates::CandidateStatus as Status;
use harness_ledger::evolution::gate::{self, Known};
use harness_ledger::evolution::pages::{self, Filter};
use harness_ledger::evolution::proposals::{self, Proposal};
use harness_ledger::{FixedClock, Ledger, LedgerError};
use rusqlite::Transaction;
use serde_json::{Value, json};
use std::sync::Arc;

const ID: &str = "cand-1";
const TRIAL: &str = "plan-one";
const PLENTY: Allowance = Allowance {
    per_candidate: 1,
    per_batch: 40,
};

struct World {
    home: Home,
    ledger: Ledger,
    clock: Arc<FixedClock>,
}

/// A candidate that was just proposed, and an experiment that was registered for it.
fn world() -> World {
    let (home, ledger, clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit_goal(&ledger, "cmd-1", "goal").unwrap();
    let trial_id = trial(&ledger, "rule.greek", "evolution");
    ledger
        .write(|tx| proposals::propose_in(&ledger, tx, &proposal(ID, &trial_id, "v2")))
        .unwrap();
    let world = World {
        home,
        ledger,
        clock,
    };
    world.register(TRIAL);
    world
}

impl World {
    fn register(&self, name: &str) {
        let new = NewExperiment {
            experiment_id: name.into(),
            hypothesis: "Κρατά το έργο μετά τη σύμπτυξη".into(),
            primary_outcome: "tokens".into(),
            margin: 0.1,
            max_attempts: 100,
            stopping_rule: "every stage once".into(),
            scorer_sha256: hash_of("scorer"),
            registered_utc: self.ledger.now(),
            verdict: None,
        };
        arena::register(&self.ledger, &new).unwrap();
    }

    fn decide(&self, decision: &Value, is_last: bool) -> Result<Proposal, LedgerError> {
        self.ledger
            .write(|tx| gate::decide_in(&self.ledger, tx, decision, is_last))
    }

    fn look(&self, split: Split, batch: &str) -> Result<(), String> {
        let look = self.ledger.write(|tx| {
            let suite = hash_of(batch);
            gate::look_for_in(&self.ledger, tx, ID, TRIAL, split, &suite, PLENTY)
        });
        look.map(drop)
            .map_err(|error| format!("{}: {error}", error.code()))
    }

    fn ask(&self, new_is: &str, question: &str) -> Result<(), LedgerError> {
        self.ledger
            .write(|tx| gate::ask_critic_in(&self.ledger, tx, ID, TRIAL, new_is, question))
    }

    fn known(&self) -> Known {
        gate::known(&self.ledger, ID, TRIAL).unwrap()
    }

    /// The change as everybody reads it.
    fn kept(&self) -> Proposal {
        let page = pages::page(&self.ledger, &Filter::default(), 1, None).unwrap();
        page.items.into_iter().next().unwrap()
    }

    /// What stands in the file, also about a change that is over.
    fn verdict(&self) -> Option<String> {
        let connection = rusqlite::Connection::open(self.home.ledger_path()).unwrap();
        let sql = "SELECT verdict FROM experiments WHERE experiment_id = ?1";
        connection
            .query_row(sql, [TRIAL], |row| row.get(0))
            .unwrap()
    }

    fn raw(&self, sql: &str) {
        let connection = rusqlite::Connection::open(self.home.ledger_path()).unwrap();
        connection.execute(sql, []).unwrap();
    }
}

fn check(name: &str, state: &str, code: &str) -> Value {
    json!({"check": name, "state": state, "code": code, "text": format!("για το {name}"), "value": null, "needed": null})
}

/// What the gate says with these checks. The others have passed.
fn decision(word: &str, others: &[(&str, &str, &str)]) -> Value {
    let names = [
        "ring0",
        "base",
        "rights",
        "authors",
        "contracts",
        "negative",
        "registration",
        "runs",
        "regression",
        "benefit",
        "cost",
        "private",
        "sealed",
        "critic",
    ];
    let checks: Vec<Value> = names
        .iter()
        .map(|name| {
            let other = others.iter().find(|(other, _, _)| other == name);
            other.map_or_else(
                || check(name, "passed", "PASS"),
                |(name, state, code)| check(name, state, code),
            )
        })
        .collect();
    json!({
        "format": "gate_decision/1", "candidate_id": ID, "artifact_id": "rule.greek", "trust_ring": "ring_2a",
        "candidate_sha256": hash_of("v2"), "baseline_sha256": hash_of("v1"), "experiment_id": TRIAL,
        "decision": word, "decides": "owner", "checks": checks,
        "policy_sha256": hash_of("policy"), "evidence_sha256": hash_of("evidence"),
    })
}

const WAITS: [(&str, &str, &str); 3] = [
    ("private", "open", "DEFER_PRIVATE_MISSING"),
    ("sealed", "open", "DEFER_SEALED_MISSING"),
    ("critic", "open", "DEFER_CRITIC_MISSING"),
];

#[test]
fn an_accept_stays_with_its_evidence_and_is_no_way_into_use() {
    let world = world();
    let waits = world.decide(&decision("defer", &WAITS), false).unwrap();
    assert_eq!(waits.candidate.status, Status::Evaluating);
    assert_eq!((waits.reason, waits.candidate.critic_verdict), (None, None));
    assert_eq!(world.verdict(), None, "nobody has decided yet");

    let accept = decision("accept", &[]);
    let kept = world.decide(&accept, true).unwrap().candidate;
    assert_eq!(
        kept.status,
        Status::Evaluating,
        "shadow and canary come first"
    );
    assert_eq!(kept.critic_verdict.as_deref(), Some("approve"));
    let receipt = harness_protocol::canonical::canonical_sha256(&accept);
    assert_eq!(kept.eval_receipt_sha256, Some(receipt));
    assert_eq!(world.verdict().as_deref(), Some("better"));
    assert_eq!(gate::latest(&world.ledger, ID).unwrap(), Some(accept));
}

#[test]
fn a_reject_ends_the_change_only_when_it_is_about_the_change() {
    for (check, code, status, verdict) in [
        (
            "regression",
            "REJECT_PROTECTED_CASE",
            Status::Rejected,
            "worse",
        ),
        (
            "private",
            "REJECT_NO_GAIN_UNSEEN",
            Status::Rejected,
            "worse",
        ),
        ("critic", "REJECT_CRITIC", Status::Rejected, "undecided"),
        ("ring0", "REJECT_RING0", Status::Rejected, "undecided"),
        // A new harness, a lost file or another live version is not the doing of the change, so it is no failed change of its model.
        (
            "runs",
            "REJECT_SCORER_CHANGED",
            Status::Undecided,
            "undecided",
        ),
        (
            "private",
            "REJECT_LOOK_NOT_COUNTED",
            Status::Undecided,
            "undecided",
        ),
        ("base", "REJECT_STALE_BASE", Status::Undecided, "undecided"),
    ] {
        let world = world();
        let ended = world
            .decide(&decision("reject", &[(check, "failed", code)]), false)
            .unwrap();
        assert_eq!(ended.candidate.status, status, "{code}");
        assert_eq!(ended.reason, Some(format!("{code}: για το {check}")));
        assert_eq!(world.verdict().as_deref(), Some(verdict), "{code}");
        // A second try is there when the world has changed, and never because a run is damaged or was kept back.
        let is_the_world = ["REJECT_SCORER_CHANGED", "REJECT_STALE_BASE"].contains(&code);
        assert_eq!(ended.is_untried, is_the_world, "{code}");
    }
    // Two faults, and one of them is about the change.
    let changed = world();
    let both = [
        ("runs", "failed", "REJECT_NO_WALL"),
        ("rights", "failed", "REJECT_MORE_RIGHTS"),
    ];
    let ended = changed.decide(&decision("reject", &both), false).unwrap();
    assert_eq!(ended.candidate.status, Status::Rejected);
    // A damaged run takes the second try away that another live version would give.
    let world = world();
    let damaged = [
        ("base", "failed", "REJECT_STALE_BASE"),
        ("runs", "failed", "REJECT_EVIDENCE_CHANGED"),
    ];
    let ended = world.decide(&decision("reject", &damaged), false).unwrap();
    assert_eq!(
        (ended.candidate.status, ended.is_untried),
        (Status::Undecided, false)
    );
    // It is over: the gate says nothing more about it.
    let world = changed;
    let again = world.decide(&decision("accept", &[]), true).unwrap_err();
    assert_eq!(again.code(), "ERR_INVALID_TRANSITION");
    let known = gate::known(&world.ledger, ID, TRIAL).unwrap_err();
    assert_eq!(known.code(), "ERR_INVALID_TRANSITION");
}

#[test]
fn not_enough_evidence_is_undecided_and_never_a_pass() {
    let world = world();
    let few = decision("defer", &[("regression", "open", "DEFER_SAMPLE_TOO_SMALL")]);
    let ended = world.decide(&few, true).unwrap();
    assert_eq!(ended.candidate.status, Status::Undecided);
    assert_eq!(
        ended.reason.as_deref(),
        Some("DEFER_SAMPLE_TOO_SMALL: για το regression")
    );
    assert_eq!(world.verdict().as_deref(), Some("undecided"));
    // More runs later can still decide it.
    let kept = world.decide(&decision("accept", &[]), true).unwrap();
    assert_eq!(
        (kept.candidate.status, kept.reason),
        (Status::Evaluating, None)
    );
    assert_eq!(world.verdict().as_deref(), Some("better"));
}

#[test]
fn after_the_last_word_of_the_gate_a_change_is_not_untried() {
    let late = |world: &World| {
        let work = |tx: &Transaction<'_>| proposals::lapse_in(&world.ledger, tx, ID, "late");
        world.ledger.write(work)
    };
    // A first word that leaves something open is not the last one.
    let world = world();
    let few = decision("defer", &[("regression", "open", "DEFER_SAMPLE_TOO_SMALL")]);
    world.decide(&few, false).unwrap();
    assert_eq!(late(&world).unwrap().status, Status::Undecided);
    assert!(world.kept().is_untried);
    // Whoever judges it again after all has tried it.
    let judged = world.decide(&few, true).unwrap();
    assert_eq!(
        (judged.candidate.status, judged.is_untried),
        (Status::Undecided, false)
    );
    assert_eq!(late(&world).unwrap_err().code(), "ERR_INVALID_TRANSITION");
    // So the same change is known, although nobody has said no to it.
    world.clock.advance(25 * 60 * 60 * 1000);
    let trial_id = trial(&world.ledger, "rule.greek", "evolution");
    let again = proposal("cand-2", &trial_id, "v2");
    let refusal = world
        .ledger
        .write(|tx| proposals::propose_in(&world.ledger, tx, &again))
        .unwrap_err();
    assert_eq!(refusal.code(), "ERR_CHANGE_KNOWN");
    world.decide(&decision("accept", &[]), true).unwrap();
    assert_eq!(late(&world).unwrap_err().code(), "ERR_CONTRACT_RULE");
}

#[test]
fn an_undecided_change_does_not_come_back_beside_an_open_one() {
    let world = world();
    world
        .decide(
            &decision("defer", &[("cost", "open", "DEFER_COST_UNCLEAR")]),
            true,
        )
        .unwrap();
    world.clock.advance(25 * 60 * 60 * 1000);
    let trial_id = trial(&world.ledger, "rule.greek", "evolution");
    world
        .ledger
        .write(|tx| proposals::propose_in(&world.ledger, tx, &proposal("cand-2", &trial_id, "v3")))
        .unwrap();
    let again = world.decide(&decision("accept", &[]), true).unwrap_err();
    assert_eq!(again.code(), "ERR_CANDIDATE_OPEN");
    assert!(again.to_string().contains("cand-2"), "{again}");
}

#[test]
fn a_decision_about_another_version_or_with_another_form_is_refused() {
    let world = world();
    for (name, value, code) in [
        ("candidate_sha256", json!(hash_of("v3")), "ERR_STALE_BASE"),
        ("baseline_sha256", json!(hash_of("v0")), "ERR_STALE_BASE"),
        ("baseline_sha256", Value::Null, "ERR_STALE_BASE"),
        ("artifact_id", json!("rule.other"), "ERR_STALE_BASE"),
        ("candidate_id", json!("cand-9"), "ERR_NOT_FOUND"),
        ("decision", json!("undecided"), "ERR_SCHEMA_ENUM"),
        ("checks", json!([]), "ERR_SCHEMA_ITEMS"),
    ] {
        let mut wrong = decision("accept", &[]);
        wrong[name] = value;
        assert_eq!(
            world.decide(&wrong, true).unwrap_err().code(),
            code,
            "{name}"
        );
    }
    assert_eq!(gate::latest(&world.ledger, ID).unwrap(), None);
    assert_eq!(world.known().proposal.candidate.status, Status::Staged);
}

#[test]
fn a_wrong_bit_in_a_decision_makes_no_pass() {
    let world = world();
    world.decide(&decision("defer", &WAITS), false).unwrap();
    world.raw("UPDATE gate_decisions SET decision_json = replace(decision_json, '\"defer\"', '\"accept\"')");
    let error = gate::latest(&world.ledger, ID).unwrap_err();
    assert!(matches!(error, LedgerError::Corrupt(_)), "{error}");
}

#[test]
fn unseen_tasks_come_after_everything_that_is_cheaper() {
    let (private, sealed) = (Split::PrivateValidation, Split::SealedConfirmation);
    let world = world();
    assert!(
        world
            .look(private, "p")
            .unwrap_err()
            .contains("ERR_LOOK_TOO_EARLY")
    );
    // The open tasks are not at their end.
    let mut begun = WAITS.to_vec();
    begun.push(("benefit", "open", "DEFER_RUNS_MISSING"));
    world.decide(&decision("defer", &begun), false).unwrap();
    let early = world.look(private, "p").unwrap_err();
    assert!(early.contains("benefit has not passed"), "{early}");

    world.decide(&decision("defer", &WAITS), false).unwrap();
    let early = world.look(sealed, "s").unwrap_err();
    assert!(early.contains("private has not passed"), "{early}");
    world.look(private, "p").unwrap();
    assert!(
        world
            .look(private, "q")
            .unwrap_err()
            .contains("ERR_BUDGET_EXHAUSTED")
    );

    // The critic is cheaper than the last look.
    world
        .decide(&decision("defer", &WAITS[1..]), false)
        .unwrap();
    let early = world.look(sealed, "s").unwrap_err();
    assert!(early.contains("critic has not passed"), "{early}");
    let to_owner = [WAITS[1], ("critic", "open", "DEFER_OWNER_REVIEW")];
    world.decide(&decision("defer", &to_owner), false).unwrap();
    world.look(sealed, "s").unwrap();

    let known = world.known();
    let seen: Vec<_> = known.looks.iter().map(|look| look.split).collect();
    assert_eq!(seen, [private, sealed]);
    assert!(
        known
            .looks
            .iter()
            .all(|look| look.candidate_sha256 == hash_of("v2"))
    );
}

#[test]
fn a_word_about_another_trial_opens_no_unseen_tasks() {
    let world = world();
    world.register("plan-two");
    let mut other = decision("defer", &WAITS);
    other["experiment_id"] = json!("plan-two");
    world.decide(&other, false).unwrap();
    let early = world.look(Split::PrivateValidation, "p").unwrap_err();
    assert!(early.contains("ERR_LOOK_TOO_EARLY"), "{early}");
}

#[test]
fn the_critic_is_asked_once_and_its_first_whole_answer_counts() {
    let world = world();
    let question = "Κοίτα το A και το B";
    ran(
        &world.ledger,
        &Work {
            goal: question.into(),
            ..work("too-early")
        },
    );
    world.ask("B", question).unwrap();
    // The same again is the same question. Another letter or another text is not.
    world.ask("B", question).unwrap();
    for (letter, text) in [("A", question), ("B", "something else")] {
        let error = world.ask(letter, text).unwrap_err();
        assert_eq!(error.code(), "ERR_COMMAND_CONFLICT");
    }
    assert_eq!(world.known().answered, None, "an older run answers nothing");

    ran(
        &world.ledger,
        &Work {
            goal: "another task".into(),
            ..work("another")
        },
    );
    ran(
        &world.ledger,
        &Work {
            goal: question.into(),
            end: None,
            answers: vec![],
            ..work("works")
        },
    );
    let waits = world.known().answered.unwrap();
    assert_eq!((waits.run_id.as_str(), waits.has_ended), ("works", false));
    // One that broke off has said nothing, and the next one may answer.
    ran(
        &world.ledger,
        &Work {
            goal: question.into(),
            end: Some("failed"),
            ..work("broken")
        },
    );
    assert_eq!(world.known().answered.unwrap().run_id, "broken");
    ran(
        &world.ledger,
        &Work {
            goal: question.into(),
            answers: vec![2, 0],
            ..work("first")
        },
    );
    ran(
        &world.ledger,
        &Work {
            goal: question.into(),
            ..work("second")
        },
    );
    let known = world.known();
    let answered = known.answered.unwrap();
    assert_eq!(
        answered.run_id, "first",
        "nobody asks until an answer pleases them"
    );
    assert!(answered.has_ended);
    assert_eq!(answered.last_answer, ["evidence://answer-1"]);
    let model = (
        answered.provider_id.as_str(),
        answered.model_id.as_str(),
        answered.version.as_deref(),
        answered.quantization.as_deref(),
    );
    assert_eq!(model, ("local", "qwen:27b", Some("rev-1"), Some("Q4")));
    assert_eq!(known.asked.unwrap().new_is, "B");
}

#[test]
fn a_critic_that_was_two_models_is_none_of_them() {
    let world = world();
    world.ask("A", "q").unwrap();
    let setups = vec![(json!("rev-1"), json!("Q4")), (json!("rev-2"), json!("Q4"))];
    ran(
        &world.ledger,
        &Work {
            goal: "q".into(),
            setups,
            ..work("mixed")
        },
    );
    assert_eq!(world.known().answered.unwrap().version, None);
}
