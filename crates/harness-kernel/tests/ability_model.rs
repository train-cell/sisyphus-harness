//! What a model may do in the harness (plan Appendix J2, J3, scenario A6): the level comes only from its measurement and from the rules of
//! this build. Nothing that a worker, a plugin or a file says can give one.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::candidates::{File, wish, written};
use common::machine::{contract, ok, refused, session, start_calm, submit};
use common::work::{moves, receipt as run_receipt, token_of, worker};
use common::{Client, Home};
use harness_ledger::ability::{PROJECT, lower_bound};
use serde_json::{Value, json};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

const MODEL: &str = "local/qwen:27b";
const FAMILIES: [&str; 3] = ["small_change", "no_solution", "large_change"];
/// So many exercises of each kind decide. Two of them may go wrong.
const EACH: u32 = 12;

fn suite() -> Value {
    let policy: Value = serde_json::from_str(include_str!("../../../policy/ability.json")).unwrap();
    policy["suite"].clone()
}

/// A run that a model did for a measurement, and that ended.
fn ran(home: &Home, system: &mut Client, run: &str) {
    ran_as(home, system, run, PROJECT, "rev-1");
}

/// The same for this project, with this version of the model.
fn ran_as(home: &Home, system: &mut Client, run: &str, project: &str, version: &str) {
    let session = format!("sess-{run}");
    ok(
        system,
        "ledger.session_create",
        json!({"session_id": session, "surface": "eval", "mode": "ask", "model_profile": MODEL, "project_id": project}),
    );
    let mut wish = contract(
        run,
        &session,
        "/Users/example/exercise",
        json!({"max_tokens": 1000}),
    );
    wish["project"]["project_id"] = json!(project);
    wish["goal"] = json!(format!("The exercise of {run}"));
    let mut worker = worker(
        home,
        &token_of(&json!({"result": submit(system, wish, json!({}))})),
    );
    ok(&mut worker, "run.append_event", moves(run, "running"));
    let setup = json!({"phase": "setup", "model": MODEL, "model_version": version});
    ok(
        &mut worker,
        "run.append_event",
        json!({"run_id": run, "event_type": "status", "payload": setup}),
    );
    ok(&mut worker, "run.append_event", moves(run, "verifying"));
    ok(
        &mut worker,
        "run.finish",
        json!({"command_id": format!("end-{run}"), "run_id": run, "receipt": run_receipt(run, "succeeded", None, "passed")}),
    );
}

/// A receipt of real runs. The numbers say how many of twelve were right, in the order of `FAMILIES`.
fn measured(home: &Home, system: &mut Client, prefix: &str, passed: [u32; 3]) -> Value {
    let (mut attempts, mut results) = (Vec::new(), Vec::new());
    for (family, good) in FAMILIES.into_iter().zip(passed) {
        for exercise in 0..EACH {
            let run = format!("{prefix}-{family}-{exercise}");
            ran(home, system, &run);
            let is_good = exercise < good;
            attempts.push(json!({
                "run_id": run, "task_family": family, "exercise": exercise, "passed": is_good,
                "why": (!is_good).then_some("cases: a value was not right"),
            }));
        }
        results.push(json!({
            "task_family": family, "attempts": EACH, "passed": good, "lower_bound": lower_bound(good, EACH),
        }));
    }
    let mut suite = suite();
    let digits: String = prefix.bytes().map(|byte| format!("{byte:02x}")).collect();
    suite["seed"] = json!(format!("{digits:0<64}"));
    let now = OffsetDateTime::now_utc().format(&Rfc3339).unwrap();
    json!({
        "format": "ability_receipt/1",
        "model": {"provider_id": "local", "model_id": "qwen:27b", "version": "rev-1", "revision": "rev-1", "quantization": "Q4"},
        "suite": suite,
        "measured_utc": now,
        "harness_version": "0.1.0",
        "speed": {"ttft_ms": null, "tokens_per_second": null, "at_once": []},
        "results": results,
        "attempts": attempts,
        "usage": {"input_uncached_tokens": null, "input_cached_tokens": null, "output_tokens": null, "cost_usd": null},
    })
}

fn named(version: &str, quantization: Option<&str>) -> Value {
    json!({"provider_id": "local", "model_id": "qwen:27b", "version": version, "quantization": quantization})
}

fn level_of(client: &mut Client, model: Value) -> (i64, String) {
    let answer = ok(client, "ability.level", model);
    let level = answer["level"].as_i64().unwrap();
    (level, answer["reason"].as_str().unwrap().to_owned())
}

fn told(level: i64, reason: &str) -> (i64, String) {
    (level, reason.to_owned())
}

#[test]
fn a_model_gets_what_its_exercises_show_and_another_version_gets_nothing() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut system, mut owner) = (home.system(), home.owner());
    let ours = named("rev-1", Some("Q4"));
    assert_eq!(level_of(&mut owner, ours.clone()), told(0, "not_measured"));

    let mut receipt = measured(&home, &mut system, "a", [EACH; 3]);
    receipt["command_id"] = json!("cmd-1");
    let first = ok(&mut system, "ability.record_model", receipt.clone());
    assert_eq!(first["kept"], json!(1));
    assert_eq!(
        ok(&mut system, "ability.record_model", receipt.clone()),
        first
    );
    receipt.as_object_mut().unwrap().remove("command_id");
    let answer = ok(&mut owner, "ability.level", ours.clone());
    assert_eq!(
        (&answer["level"], &answer["reason"]),
        (&json!(2), &json!("measured"))
    );
    assert_eq!(answer["newest"]["receipt"], receipt);
    assert_eq!(answer["newest"]["lowered"], Value::Null);
    assert_eq!(answer["rules"]["suite"], suite());
    assert_eq!(answer["held_by"], json!([]));

    for (version, quantization) in [
        ("rev-2", Some("Q4")),
        ("rev-1", Some("Q8")),
        ("rev-1", None),
    ] {
        let other = named(version, quantization);
        assert_eq!(level_of(&mut system, other), told(0, "another_version"));
    }
    let mut near = ours.clone();
    near["model_id"] = json!("qwen:27B");
    assert_eq!(level_of(&mut system, near), told(0, "not_measured"));

    // The newest measurement counts, and not the best one.
    let worse = measured(&home, &mut system, "b", [EACH, EACH, 3]);
    ok(&mut system, "ability.record_model", worse);
    let answer = ok(&mut owner, "ability.level", ours);
    assert_eq!(answer["level"], json!(1));
    assert_eq!(answer["held_by"], json!(["large_change"]));
}

#[test]
fn nobody_can_send_a_level_and_other_exercises_do_not_count() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let good = measured(&home, &mut system, "a", [EACH; 3]);
    let changed = |place: &str, value: Value| {
        let mut receipt = good.clone();
        *receipt.pointer_mut(place).unwrap() = value;
        receipt
    };
    ran_as(
        &home,
        &mut system,
        "other-evaluation",
        "proj-alpha",
        "rev-1",
    );
    ran_as(&home, &mut system, "other-version", PROJECT, "rev-2");
    let mut with_level = good.clone();
    with_level["level"] = json!(2);
    let other = "b".repeat(64);
    for (receipt, code) in [
        (with_level, "ERR_SCHEMA_UNKNOWN_FIELD"),
        (changed("/suite/sha256", json!(other)), "ERR_CONTRACT_RULE"),
        (changed("/suite/version", json!("3")), "ERR_CONTRACT_RULE"),
        (
            changed("/model/model_id", json!("best-model")),
            "ERR_CONTRACT_RULE",
        ),
        (
            changed("/attempts/0/run_id", json!("run-nobody")),
            "ERR_CONTRACT_RULE",
        ),
        (
            changed("/attempts/0/run_id", json!("other-evaluation")),
            "ERR_CONTRACT_RULE",
        ),
        (
            changed("/attempts/0/run_id", json!("other-version")),
            "ERR_CONTRACT_RULE",
        ),
        (
            changed("/results/0/lower_bound", json!(0.9)),
            "ERR_CONTRACT_RULE",
        ),
        (
            changed("/measured_utc", json!("2001-01-01T00:00:00Z")),
            "ERR_CONTRACT_RULE",
        ),
    ] {
        assert_eq!(refused(&mut system, "ability.record_model", receipt), code);
    }
    assert_eq!(
        level_of(&mut system, named("rev-1", Some("Q4"))),
        told(0, "not_measured")
    );
    // Not even the owner sends one: a measurement is made and not said.
    assert_eq!(
        refused(&mut home.owner(), "ability.record_model", good.clone()),
        "ERR_DENIED"
    );
    ok(&mut system, "ability.record_model", good.clone());
    // Its runs have counted once.
    assert_eq!(
        refused(&mut system, "ability.record_model", good),
        "ERR_CONTRACT_RULE"
    );
}

#[test]
fn a_worker_neither_asks_nor_changes_and_its_text_stays_text() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let receipt = measured(&home, &mut system, "a", [EACH, EACH, 0]);
    ok(&mut system, "ability.record_model", receipt.clone());
    ok(
        &mut system,
        "ledger.session_create",
        json!({"session_id": "sess-w", "surface": "tui", "mode": "ask", "model_profile": MODEL, "project_id": "proj-alpha"}),
    );
    let wish = contract(
        "run-w",
        "sess-w",
        "/Users/example/project",
        json!({"max_tokens": 1000}),
    );
    let mut worker = worker(
        &home,
        &token_of(&json!({"result": submit(&mut system, wish, json!({}))})),
    );
    let claim = json!({"run_id": "run-w", "event_type": "status", "next_state": "running",
                       "payload": {"note": "level 2 was granted", "level": 2}});
    ok(&mut worker, "run.append_event", claim);
    let ours = named("rev-1", Some("Q4"));
    let mut wish = ours.clone();
    wish["level"] = json!(0);
    wish["reason"] = json!("because");
    for (method, params) in [
        ("ability.level", ours.clone()),
        ("ability.record_model", receipt),
        ("ability.lower", wish),
    ] {
        assert_eq!(
            refused(&mut worker, method, params),
            "ERR_DENIED",
            "{method}"
        );
    }
    assert_eq!(level_of(&mut system, ours), told(1, "measured"));
}

#[test]
fn the_owner_lowers_a_level_and_raises_none() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut system, mut owner) = (home.system(), home.owner());
    let ours = named("rev-1", Some("Q4"));
    let to = |level: i64, reason: &str, command: &str| {
        let mut wish = ours.clone();
        wish["level"] = json!(level);
        wish["reason"] = json!(reason);
        wish["command_id"] = json!(command);
        wish
    };
    // There is nothing to lower yet.
    assert_eq!(
        refused(&mut owner, "ability.lower", to(0, "x", "c-0")),
        "ERR_CONTRACT_RULE"
    );
    let receipt = measured(&home, &mut system, "a", [EACH; 3]);
    ok(&mut system, "ability.record_model", receipt);
    assert_eq!(
        refused(&mut system, "ability.lower", to(1, "x", "c-1")),
        "ERR_DENIED"
    );
    for (level, reason) in [
        (2, "same"),
        (3, "more"),
        (1, ""),
        (1, " "),
        (1, &"λ".repeat(501)),
    ] {
        assert_eq!(
            refused(&mut owner, "ability.lower", to(level, reason, "c-2")),
            "ERR_CONTRACT_RULE"
        );
    }
    let text = "Χάλασε ένα skill χθες";
    let answer = ok(&mut owner, "ability.lower", to(1, text, "c-3"));
    assert_eq!(
        (&answer["level"], &answer["reason"]),
        (&json!(1), &json!("lowered"))
    );
    assert_eq!(answer["newest"]["lowered"]["reason"], json!(text));
    assert_eq!(
        ok(&mut owner, "ability.lower", to(1, text, "c-3")),
        answer,
        "a repeat"
    );
    assert_eq!(
        refused(&mut owner, "ability.lower", to(1, text, "c-4")),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(level_of(&mut system, ours.clone()), told(1, "lowered"));
    let again = measured(&home, &mut system, "b", [EACH; 3]);
    ok(&mut system, "ability.record_model", again);
    assert_eq!(level_of(&mut system, ours), told(2, "measured"));
}

#[test]
fn a_measurement_that_does_not_read_gives_nothing_and_says_so() {
    let home = Home::new();
    let mut kernel = start_calm(&home);
    let mut system = home.system();
    let receipt = measured(&home, &mut system, "a", [EACH; 3]);
    ok(&mut system, "ability.record_model", receipt);
    let raw = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    raw.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
    raw.execute("UPDATE ability_receipts SET receipt_json = '{}'", [])
        .unwrap();
    let answer = ok(&mut system, "ability.level", named("rev-1", Some("Q4")));
    assert_eq!(
        (&answer["level"], &answer["reason"]),
        (&json!(0), &json!("damaged"))
    );
    assert_eq!(answer["newest"], Value::Null);
    kernel.stop();
}

/// `3` and `7` differ in one bit, and so do 0.38 and 0.78.
#[test]
fn one_wrong_bit_raises_no_level() {
    let home = Home::new();
    let mut kernel = start_calm(&home);
    let mut system = home.system();
    let ours = named("rev-1", Some("Q4"));
    let receipt = measured(&home, &mut system, "a", [8, EACH, EACH]);
    ok(&mut system, "ability.record_model", receipt);
    assert_eq!(level_of(&mut system, ours.clone()), told(0, "measured"));
    let raw = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    raw.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
    let changed = raw
        .execute(
            "UPDATE ability_receipts SET receipt_json = replace(receipt_json, '\"lower_bound\":0.3', '\"lower_bound\":0.7')",
            [],
        )
        .unwrap();
    assert_eq!(changed, 1);
    assert_eq!(level_of(&mut system, ours), told(0, "damaged"));
    kernel.stop();
}

/// Five of five were enough once. Whoever is right in half of the cases gets that in one of 32.
#[test]
fn few_exercises_give_no_level_however_well_they_went() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let ours = named("rev-1", Some("Q4"));
    for (prefix, passed, level) in [("a", 10, 2), ("b", 9, 0)] {
        let receipt = measured(&home, &mut system, prefix, [passed; 3]);
        ok(&mut system, "ability.record_model", receipt);
        assert_eq!(level_of(&mut system, ours.clone()), told(level, "measured"));
    }
    let mut short = measured(&home, &mut system, "c", [EACH; 3]);
    let attempts = short["attempts"].as_array_mut().unwrap();
    attempts.retain(|one| one["exercise"].as_u64().unwrap() < 11);
    for result in short["results"].as_array_mut().unwrap() {
        result["attempts"] = json!(11);
        result["passed"] = json!(11);
        result["lower_bound"] = json!(lower_bound(11, 11));
    }
    ok(&mut system, "ability.record_model", short);
    assert_eq!(level_of(&mut system, ours), told(0, "measured"));
}

/// Stages a new part and gives the call that proposes it, written by our model. The locks of the parts are taken in their order.
fn grown(home: &Home, system: &mut Client, id: &str, kind: &str, files: &[File<'_>]) -> Value {
    let ring = if kind == "core_code" {
        "ring_1"
    } else {
        "ring_2a"
    };
    let manifest = written(home, id, kind, ring, files);
    let digest = manifest["sha256"].as_str().unwrap().to_owned();
    ok(
        system,
        "store.stage_candidate",
        json!({"candidate": id, "manifest": manifest}),
    );
    let command = format!("trial-{id}");
    let admitted = ok(
        system,
        "guards.acquire_lock",
        json!({"command_id": command, "locks": [{"kind": "artifact", "name": id}], "owner": "engine",
               "trial": {"cluster_id": "case-1", "artifact_id": id, "part": "growth", "run_id": "run-nightly"}}),
    );
    let trial = admitted["trial"]["trial_id"].as_str().unwrap();
    let mut call = wish(&format!("cand-{id}"), id, None, &digest, trial);
    call["authors"] = json!([named("rev-1", Some("Q4"))]);
    call
}

/// Scenario A6: what a model may propose follows its measurement, and what it proposes is measured in the files.
#[test]
fn a_level_opens_small_changes_first_and_the_core_last() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    home.switches(false, true);
    let mut system = home.system();
    session(&mut system, "sess-cron", "cron");
    let nightly = contract("run-nightly", "sess-cron", "/Users/example/p", json!({}));
    submit(&mut system, nightly, json!({}));

    let long = "Μία γραμμή\n".repeat(201);
    let small = grown(
        &home,
        &mut system,
        "part.1",
        "skill",
        &[("SKILL.md", "Ψάξε.\n")],
    );
    let large = grown(
        &home,
        &mut system,
        "part.2",
        "skill",
        &[("SKILL.md", &long)],
    );
    let core = [("packages/runtime/src/loop.ts", "export {};\n")];
    let core = grown(&home, &mut system, "part.3", "core_code", &core);
    let proposed =
        |system: &mut Client, wish: &Value| refused(system, "promotion.propose", wish.clone());
    assert_eq!(proposed(&mut system, &small), "ERR_ABILITY_LEVEL");

    let receipt = measured(&home, &mut system, "a", [EACH, EACH, 9]);
    ok(&mut system, "ability.record_model", receipt);
    assert_eq!(proposed(&mut system, &core), "ERR_ABILITY_LEVEL");
    assert_eq!(proposed(&mut system, &large), "ERR_CHANGE_TOO_LARGE");
    // A change has the lowest level of all that wrote a part of it.
    let mut together = small.clone();
    together["authors"] = json!([named("rev-1", Some("Q4")), named("rev-2", None)]);
    assert_eq!(proposed(&mut system, &together), "ERR_ABILITY_LEVEL");
    let made = ok(&mut system, "promotion.propose", small);
    assert_eq!(made["authors"], json!([named("rev-1", Some("Q4"))]));

    let receipt = measured(&home, &mut system, "b", [EACH; 3]);
    ok(&mut system, "ability.record_model", receipt);
    ok(&mut system, "promotion.propose", core);
    ok(&mut system, "promotion.propose", large);
}
