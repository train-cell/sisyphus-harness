//! Helpers of the tests about workers: a submitted run, its worker, and what a worker sends.

use super::{Client, Home};
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

pub fn system(home: &Home) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token("system.token")));
    client
}

pub fn contract(run_id: &str) -> Value {
    let example = include_str!(
        "../../../../schemas/examples/run/good/task-contract-question-without-git.json"
    );
    let mut body =
        serde_json::from_str::<Value>(example).expect("the example is JSON")["value"].take();
    body["run_id"] = json!(run_id);
    body["project"]["project_id"] = json!("proj-alpha");
    body["acceptance_checks"] = json!([{
        "check_id": "tests", "kind": "command", "description": "a check",
        "target": "cargo test", "required": true
    }]);
    body["deadline_utc"] = json!(
        (OffsetDateTime::now_utc() + time::Duration::hours(1))
            .format(&Rfc3339)
            .expect("the time formats")
    );
    body
}

/// Submits a run in the session of the test contracts, and returns its first token. Nobody has connected with it yet.
pub fn submitted(system: &mut Client, run_id: &str) -> String {
    // The session is there already for a second run.
    system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    let answer = system.call(
        "run.submit",
        json!({"command_id": format!("submit-{run_id}"), "contract": contract(run_id)}),
    );
    token_of(&answer)
}

pub fn token_of(answer: &Value) -> String {
    answer["result"]["run_token"]
        .as_str()
        .unwrap_or_else(|| panic!("a run token: {answer}"))
        .to_owned()
}

/// A connection with a run token.
pub fn worker(home: &Home, token: &str) -> Client {
    let mut client = Client::connect(&home.socket());
    let answer = client.handshake(Some(token));
    assert!(answer.get("result").is_some(), "the worker: {answer}");
    client
}

/// Calls until the kernel counts the worker as lost. A slow computer only makes this longer.
pub fn until_lost(mut call: impl FnMut() -> Value) -> Value {
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        let answer = call();
        if code_of(&answer) != "ERR_WORKER_ALIVE" {
            return answer;
        }
        assert!(Instant::now() < deadline, "the worker never counts as lost");
        std::thread::sleep(Duration::from_millis(100));
    }
}

pub fn code_of(answer: &Value) -> &str {
    answer["error"]["data"]["code"]
        .as_str()
        .unwrap_or("no code")
}

pub fn ok(answer: Value) -> Value {
    assert!(answer.get("result").is_some(), "answered: {answer}");
    answer["result"].clone()
}

/// An event that moves the run to `next`.
pub fn moves(run_id: &str, next: &str) -> Value {
    json!({"run_id": run_id, "event_type": "status", "payload": {"note": "προχωρά"}, "next_state": next})
}

/// The start of a tool that writes one file. Its answer names the prepared effect.
pub fn begins_write(run_id: &str, target: &str) -> Value {
    json!({
        "run_id": run_id, "event_type": "tool_start", "payload": {"tool": "write"},
        "effects": [{"kind": "file_write", "target": target}]
    })
}

/// A worker that runs and has prepared one effect: the effect.
pub fn with_effect(worker: &mut Client, run_id: &str, target: &str) -> String {
    ok(worker.call("run.append_event", moves(run_id, "running")));
    let started = ok(worker.call("run.append_event", begins_write(run_id, target)));
    started["effect_ids"][0]
        .as_str()
        .expect("the effect")
        .to_owned()
}

pub fn receipt(run_id: &str, terminal: &str, reason: Option<&str>, outcome: &str) -> Value {
    let mut value = json!({
        "run_id": run_id, "terminal_state": terminal,
        "checks": [{"check_id": "tests", "outcome": outcome, "detail": "seen"}],
        "evidence": [], "base_revision": null, "approvals": [], "outstanding_effects": [],
        "started_utc": "2026-12-23T18:00:00Z", "finished_utc": "2026-12-23T18:00:01Z",
        "usage": {"input_uncached_tokens": null, "input_cached_tokens": null, "output_tokens": null, "cost_usd": null},
        "corrections": [], "rollback_available": false
    });
    if let Some(reason) = reason {
        value["state_reason"] = json!(reason);
    }
    value
}
