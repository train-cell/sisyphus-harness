//! `route.record`, `route.list` and `route.outcomes` over the socket (plan §8.2 and H8, chunk M2.2).
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::machine::{contract, ok, refused, session, start_calm, submit};
use common::work;
use serde_json::{Value, json};

const ROOT: &str = "/Users/example/project";

fn decision(run: &str, selected: &str) -> Value {
    let route = |id: &str, provider: &str, is_local: bool| {
        json!({"route_id": id, "provider_id": provider, "model_id": format!("model-{id}"), "model_revision": "2026-12",
               "local": is_local})
    };
    json!({
        "run_id": run, "step": 0, "task_class": "bug_fix", "language": "el", "project_type": "rust",
        "policy": "3b".repeat(32), "preference": "economy",
        "eligible": [route("small", "local", true), route("large", "cloud", false)],
        "selected": selected, "reason": "το φθηνότερο που αρκεί",
    })
}

/// A kernel with one run of a person that may use both providers.
fn world() -> (Home, common::Kernel) {
    let home = Home::new();
    let kernel = start_calm(&home);
    let mut system = home.system();
    session(&mut system, "sess-person", "tui");
    let mut open = contract("run-one", "sess-person", ROOT, json!({}));
    open["privacy"] = json!({"local_only": false, "allowed_providers": ["local", "cloud"]});
    submit(&mut system, open, json!({}));
    (home, kernel)
}

#[test]
fn a_decision_is_kept_with_its_reason_also_after_a_new_start() {
    let (home, mut kernel) = world();
    let mut system = home.system();
    let mut asked = decision("run-one", "small");
    asked["command_id"] = json!("route-1");
    let first = ok(&mut system, "route.record", asked.clone());
    assert_eq!(first["decision"], decision("run-one", "small"));
    assert_eq!(
        (&first["state"], &first["is_verified"]),
        (&json!("accepted"), &json!(false))
    );
    // The answer was lost: the same command, and the same decision without its command, give it again.
    assert_eq!(ok(&mut system, "route.record", asked.clone()), first);
    assert_eq!(
        ok(&mut system, "route.record", decision("run-one", "small")),
        first
    );
    asked["selected"] = json!("large");
    assert_eq!(
        refused(&mut system, "route.record", asked),
        "ERR_COMMAND_CONFLICT"
    );

    kernel.stop();
    drop(kernel);
    let _kernel = start_calm(&home);
    let listed = ok(
        &mut home.owner(),
        "route.list",
        json!({"run_id": "run-one"}),
    );
    assert_eq!(listed, json!({"items": [first], "next_cursor": null}));
}

/// Only the runtime decides. A person reads, and a worker, which runs what a model says, does neither.
#[test]
fn a_worker_and_a_person_cannot_write_a_decision() {
    let (home, _kernel) = world();
    let mut system = home.system();
    let token = work::submitted(&mut system, "run-worker");
    let mut worker = work::worker(&home, &token);
    for method in ["route.record", "route.list", "route.outcomes"] {
        let params = if method == "route.record" {
            decision("run-worker", "small")
        } else {
            json!({})
        };
        assert_eq!(
            refused(&mut worker, method, params),
            "ERR_DENIED",
            "{method}"
        );
    }
    assert_eq!(
        refused(
            &mut home.owner(),
            "route.record",
            decision("run-one", "small")
        ),
        "ERR_DENIED"
    );
    assert_eq!(
        ok(&mut home.owner(), "route.list", json!({})),
        json!({"items": [], "next_cursor": null})
    );
}

#[test]
fn a_route_that_the_run_may_not_use_is_refused_and_nothing_is_kept() {
    let (home, _kernel) = world();
    let mut system = home.system();
    let here = contract("run-here", "sess-person", ROOT, json!({}));
    submit(&mut system, here, json!({}));
    assert_eq!(
        refused(&mut system, "route.record", decision("run-here", "small")),
        "ERR_CONTRACT_RULE"
    );
    let mut told = decision("run-one", "small");
    told["actual"] = json!({"input_uncached_tokens": 1, "input_cached_tokens": 0, "output_tokens": 1, "cost_usd": 0});
    assert_eq!(
        refused(&mut system, "route.record", told),
        "ERR_CONTRACT_RULE"
    );
    let mut wrong = decision("run-one", "small");
    wrong["task_class"] = json!("δουλειά");
    assert_eq!(
        refused(&mut system, "route.record", wrong),
        "ERR_SCHEMA_ENUM"
    );
    assert_eq!(
        refused(&mut system, "route.record", decision("run-none", "small")),
        "ERR_NOT_FOUND"
    );
    assert_eq!(
        refused(&mut system, "route.list", json!({"run_id": "run-none"})),
        "ERR_NOT_FOUND"
    );
    assert_eq!(
        refused(&mut system, "route.list", json!({"limit": 0})),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(ok(&mut system, "route.list", json!({}))["items"], json!([]));
}

/// Whoever speaks for one project sees nothing of another one.
/// The decision with an estimate at this place, `/estimate` or that of a route.
fn estimated(place: &str, low: u64) -> Value {
    let mut told = decision("run-one", "small");
    let (parent, _) = place.rsplit_once('/').unwrap();
    told.pointer_mut(parent).unwrap()["estimate"] = json!({
        "input_tokens_low": low, "input_tokens_high": 10, "output_tokens_high": 5, "cost_usd_high": null,
    });
    told
}

#[test]
fn an_estimate_whose_low_end_is_above_its_high_one_is_not_kept() {
    let (home, _kernel) = world();
    let mut system = home.system();
    for place in ["/estimate", "/eligible/0/estimate", "/eligible/1/estimate"] {
        let answer = system.call("route.record", estimated(place, 11));
        let error = &answer["error"];
        assert_eq!(error["data"]["code"], "ERR_CONTRACT_RULE", "{answer}");
        let message = error["message"].as_str().unwrap();
        let path = format!("{place}/input_tokens_low: ");
        assert!(message.starts_with(&path), "{message}");
    }
    assert_eq!(ok(&mut system, "route.list", json!({}))["items"], json!([]));
    ok(&mut system, "route.record", estimated("/estimate", 10));
}

/// Before the rule was kept such a decision could be stored. The ledger opens with it, shows it, and gives it again to whoever repeats it.
#[test]
fn a_stored_estimate_from_before_the_rule_is_still_read_and_repeated() {
    let (home, mut kernel) = world();
    let mut system = home.system();
    ok(&mut system, "route.record", estimated("/estimate", 10));
    kernel.stop();
    drop(kernel);
    let ledger = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    let changed = ledger.execute(
        "UPDATE route_decisions SET decision_json = replace(decision_json, '\"input_tokens_low\":10', '\"input_tokens_low\":11')",
        [],
    );
    assert_eq!(changed.unwrap(), 1);
    drop(ledger);

    let _kernel = start_calm(&home);
    let mut system = home.system();
    let old = estimated("/estimate", 11);
    let listed = ok(&mut system, "route.list", json!({"run_id": "run-one"}));
    assert_eq!(listed["items"][0]["decision"], old);
    assert_eq!(
        ok(&mut system, "route.record", old.clone()),
        listed["items"][0]
    );
    let mut next = old;
    next["step"] = json!(1);
    assert_eq!(
        refused(&mut system, "route.record", next),
        "ERR_CONTRACT_RULE"
    );
}

#[test]
fn a_caller_with_a_project_sees_its_decisions_only() {
    let (home, _kernel) = world();
    let mut system = home.system();
    ok(&mut system, "route.record", decision("run-one", "small"));
    let own = ok(&mut system, "route.list", json!({}))["items"][0].clone();
    assert_eq!(own["decision"]["run_id"], json!("run-one"));
    let project = ok(&mut system, "run.get", json!({"run_id": "run-one"}))["contract"]["project"]["project_id"].clone();
    let mut ask = |project: &Value, params: Value| {
        let caller =
            json!({"principal": {"kind": "system", "id": "system"}, "project_id": project});
        system.call_with(json!({"jsonrpc": "2.0", "id": "r", "method": "route.list", "params": params, "caller": caller}))
    };
    assert_eq!(ask(&project, json!({}))["result"]["items"], json!([own]));
    let other = json!("another-project");
    assert_eq!(ask(&other, json!({}))["result"]["items"], json!([]));
    let named = ask(&other, json!({"run_id": "run-one"}));
    assert_eq!(work::code_of(&named), "ERR_DENIED");
}

/// The kernel counts what became of the work. A run that has not ended is no proof for a model.
#[test]
fn outcomes_come_from_the_receipts_of_ended_runs() {
    let (home, _kernel) = world();
    let mut system = home.system();
    let token = work::submitted(&mut system, "run-worker");
    let mut decided = decision("run-worker", "small");
    decided["eligible"].as_array_mut().unwrap().truncate(1);
    ok(&mut system, "route.record", decided);
    let counted = ok(&mut home.owner(), "route.outcomes", json!({}));
    assert_eq!(counted, json!({"outcomes": [], "looked_at_most": 2000}));
    // It has asked the chosen model, and nobody knows what that has cost.
    let wish = json!({"run_id": "run-worker", "lease_epoch": 0, "attempt": 1, "provider_id": "local", "model_id": "model-small",
                      "tokens_high": 100, "cost_usd_high": null});
    home.config("limits.json", r#"{"day":{"max_cost_usd":null}}"#);
    let entry = ok(&mut system, "guards.reserve", wish)["entry_id"].clone();
    let used = json!({"run_id": "run-worker", "lease_epoch": 0, "entry_id": entry, "outcome": "used", "tokens": 80});
    ok(&mut system, "guards.settle", used);
    let mut worker = work::worker(&home, &token);
    for next in ["running", "verifying"] {
        ok(
            &mut worker,
            "run.append_event",
            work::moves("run-worker", next),
        );
    }
    let end = json!({"command_id": "end", "run_id": "run-worker", "receipt": work::receipt("run-worker", "succeeded", None, "passed")});
    ok(&mut worker, "run.finish", end);
    let counted = ok(&mut system, "route.outcomes", json!({}));
    assert_eq!(
        counted["outcomes"],
        json!([{
            "provider_id": "local", "model_id": "model-small", "model_revision": "2026-12", "policy": "3b".repeat(32),
            "task_class": "bug_fix", "language": "el", "project_type": "rust",
            "tries": 1, "verified": 1, "cost_usd": null, "wall_ms": 1000,
        }])
    );
    let done = &ok(&mut system, "route.list", json!({}))["items"][0];
    assert_eq!(
        (&done["state"], &done["is_verified"]),
        (&json!("succeeded"), &json!(true))
    );
}

/// The record says what stays on this computer. The runtime says it, and the list of the owner knows better.
#[test]
fn a_model_far_away_cannot_be_written_down_as_one_of_this_computer() {
    let (home, _kernel) = world();
    let mut system = home.system();
    let list = |base_url: &str| {
        let providers = json!([{"id": "local", "dialect": "openai", "base_url": base_url, "models": [{"id": "model-small"}]}]);
        home.config("models.json", &json!({"providers": providers}).to_string());
    };
    for far in [
        "https://models.example/v1",
        "https://localhost.example/v1",
        "http://127.0.0.1.example/v1",
        "http://127.0.0.1@example.com/v1",
        "https://192.168.1.20:8080",
    ] {
        list(far);
        let answer = system.call("route.record", decision("run-one", "small"));
        assert_eq!(
            answer["error"]["data"]["code"], "ERR_CONTRACT_RULE",
            "{far}"
        );
        let said = answer["error"]["message"].as_str().unwrap();
        assert!(said.contains("/eligible/0/local"), "{said}");
    }
    // The list that nobody can read says nothing, so nothing is written down.
    home.config("models.json", "{");
    assert_eq!(
        refused(&mut system, "route.record", decision("run-one", "small")),
        "ERR_SETTINGS_INVALID"
    );
    assert_eq!(ok(&mut system, "route.list", json!({}))["items"], json!([]));
    // The runtime may ask a server of this computer without a key by any of its names. One that the list does not have is no lie.
    for (number, here) in [
        "http://localhost:11434/v1",
        "http://127.0.0.1:9",
        "http://[::1]:9/v1",
        "https://127.1.2.3",
    ]
    .into_iter()
    .enumerate()
    {
        list(here);
        let mut next = decision("run-one", "small");
        next["step"] = json!(number);
        ok(&mut system, "route.record", next);
    }
    home.config("models.json", r#"{"providers":[]}"#);
    let mut unlisted = decision("run-one", "small");
    unlisted["step"] = json!(9);
    ok(&mut system, "route.record", unlisted);
}
