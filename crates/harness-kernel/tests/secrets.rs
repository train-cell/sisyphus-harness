//! Tokens, nonces and MACs never appear in logs, errors or test output (brief). This test uses the kernel as a
//! client would, including refused tokens and a run token, then searches the whole log folder and the kernel's
//! standard output and error for every secret of that run.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::in_process::World;
use common::{Client, Home, start};
use serde_json::{Value, json};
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

/// A contract of `size` bytes in JSON, with the ID `run`.
fn contract_of(run: &str, size: usize) -> Value {
    let example =
        include_str!("../../../schemas/examples/run/good/task-contract-question-without-git.json");
    let mut contract = serde_json::from_str::<Value>(example).expect("JSON")["value"].take();
    contract["run_id"] = json!(run);
    contract["project"]["project_id"] = json!("proj-alpha");
    contract.as_object_mut().unwrap().remove("deadline_utc");
    contract["editable_scope"] = json!([]);
    contract["goal"] = json!("g");
    let length = |contract: &Value| contract.to_string().len();
    let folder = format!("src/{}", vec!["x".repeat(200); 9].join("/"));
    let folders = (size - length(&contract) - 60_000) / (folder.len() + 9);
    contract["editable_scope"] = (0..folders)
        .map(|at| json!(format!("{folder}/{at:05}")))
        .collect();
    let rest = size - length(&contract);
    contract["goal"] = json!("g".repeat(rest + 1));
    assert_eq!(length(&contract), size);
    contract
}

/// The answer of a submit carries the token of the run, and an answer that no line can hold is kept as a blob. So a
/// contract that leaves no room for the answer is refused, and the token of a run is never stored.
#[test]
fn a_contract_that_leaves_no_room_for_its_answer_is_refused_and_no_token_is_stored() {
    const LINE: usize = 4 << 20;
    let world = World::new();
    let mut system = world.session("system.token");
    let mut submit = |run: &str, size: usize| {
        let request = json!({"jsonrpc": "2.0", "id": "req-1", "method": "run.submit",
            "params": {"command_id": format!("cmd-{run}"), "contract": contract_of(run, size)}});
        system.handle(request.to_string().as_bytes()).message
    };
    for (run, size) in [("run-a", LINE - 200), ("run-b", LINE - 600)] {
        let refused = submit(run, size);
        assert_eq!(
            refused["error"]["data"]["code"],
            json!("ERR_SCHEMA_LENGTH"),
            "{run}: {}",
            refused["error"]
        );
        assert_eq!(refused["error"]["code"], json!(-32602));
        assert!(
            refused["error"]["message"]
                .as_str()
                .unwrap()
                .contains("/contract")
        );
        assert!(harness_ledger::runs::get(&world.app.ledger, run).is_err());
    }
    // The largest contract that is taken has its whole answer on one line.
    let taken = submit("run-c", LINE - 8 * 1024);
    let token = taken["result"]["run_token"].as_str().expect("a token");
    assert!(taken.to_string().len() <= LINE);
    // The ledger and the blob store: everything of the home but the token files of the run folder.
    let home = world.app.home.store_dir();
    let home = home.parent().unwrap();
    for file in ["store", "state", "logs"]
        .iter()
        .flat_map(|part| files_under(&home.join(part)))
    {
        let bytes = std::fs::read(&file).unwrap();
        let holds = |text: &str| {
            bytes
                .windows(text.len())
                .any(|part| part == text.as_bytes())
        };
        assert!(!holds(token) && !holds("run_token"), "{}", file.display());
    }
}
