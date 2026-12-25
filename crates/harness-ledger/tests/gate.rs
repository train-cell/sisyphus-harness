//! What the gate gets from the ledger and what it leaves there (plan §10.3, H11): every word is kept, a candidate moves by it, unseen
//! tasks are seen last, and the answer of the critic is looked up and never handed in.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::candidates::{proposal, trial};
use common::exams::{Work, ran, work};
use common::runs::{SESSION, submit_goal};
use common::{Home, fresh_clocked, hash_of, seed_session_on};
use harness_ledger::arena::{self, Allowance, NewArenaRun, NewExperiment, NewResult, Split};
use harness_ledger::evolution::candidates::CandidateStatus as Status;
use harness_ledger::evolution::gate::{self, Known};
use harness_ledger::evolution::pages::{self, Filter};
use harness_ledger::evolution::proposals::{self, Proposal};
use harness_ledger::{FixedClock, Ledger, LedgerError};
use harness_protocol::canonical::canonical_sha256;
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

/// A candidate that was just proposed, and the one experiment that was registered for it.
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
    world.register(TRIAL, Some(ID)).unwrap();
    world
}

impl World {
    fn register(&self, name: &str, whose: Option<&str>) -> Result<NewExperiment, LedgerError> {
        self.register_at(name, whose, &self.ledger.now())
    }

    /// Whoever registers says when it was.
    fn register_at(
        &self,
        name: &str,
        whose: Option<&str>,
        said: &str,
    ) -> Result<NewExperiment, LedgerError> {
        let new = NewExperiment {
            experiment_id: name.into(),
            candidate_id: whose.map(str::to_owned),
            hypothesis: "Κρατά το έργο μετά τη σύμπτυξη".into(),
            primary_outcome: "tokens".into(),
            margin: 0.1,
            max_attempts: 100,
            stopping_rule: "every stage once".into(),
            scorer_sha256: hash_of("scorer"),
            registered_utc: said.into(),
            verdict: None,
        };
        arena::register(&self.ledger, &new)
    }

    /// One arm of a run of the trial, that has begun at this time by the clock of its runner.
    fn run(&self, name: &str, started: &str) -> Result<NewArenaRun, LedgerError> {
        self.run_for(name, "candidate", started)
    }

    fn run_for(
        &self,
        name: &str,
        purpose: &str,
        started: &str,
    ) -> Result<NewArenaRun, LedgerError> {
        let new = NewArenaRun {
            arena_run_id: name.into(),
            experiment_id: Some(TRIAL.into()),
            purpose: purpose.into(),
            arm: "candidate 1".into(),
            model_id: "model-one".into(),
            suite_id: "suite-one".into(),
            suite_sha256: hash_of("suite"),
            settings: json!({}),
            cache_state: "unknown".into(),
            started_utc: started.into(),
            finished_utc: None,
            attempts: vec![],
            report: None,
        };
        arena::record_run(&self.ledger, &new)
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

    /// Its trial is over because of the time, or because the harness is another one.
    fn lapses(&self) -> Result<Status, LedgerError> {
        let work = |tx: &Transaction<'_>| proposals::lapse_in(&self.ledger, tx, ID, "late");
        self.ledger.write(work).map(|ended| ended.status)
    }

    /// The same change under another name, more than a day later.
    fn comes_again(&self) -> Result<Proposal, LedgerError> {
        self.clock.advance(25 * 60 * 60 * 1000);
        let trial_id = trial(&self.ledger, "rule.greek", "evolution");
        let again = proposal("cand-2", &trial_id, "v2");
        self.ledger
            .write(|tx| proposals::propose_in(&self.ledger, tx, &again))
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

/// What is open when everything has passed that is cheaper than unseen tasks.
const WAITS: [(&str, &str, &str); 2] = [
    ("private", "open", "DEFER_PRIVATE_MISSING"),
    ("sealed", "open", "DEFER_SEALED_MISSING"),
];

#[test]
fn an_accept_stays_with_its_evidence_and_is_no_way_into_use() {
    let world = world();
    let mut open = WAITS.to_vec();
    open.push(("critic", "open", "DEFER_CRITIC_MISSING"));
    let waits = world.decide(&decision("defer", &open), false).unwrap();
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
    // A first word that leaves something open is not the last one.
    let world = world();
    let few = decision("defer", &[("regression", "open", "DEFER_SAMPLE_TOO_SMALL")]);
    world.decide(&few, false).unwrap();
    assert_eq!(world.lapses().unwrap(), Status::Undecided);
    assert!(world.kept().is_untried);
    // Whoever judges it again after all has tried it.
    let judged = world.decide(&few, true).unwrap();
    assert_eq!(
        (judged.candidate.status, judged.is_untried),
        (Status::Undecided, false)
    );
    assert_eq!(world.lapses().unwrap_err().code(), "ERR_INVALID_TRANSITION");
    // So the same change is known, although nobody has said no to it.
    assert_eq!(world.comes_again().unwrap_err().code(), "ERR_CHANGE_KNOWN");
    world.decide(&decision("accept", &[]), true).unwrap();
    assert_eq!(world.lapses().unwrap_err().code(), "ERR_CONTRACT_RULE");
}

#[test]
fn a_candidate_has_one_trial_for_good() {
    let world = world();
    let refused = world.register("plan-two", Some(ID)).unwrap_err();
    assert_eq!(refused.code(), "ERR_TRIAL_KNOWN");
    let text = refused.to_string();
    assert!(text.contains(ID) && text.contains(TRIAL), "{text}");
    assert_eq!(
        world.known().registration.unwrap().candidate_id.as_deref(),
        Some(ID)
    );
    // Also when nobody has decided anything, and also after an undecided end.
    let few = decision("defer", &[("cost", "open", "DEFER_COST_UNCLEAR")]);
    world.decide(&few, true).unwrap();
    let refused = world.register("plan-two", Some(ID)).unwrap_err();
    assert_eq!(refused.code(), "ERR_TRIAL_KNOWN");
    // An experiment of the arena belongs to no change, and there can be many. A change that nobody has proposed has none.
    world.register("plain-1", None).unwrap();
    world.register("plain-2", None).unwrap();
    let nobody = world.register("plan-three", Some("cand-9")).unwrap_err();
    assert_eq!(nobody.code(), "ERR_NOT_FOUND");
    // Nor one that is over.
    world
        .decide(
            &decision("reject", &[("ring0", "failed", "REJECT_RING0")]),
            true,
        )
        .unwrap();
    let over = world.register("plan-four", Some(ID)).unwrap_err();
    assert_eq!(over.code(), "ERR_INVALID_TRANSITION");
}

#[test]
fn a_change_whose_new_version_has_run_does_not_get_a_second_try_because_of_the_time() {
    // What is usual shows only the old version.
    let usual = world();
    usual
        .run_for("usual", "baseline", &usual.ledger.now())
        .unwrap();
    assert_eq!(usual.lapses().unwrap(), Status::Undecided);
    assert!(usual.kept().is_untried);
    usual.comes_again().unwrap();

    // Whoever has seen the numbers of the new version could wait until they are better by chance.
    let begun = world();
    begun.run("compared", &begun.ledger.now()).unwrap();
    assert_eq!(begun.lapses().unwrap(), Status::Undecided);
    assert!(!begun.kept().is_untried);
    assert_eq!(begun.comes_again().unwrap_err().code(), "ERR_CHANGE_KNOWN");
}

#[test]
fn another_world_gives_a_second_try_only_before_the_new_version_has_run() {
    for (check, code) in [
        ("critic", "REJECT_ABILITY_LEVEL"),
        ("runs", "REJECT_NO_WALL"),
        ("runs", "REJECT_SCORER_CHANGED"),
        ("base", "REJECT_STALE_BASE"),
    ] {
        let changed = decision("reject", &[(check, "failed", code)]);
        // Only the old version has run, so nobody knows anything about the change.
        let before = world();
        before
            .run_for("usual", "baseline", &before.ledger.now())
            .unwrap();
        assert!(before.decide(&changed, true).unwrap().is_untried, "{code}");
        assert!(before.register("plan-two", Some(ID)).is_err(), "{code}");
        before.comes_again().unwrap();

        // Whoever has seen numbers that prove nothing could change the judge and draw again, until they are good by chance.
        for has_a_word in [false, true] {
            let after = world();
            after.run("compared", &after.ledger.now()).unwrap();
            if has_a_word {
                let few = decision("defer", &[("regression", "open", "DEFER_UNDECIDED")]);
                after.decide(&few, true).unwrap();
            }
            let ended = after.decide(&changed, true).unwrap();
            assert_eq!(
                (ended.candidate.status, ended.is_untried),
                (Status::Undecided, false),
                "{code}"
            );
            let again = after.comes_again().unwrap_err();
            assert_eq!(again.code(), "ERR_CHANGE_KNOWN", "{code}");
            let second = after.register("plan-two", Some(ID)).unwrap_err();
            assert_eq!(second.code(), "ERR_TRIAL_KNOWN", "{code}");
        }
    }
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

    world
        .decide(&decision("defer", &WAITS[1..]), false)
        .unwrap();
    world.look(sealed, "s").unwrap();

    let known = world.known();
    let seen: Vec<_> = known.looks.iter().map(|known| known.look.split).collect();
    assert_eq!(seen, [private, sealed]);
    assert!(
        known
            .looks
            .iter()
            .all(|known| known.look.candidate_sha256 == hash_of("v2"))
    );
}

#[test]
fn no_look_is_used_up_while_something_cheaper_waits() {
    let world = world();
    for (check, code) in [
        ("critic", "DEFER_CRITIC_MISSING"),
        ("critic", "DEFER_CRITIC_UNCLEAR"),
        // Nobody who is able enough has read it.
        ("critic", "DEFER_OWNER_REVIEW"),
        ("contracts", "DEFER_CONFORMANCE_MISSING"),
        ("negative", "DEFER_FEW_NEGATIVE_TESTS"),
    ] {
        let mut waits = WAITS.to_vec();
        waits.push((check, "open", code));
        world.decide(&decision("defer", &waits), false).unwrap();
        for split in [Split::PrivateValidation, Split::SealedConfirmation] {
            let early = world.look(split, "p").unwrap_err();
            assert!(
                early.contains(&format!("{check} has not passed: {code}"))
                    || early.contains("private has not passed"),
                "{early}"
            );
        }
    }
    assert_eq!(world.known().looks, []);
    // What a new part asks for is said to the owner at the end, and no more evidence answers it.
    let mut asks = WAITS.to_vec();
    asks.push(("rights", "open", "DEFER_OWNER_REVIEW"));
    world.decide(&decision("defer", &asks), false).unwrap();
    world.look(Split::PrivateValidation, "p").unwrap();
    world.decide(&decision("defer", &asks[1..]), false).unwrap();
    world.look(Split::SealedConfirmation, "s").unwrap();
}

#[test]
fn runs_that_nobody_could_read_end_nothing() {
    let world = world();
    let busy = decision("defer", &[("runs", "open", "DEFER_NOT_READABLE_NOW")]);
    let kept = world.decide(&busy, true).unwrap();
    assert_eq!(
        (kept.candidate.status, kept.reason),
        (Status::Evaluating, None)
    );
    assert_eq!(world.verdict(), None);
}

#[test]
fn the_ledger_says_when_something_was_told_and_not_the_one_who_tells_it() {
    let world = world();
    let registered = world.ledger.now();
    // Somebody who has made their runs already names a time before them.
    for said in ["2020-01-01T00:00:00Z", "2030-01-01T00:00:00Z"] {
        let name = format!("plan-of-{}", &said[..4]);
        let kept = world.register_at(&name, None, said).unwrap();
        assert_eq!(kept.registered_utc, registered);
    }
    let known = world.known().registration.unwrap();
    assert_eq!(known.registered_utc, registered);

    // A clock beside this one may go a few seconds behind it. A run from before is another thing.
    world.clock.advance(-6_000);
    let before = world.ledger.now();
    world.clock.advance(2_000);
    let beside = world.ledger.now();
    world.clock.advance(64_000);
    let early = world.run("from-before", &before).unwrap_err();
    assert_eq!(early.code(), "ERR_CONTRACT_RULE");
    world.run("beside", &beside).unwrap();
    let runs = world.known().runs;
    assert_eq!(runs.len(), 1);
    assert_eq!(
        runs[0].told_utc.as_deref(),
        Some("2026-12-23T18:01:00.000Z")
    );

    world.clock.advance(60_000);
    world.decide(&decision("defer", &WAITS), false).unwrap();
    world.look(Split::PrivateValidation, "p").unwrap();
    let looks = world.known().looks;
    assert_eq!(looks[0].asked_utc, "2026-12-23T18:02:00.000Z");
}

#[test]
fn the_ledger_keeps_every_attempt_that_it_was_told_of() {
    let world = world();
    world.run("one", &world.ledger.now()).unwrap();
    let told = || {
        let run = world.known().runs.remove(0);
        (run.results, run.results_sha256)
    };
    assert_eq!(told(), (0, canonical_sha256(&json!([]))));
    // Nothing is known of this one but its outcome. A member that nobody has named stays out, and what is unknown is null.
    let first = json!({
        "task_id": "task-1", "repetition": 0, "attempt": 1, "outcome": "crashed", "isolation": null, "turns": null,
        "tool_errors": null, "wall_ms": null, "evidence_sha256": hash_of("one"),
        "usage": {"input_uncached_tokens": null, "input_cached_tokens": null, "output_tokens": null, "cost_usd": null},
    });
    let second = json!({
        "task_id": "task-1", "repetition": 0, "attempt": 2, "outcome": "solved", "isolation": "macos-sandbox-exec", "turns": 3,
        "tool_errors": 1, "wall_ms": 1200, "evidence_sha256": hash_of("two"),
        "usage": {
            "input_uncached_tokens": 1000, "input_cached_tokens": 20, "cache_write_tokens": 4, "output_tokens": 30,
            "reasoning_tokens": 2, "cost_usd": 0.1, "cost_source": "dated_price_table",
        },
    });
    let tell = |result: &Value| {
        let result: NewResult = serde_json::from_value(result.clone()).unwrap();
        arena::record_result(&world.ledger, "one", &result).map(drop)
    };
    tell(&second).unwrap();
    tell(&first).unwrap();
    let both = (2, canonical_sha256(&json!([first, second])));
    assert_eq!(told(), both, "in the order of their numbers");
    // Whoever makes the attempts once more has other results, and the first ones stay.
    let mut again = second;
    again["outcome"] = json!("failed");
    assert_eq!(tell(&again).unwrap_err().code(), "ERR_COMMAND_CONFLICT");
    assert_eq!(told(), both);
}

#[test]
fn a_word_about_another_trial_opens_no_unseen_tasks() {
    let world = world();
    world.register("plan-two", None).unwrap();
    let mut other = decision("defer", &WAITS);
    other["experiment_id"] = json!("plan-two");
    world.decide(&other, false).unwrap();
    let early = world.look(Split::PrivateValidation, "p").unwrap_err();
    assert!(early.contains("ERR_LOOK_TOO_EARLY"), "{early}");
}

#[test]
fn the_critic_has_one_question_and_every_answer_is_there() {
    let world = world();
    let question = "Κοίτα το A και το B";
    let answers = |run: &str, goal: &str, end: Option<&'static str>, answers: Vec<u32>| {
        let run = Work {
            goal: goal.into(),
            end,
            answers,
            ..work(run)
        };
        ran(&world.ledger, &run);
    };
    let states = || -> Vec<(String, bool, bool)> {
        let found = world.known().answers.into_iter();
        found
            .map(|one| (one.run_id, one.has_ended, one.is_whole))
            .collect()
    };
    let one = |run: &str, has_ended, is_whole| (run.to_owned(), has_ended, is_whole);
    answers("too-early", question, Some("succeeded"), vec![0]);
    world.ask("B", question).unwrap();
    // The same again is the same question. Another letter or another text is not.
    world.ask("B", question).unwrap();
    for (letter, text) in [("A", question), ("B", "something else")] {
        let error = world.ask(letter, text).unwrap_err();
        assert_eq!(error.code(), "ERR_COMMAND_CONFLICT");
    }
    assert_eq!(states(), [], "an older run answers nothing");

    answers("another", "another task", Some("succeeded"), vec![0]);
    answers("works", question, None, vec![0]);
    answers("broken", question, Some("failed"), vec![0]);
    answers("whole", question, Some("succeeded"), vec![2, 0]);
    let wanted = [
        one("works", false, false),
        one("broken", true, false),
        one("whole", true, true),
    ];
    assert_eq!(
        states(),
        wanted,
        "nobody can leave out an answer that does not please them"
    );
    let known = world.known();
    let whole = known.answers.last().unwrap();
    assert_eq!(whole.last_answer, ["evidence://answer-1"]);
    let model = (
        whole.provider_id.as_str(),
        whole.model_id.as_str(),
        whole.version.as_deref(),
        whole.quantization.as_deref(),
    );
    assert_eq!(model, ("local", "qwen:27b", Some("rev-1"), Some("Q4")));
    for answer in &known.answers {
        assert_eq!(
            (answer.new_is.as_str(), answer.is_of_this_trial),
            ("B", true)
        );
    }
}

#[test]
fn an_answer_belongs_to_the_version_and_not_to_the_trial() {
    let world = world();
    world.ask("B", "the first question").unwrap();
    let first = Work {
        goal: "the first question".into(),
        ..work("first")
    };
    ran(&world.ledger, &first);
    // The harness is another one by now, so the same version gets another trial.
    let stale = [("base", "failed", "REJECT_STALE_BASE")];
    world.decide(&decision("reject", &stale), false).unwrap();
    world.comes_again().unwrap();
    world.register("plan-two", Some("cand-2")).unwrap();
    let ask = |tx: &Transaction<'_>| {
        gate::ask_critic_in(
            &world.ledger,
            tx,
            "cand-2",
            "plan-two",
            "A",
            "the second question",
        )
    };
    // Whoever can guess the next question has an answer to it before anybody has asked.
    let guessed = Work {
        goal: "the second question".into(),
        ..work("guessed")
    };
    ran(&world.ledger, &guessed);
    world.ledger.write(ask).unwrap();
    let second = Work {
        goal: "the second question".into(),
        ..work("second")
    };
    ran(&world.ledger, &second);
    let known = gate::known(&world.ledger, "cand-2", "plan-two").unwrap();
    let found: Vec<_> = known
        .answers
        .iter()
        .map(|one| {
            (
                one.run_id.as_str(),
                one.new_is.as_str(),
                one.is_of_this_trial,
            )
        })
        .collect();
    assert_eq!(found, [("first", "B", false), ("second", "A", true)]);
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
    assert_eq!(world.known().answers[0].version, None);
}
