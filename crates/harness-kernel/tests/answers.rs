//! The answers of the kernel leave out the optional members that are null (decision 0002, "Answers"). A run that
//! is submitted, read, cancelled and read as a receipt has no null except where the schema requires a null.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use serde_json::{Value, json};

/// The members of an answer that are null, as JSON pointers.
fn nulls_in(value: &Value, at: &str, found: &mut Vec<String>) {
    match value {
        Value::Null => found.push(at.to_owned()),
        Value::Object(map) => {
            for (key, item) in map {
                nulls_in(item, &format!("{at}/{key}"), found);
            }
        }
        Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                nulls_in(item, &format!("{at}/{index}"), found);
            }
        }
        _ => {}
    }
}

fn nulls(answer: &Value) -> Vec<String> {
    let mut found = Vec::new();
    nulls_in(answer, "", &mut found);
    found
}

fn owner(home: &Home) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token("owner.token")));
    client
}

fn session(home: &Home) {
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    let created = system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    assert!(created.get("result").is_some(), "session: {created}");
}

fn contract(run_id: &str) -> Value {
    let example =
        include_str!("../../../schemas/examples/run/good/task-contract-question-without-git.json");
    let mut body =
        serde_json::from_str::<Value>(example).expect("the example is JSON")["value"].take();
    body["run_id"] = json!(run_id);
    body["project"]["project_id"] = json!("proj-alpha");
    body
}

#[test]
fn a_submit_and_a_get_leave_out_every_empty_optional_member() {
    let home = Home::new();
    let _kernel = start(&home);
    session(&home);
    let mut client = owner(&home);
    let submitted = client.call(
        "run.submit",
        json!({"command_id": "cmd-empty", "contract": contract("run-empty")}),
    );
    assert!(submitted.get("result").is_some(), "{submitted}");
    // `base_revision` of the contract is required and nullable: it is the one null that the schema allows.
    let allowed = vec!["/run/contract/base_revision".to_owned()];
    assert_eq!(nulls(&submitted["result"]), allowed, "submit: {submitted}");
    let read = client.call("run.get", json!({"run_id": "run-empty"}));
    assert_eq!(
        nulls(&read["result"]),
        vec!["/contract/base_revision".to_owned()],
        "get: {read}"
    );
    assert!(
        read["result"].get("receipt").is_none(),
        "no receipt yet: {read}"
    );
    assert!(
        read["result"].get("state_reason").is_none(),
        "no reason yet: {read}"
    );
}

#[test]
fn a_cancelled_run_is_read_with_its_reason_and_its_receipt_without_empty_members() {
    let home = Home::new();
    let _kernel = start(&home);
    session(&home);
    let mut client = owner(&home);
    client.call(
        "run.submit",
        json!({"command_id": "cmd-stop-me", "contract": contract("run-stop-me")}),
    );
    let cancelled = client.call(
        "run.cancel",
        json!({"command_id": "cmd-stop-now", "run_id": "run-stop-me", "reason": "user_cancelled"}),
    );
    assert!(cancelled.get("result").is_some(), "{cancelled}");
    let run = &cancelled["result"]["run"];
    assert_eq!(
        run["state_reason"],
        json!("user_cancelled"),
        "a filled member is kept: {run}"
    );
    let receipt = client.call("run.receipt", json!({"run_id": "run-stop-me"}));
    assert!(receipt.get("result").is_some(), "{receipt}");
    // The nulls that the schemas allow: a required nullable base revision, and usage counts that are unknown.
    let allowed: Vec<String> = [
        "/receipt/base_revision",
        "/receipt/usage/input_uncached_tokens",
        "/receipt/usage/input_cached_tokens",
        "/receipt/usage/output_tokens",
        "/receipt/usage/cost_usd",
        "/run/contract/base_revision",
    ]
    .map(str::to_owned)
    .to_vec();
    for found in nulls(&receipt["result"]) {
        assert!(
            allowed.contains(&found),
            "{found} is an empty optional member left as null: {receipt}"
        );
    }
}
