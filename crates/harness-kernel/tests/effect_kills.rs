//! A kernel that is killed at every commit around an effect (plan H1; decision 0002, "Worker"). Whatever the worker was told before
//! the kill, the effect is afterwards what the ledger knows for sure, or `unknown`, and nobody sends it again.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::kills::{killed_at_a_fault_point, wait_death};
use common::work::{
    begins_write, code_of, contract, moves, ok, submitted, system, token_of, worker,
};
use common::{Client, Home, fault_proof, spawn_with_env, start, wait_for_socket};
use serde_json::{Value, json};

/// What the worker heard before the kernel died.
#[derive(Debug, Default)]
struct Told {
    effect: Option<String>,
    dispatched: bool,
    confirmed: bool,
}

/// One request. `None` when the kernel died instead of answering.
fn ask(client: &mut Client, method: &str, params: &Value) -> Option<Value> {
    let request = json!({"jsonrpc": "2.0", "id": method, "method": method, "params": params});
    client.send_raw(&request.to_string());
    let line = client.read_raw()?;
    let answer: Value = serde_json::from_str(&line).expect("JSON");
    Some(ok(answer))
}

/// A worker prepares an effect, dispatches it and says that it happened, until the kernel dies.
fn works(home: &Home, submit: &Value, told: &mut Told) -> Option<()> {
    let token = ask(&mut system(home), "run.submit", submit)?["run_token"].clone();
    let mut worker = worker(home, token.as_str().expect("a token"));
    ask(
        &mut worker,
        "run.append_event",
        &begins_write("run-1", "μήνυμα.txt"),
    )
    .map(|event| told.effect = event["effect_ids"][0].as_str().map(str::to_owned))?;
    let mut named = json!({"run_id": "run-1", "effect_id": told.effect});
    ask(&mut worker, "run.dispatch_effect", &named)?;
    told.dispatched = true;
    named["outcome"] = json!("confirmed");
    ask(&mut worker, "run.settle_effect", &named)?;
    told.confirmed = true;
    Some(())
}

#[test]
fn a_kill_at_every_commit_around_an_effect_leaves_it_settled_or_unknown_and_never_sent_again() {
    let mut seen = Vec::new();
    for point in ["ledger.tx.before_commit", "ledger.tx.after_commit"] {
        for visit in 1.. {
            let home = Home::new();
            let mut kernel = start(&home);
            let submit = json!({"command_id": "submit", "contract": contract("run-1")});
            // The first run makes the session.
            submitted(&mut system(&home), "run-0");
            let made = system(&home).call("run.submit", submit.clone());
            ok(worker(&home, &token_of(&made)).call("run.append_event", moves("run-1", "running")));
            kernel.stop();

            let marker = home.marker("effect");
            let armed = format!("{point}:{visit}");
            let env = [
                ("HARNESS_FAULT", armed.as_str()),
                ("HARNESS_FAULT_MARKER", marker.to_str().unwrap()),
            ];
            let mut doomed = spawn_with_env(&home, &env);
            wait_for_socket(&home.socket());
            let mut told = Told::default();
            if works(&home, &submit, &mut told).is_some() {
                assert!(
                    visit > 3,
                    "{point}: the kernel lived through {visit} commits"
                );
                break;
            }
            assert!(killed_at_a_fault_point(wait_death(&mut doomed)));
            assert_eq!(fault_proof(&marker).unwrap()["count"], json!(visit));

            let _kernel = start(&home);
            let mut system = system(&home);
            let review = ok(system.call("run.review", json!({"run_id": "run-1"})));
            let effects = review["effects"].as_array().unwrap().clone();
            let state = effects.first().map(|effect| effect["state"].clone());
            let state = state.as_ref().and_then(Value::as_str);
            match state {
                None => assert!(told.effect.is_none(), "{armed}: {told:?}"),
                Some("unknown") => assert!(!told.confirmed, "{armed}: {told:?}"),
                Some("confirmed") => assert!(told.dispatched, "{armed}: {told:?}"),
                other => panic!("{armed}: an effect is left as {other:?}"),
            }
            seen.push(state.unwrap_or("none").to_owned());
            // Whoever gets the run now cannot send it.
            let take = json!({"command_id": "take", "run_id": "run-1"});
            let taken = system.call("run.take_over", take);
            let mut next = worker(&home, &token_of(&taken));
            for effect in effects {
                let named = json!({"run_id": "run-1", "effect_id": effect["effect_id"]});
                let sent = next.call("run.dispatch_effect", named);
                assert_eq!(code_of(&sent), "ERR_INVALID_TRANSITION", "{armed}: {sent}");
            }
        }
    }
    seen.sort();
    seen.dedup();
    assert_eq!(seen, ["confirmed", "none", "unknown"], "every end was seen");
}
