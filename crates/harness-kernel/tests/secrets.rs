//! Tokens, nonces and MACs never appear in logs, errors or test output (brief). This test uses the kernel as a
//! client would, including refused tokens and a run token, then searches the whole log folder and the kernel's
//! standard output and error for every secret of that run.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use serde_json::json;
use std::io::Read;
use std::path::{Path, PathBuf};

fn files_under(folder: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    if let Ok(entries) = std::fs::read_dir(folder) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                found.extend(files_under(&path));
            } else {
                found.push(path);
            }
        }
    }
    found
}

#[test]
fn no_token_or_mac_is_written_to_the_logs_or_the_output() {
    let home = Home::new();
    let mut kernel = start(&home);
    let owner = home.token("owner.token");
    let system = home.token("system.token");
    let foreign = "ab".repeat(32);

    let mut owner_client = Client::connect(&home.socket());
    owner_client.handshake(Some(&owner));
    let mut system_client = Client::connect(&home.socket());
    system_client.handshake(Some(&system));
    let mut refused = Client::connect(&home.socket());
    let refusal = refused.handshake(Some(&foreign));
    assert_eq!(refusal["error"]["code"], json!(-32001));
    let mut bad_json = Client::connect(&home.socket());
    bad_json.handshake(None);
    bad_json.send_raw(
        "{\"jsonrpc\": \"2.0\", \"id\": \"x\", \"method\": \"kernel.ping\", \"id\": \"y\"}",
    );
    assert!(bad_json.read_raw().is_some());

    system_client.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    let contract = {
        let example = include_str!(
            "../../../schemas/examples/run/good/task-contract-question-without-git.json"
        );
        let mut body =
            serde_json::from_str::<serde_json::Value>(example).expect("JSON")["value"].take();
        body["run_id"] = json!("run-secret");
        body["project"]["project_id"] = json!("proj-alpha");
        body["deadline_utc"] = json!("2099-01-01T00:00:00Z");
        body
    };
    let made = owner_client.call(
        "run.submit",
        json!({"command_id": "cmd-s", "contract": contract}),
    );
    let run_token = made["result"]["run_token"]
        .as_str()
        .expect("a run token")
        .to_owned();
    let run_mac = run_token.rsplit('.').next().expect("a MAC").to_owned();
    let mut worker = Client::connect(&home.socket());
    worker.handshake(Some(&run_token));
    let _ = worker.call("run.get", json!({"run_id": "run-secret"}));
    let _ = worker.call(
        "run.cancel",
        json!({"command_id": "cmd-w", "run_id": "run-secret", "reason": "x"}),
    );
    let _ = owner_client.call("kernel.version", json!({}));

    kernel.stop();
    let mut output = String::new();
    if let Some(mut stdout) = kernel.child.stdout.take() {
        stdout.read_to_string(&mut output).ok();
    }
    if let Some(mut stderr) = kernel.child.stderr.take() {
        stderr.read_to_string(&mut output).ok();
    }
    for file in files_under(&home.path().join("logs")) {
        output.push_str(&std::fs::read_to_string(&file).unwrap_or_default());
    }
    for secret in [
        owner.as_str(),
        system.as_str(),
        run_token.as_str(),
        run_mac.as_str(),
    ] {
        assert!(
            !output.contains(secret),
            "a secret of the run reached the logs or the output"
        );
    }
}
