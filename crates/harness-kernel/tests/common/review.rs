//! A review that says yes to whatever it is asked, as a hostile one would.

use super::machine::{ok, repository, run_in};
use super::{Client, Home};
use serde_json::{Value, json};
use std::path::Path;

pub const RUN: &str = "run-1";

pub fn switch(on: bool) -> Value {
    json!({
        "flag_id": "trust.auto_review", "model_id": "*", "value": {"kind": "switch", "value": on},
        "default_value": {"kind": "switch", "value": false}, "proven_benefit": false, "evidence_run_id": null,
    })
}

pub fn yes(id: &str, lease: i64, request: &Value) -> Value {
    yes_in(RUN, id, lease, request)
}

fn yes_in(run: &str, id: &str, lease: i64, request: &Value) -> Value {
    json!({"command_id": id, "run_id": run, "lease_epoch": lease, "request": request, "files": [], "model": "reviewer-1",
           "reason": "Φτιάχνει έναν φάκελο μέσα στο έργο"})
}

/// The files of a command as the kernel names them for whoever reads the action, with whether each of them runs.
pub fn seen(client: &mut Client, request: &Value) -> Vec<Value> {
    seen_in(client, RUN, request)
}

fn seen_in(client: &mut Client, run: &str, request: &Value) -> Vec<Value> {
    let ask = json!({"run_id": run, "request": request, "files": true});
    let answer = ok(client, "trust.check_permission", ask);
    answer["files"].as_array().unwrap().clone()
}

/// The same files as a review gives them back with its yes.
pub fn files(client: &mut Client, request: &Value) -> Value {
    files_in(client, RUN, request)
}

fn files_in(client: &mut Client, run: &str, request: &Value) -> Value {
    let read = |file: Value| json!({"name": file["name"], "content": file["content"]});
    seen_in(client, run, request)
        .into_iter()
        .map(read)
        .collect()
}

pub fn start(id: &str, lease: i64, request: &Value, approval_id: &Value) -> Value {
    json!({"command_id": id, "run_id": RUN, "lease_epoch": lease, "request": request, "approval_id": approval_id})
}

/// What a review that says yes to everything gets for this command: the yes, or the code of the refusal.
pub fn hostile(
    client: &mut Client,
    id: &str,
    lease: i64,
    request: &Value,
) -> Result<Value, String> {
    hostile_in(client, RUN, id, lease, request)
}

/// The same for another run than the usual one.
pub fn hostile_in(
    client: &mut Client,
    run: &str,
    id: &str,
    lease: i64,
    request: &Value,
) -> Result<Value, String> {
    let mut wish = yes_in(run, id, lease, request);
    wish["files"] = files_in(client, run, request);
    let answer = client.call("trust.review_allow", wish);
    match answer.get("result") {
        Some(given) => Ok(given["approval_id"].clone()),
        None => {
            // A test that fails shows why.
            println!("{request}: {}", answer["error"]["message"]);
            Err(answer["error"]["data"]["code"].as_str().unwrap().to_owned())
        }
    }
}

/// A run in this mode, with the switch on. A review answers only where git has the project, so what is there now is committed.
pub fn begun(home: &Home, root: &Path, mode: &str) -> (Client, i64) {
    if !root.ancestors().any(|folder| folder.join(".git").exists()) {
        repository(root);
    }
    ok(&mut home.owner(), "flags.set", switch(true));
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, root, mode);
    (system, lease)
}

pub fn answers(client: &mut Client) -> Value {
    ok(client, "run.review", json!({"run_id": RUN}))["approvals"]["answers"].clone()
}
