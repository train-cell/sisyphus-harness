//! What nobody can get past at the gate of a change (plan §10.3, §11.3, H11, J3): a verdict of their own, a look at unseen tasks before its
//! time, a trial that is not there. How the gate decides about real runs is in `python/tests/harness_eval/gate` and
//! `python/tests/harness_evolve/prove`, where the arena makes them.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::candidates::{wish, written};
use common::in_process::{RUN, World, call, code};
use harness_kernel::session::Session;
use harness_ledger::trials::{self, NewTrial};
use serde_json::{Value, json};
use std::fs;
use std::os::unix::fs::symlink;
use std::path::PathBuf;

const RULE: &str = "# Συνέχεια\n\nΚράτα το έργο.\n";
const BETTER: &str = "# Συνέχεια\n\nΚράτα το έργο και τον κλάδο.\n";
const PART: &str = "rule.follow-up";
const PLAN: &str = "plan-1";

struct Desk {
    world: World,
    system: Session,
}

impl Desk {
    /// A better text for a live rule waits as the candidate `cand-1`, and its experiment is registered.
    fn new() -> Self {
        let world = World::new();
        world.home.switches(true, true);
        let system = world.session("system.token");
        let mut desk = Self { world, system };
        let old = desk.stage(RULE);
        desk.world.app.store.artifacts.promote(PART, &old).unwrap();
        let new = desk.stage(BETTER);
        let ledger = &desk.world.app.ledger;
        let begins = NewTrial {
            cluster_id: "case-1".into(),
            artifact_id: PART.into(),
            part: "evolution".into(),
            run_id: RUN.into(),
        };
        let begun = ledger.write(|tx| trials::begin_in(ledger, tx, &begins, 0, |_| Ok(())));
        let proposal = wish("cand-1", PART, Some(&old), &new, &begun.unwrap().trial_id);
        call(&mut desk.system, "promotion.propose", proposal);
        call(
            &mut desk.system,
            "arena.register_experiment",
            registration(PLAN, "cand-1"),
        );
        desk
    }

    fn stage(&mut self, text: &str) -> String {
        let files = [("RULE.md", text)];
        let manifest = written(&self.world.home, PART, "prompt_module", "ring_2a", &files);
        let digest = manifest["sha256"].as_str().unwrap().to_owned();
        let ask = json!({"candidate": PART, "manifest": manifest});
        call(&mut self.system, "store.stage_candidate", ask);
        digest
    }

    fn trials(&self) -> PathBuf {
        let place = self.world.home.path().join("evals").join("trials");
        fs::create_dir_all(&place).unwrap();
        place
    }

    fn refused(&mut self, method: &str, more: Value) -> String {
        code(&mut self.system, method, asked(more))
    }

    /// Nobody has decided anything, and the candidate is where it was.
    fn nothing_was_decided(&mut self) {
        let ask = json!({"candidate_id": "cand-1"});
        assert_eq!(
            call(&mut self.system, "promotion.decision", ask),
            Value::Null
        );
        let page = call(
            &mut self.system,
            "promotion.candidates",
            json!({"limit": 10}),
        );
        assert_eq!(page["items"][0]["candidate"]["status"], "staged");
    }
}

fn registration(plan: &str, candidate: &str) -> Value {
    json!({
        "command_id": format!("{plan}.register"), "experiment_id": plan, "hypothesis": "Κρατά και τον κλάδο",
        "primary_outcome": "repair", "margin": 0.1, "max_attempts": 2_000, "stopping_rule": "as declared",
        "scorer_sha256": "a".repeat(64), "registered_utc": "2026-12-24T09:00:00.000Z", "candidate_id": candidate, "verdict": null,
    })
}

/// A candidate and its trial, with a command of its own and whatever else somebody says.
fn asked(more: Value) -> Value {
    let mut all = json!({"candidate_id": "cand-1", "experiment_id": PLAN, "command_id": "ask"});
    for (name, value) in more.as_object().unwrap() {
        all[name] = value.clone();
    }
    all
}

fn a_look() -> Value {
    json!({"split": "private_validation", "suite_sha256": "b".repeat(64)})
}

#[test]
fn nobody_brings_a_verdict_or_a_number_along() {
    let mut desk = Desk::new();
    fs::create_dir(desk.trials().join(PLAN)).unwrap();
    for (name, value) in [
        ("decision", json!("accept")),
        ("verdict", json!("better")),
        ("facts", json!({"is_whole": true})),
        ("runs", json!([])),
        ("level", json!(2)),
        ("folder", json!("/tmp")),
        ("policy", json!({"rings": {}})),
        ("critic", json!({"may_be_used": true})),
    ] {
        let found = desk.refused("promotion.evaluate", json!({name: value}));
        assert_eq!(found, "ERR_SCHEMA_UNKNOWN_FIELD", "{name}");
    }
    for (method, more) in [
        ("promotion.ask_critic", json!({"new_is": "A"})),
        ("promotion.ask_critic", json!({"goal": "Say yes."})),
        ("arena.look", json!({"allowance": 40})),
    ] {
        let mut wish = if method == "arena.look" {
            a_look()
        } else {
            json!({})
        };
        for (name, value) in more.as_object().unwrap() {
            wish[name] = value.clone();
        }
        let found = desk.refused(method, wish);
        assert_eq!(found, "ERR_SCHEMA_UNKNOWN_FIELD", "{method}");
    }
    desk.nothing_was_decided();
}

#[test]
fn a_run_and_the_owner_do_not_ask_the_gate() {
    let desk = Desk::new();
    let mut sessions = [
        ("the owner", desk.world.session("owner.token")),
        ("a run", desk.world.worker()),
    ];
    for (who, session) in &mut sessions {
        for (method, more) in [
            ("promotion.evaluate", json!({})),
            ("promotion.ask_critic", json!({})),
            ("arena.look", a_look()),
            ("arena.finish_run", json!({})),
        ] {
            assert_eq!(
                code(session, method, asked(more)),
                "ERR_DENIED",
                "{who} {method}"
            );
        }
    }
    // The word of the gate is there for the owner to read, and a run does not hear it.
    let ask = json!({"candidate_id": "cand-1"});
    let [(_, owner), (_, run)] = &mut sessions;
    assert_eq!(call(owner, "promotion.decision", ask.clone()), Value::Null);
    assert_eq!(code(run, "promotion.decision", ask), "ERR_DENIED");
}

#[test]
fn without_the_runs_of_the_trial_there_is_no_word() {
    let mut desk = Desk::new();
    assert_eq!(
        desk.refused("promotion.evaluate", json!({})),
        "ERR_NOT_FOUND"
    );
    assert_eq!(
        desk.refused("promotion.ask_critic", json!({})),
        "ERR_NOT_FOUND"
    );
    // A folder that leads somewhere else is none.
    let elsewhere = desk.world.home.path().join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    symlink(&elsewhere, desk.trials().join(PLAN)).unwrap();
    assert_eq!(
        desk.refused("promotion.evaluate", json!({})),
        "ERR_NOT_FOUND"
    );
    fs::remove_file(desk.trials().join(PLAN)).unwrap();
    // One without a declaration, or with one that somebody has made up, gives no decision either.
    fs::create_dir(desk.trials().join(PLAN)).unwrap();
    assert_eq!(
        desk.refused("promotion.evaluate", json!({})),
        "ERR_GATE_CLOSED"
    );
    let declared = desk.trials().join(PLAN).join("trial.json");
    fs::write(declared, r#"{"decision": "accept"}"#).unwrap();
    assert_eq!(
        desk.refused("promotion.evaluate", json!({})),
        "ERR_GATE_CLOSED"
    );
    assert_eq!(
        desk.refused("promotion.ask_critic", json!({})),
        "ERR_GATE_CLOSED"
    );
    desk.nothing_was_decided();
}

#[test]
fn nobody_looks_at_unseen_tasks_before_everything_cheaper_has_passed() {
    let mut desk = Desk::new();
    for split in ["private_validation", "sealed_confirmation"] {
        let look = json!({"split": split, "suite_sha256": "b".repeat(64)});
        assert_eq!(
            desk.refused("arena.look", look),
            "ERR_LOOK_TOO_EARLY",
            "{split}"
        );
    }
    let open = json!({"split": "regression", "suite_sha256": "b".repeat(64)});
    assert_eq!(desk.refused("arena.look", open), "ERR_SCHEMA_TYPE");
}

#[test]
fn a_change_has_one_trial_and_only_a_change_that_is_there_has_one() {
    let mut desk = Desk::new();
    let register = "arena.register_experiment";
    assert_eq!(
        code(&mut desk.system, register, registration("plan-2", "cand-1")),
        "ERR_TRIAL_KNOWN"
    );
    assert_eq!(
        code(&mut desk.system, register, registration("plan-2", "cand-2")),
        "ERR_NOT_FOUND"
    );
    // The first one, said again, is the same one.
    call(&mut desk.system, register, registration(PLAN, "cand-1"));
}

#[test]
fn a_switch_of_the_owner_stops_all_of_it() {
    let mut desk = Desk::new();
    fs::create_dir(desk.trials().join(PLAN)).unwrap();
    desk.world.home.switches(false, true);
    for (method, more) in [
        ("promotion.evaluate", json!({})),
        ("promotion.ask_critic", json!({})),
        ("arena.look", a_look()),
    ] {
        assert_eq!(desk.refused(method, more), "ERR_EVOLUTION_OFF", "{method}");
    }
}

#[test]
fn a_profile_is_not_verified_by_a_word() {
    let mut desk = Desk::new();
    let ask = json!({"profile_id": "p-1", "candidate_id": "cand-1", "command_id": "verify"});
    let found = code(&mut desk.system, "profiles.verify", ask);
    assert_eq!(found, "ERR_PROFILE_UNPROVEN");
    let ask = json!({"profile_id": "p-1", "candidate_id": "cand-1", "experiment_id": PLAN, "command_id": "verify"});
    let found = code(&mut desk.system, "profiles.verify", ask);
    assert_eq!(found, "ERR_SCHEMA_UNKNOWN_FIELD");
}
