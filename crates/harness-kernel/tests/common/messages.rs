//! Messages of a run to a server of tools, which the kernel carries (`mcp.open_request`), and what the server has said to them.

use super::work::{contract, ok, system, token_of};
use super::{Client, Home};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

/// The rules are those of a project, so its folder has to be there.
pub fn submit(
    home: &Home,
    project: &Path,
    run_id: &str,
    change: impl FnOnce(&mut Value),
) -> String {
    submit_as("user", home, project, run_id, change)
}

pub fn submit_as(
    origin: &str,
    home: &Home,
    project: &Path,
    run_id: &str,
    change: impl FnOnce(&mut Value),
) -> String {
    let mut system = system(home);
    let mut contract = contract(run_id);
    contract["privacy"] = json!({"local_only": false, "allowed_providers": []});
    contract["tool_classes"] = json!(["read", "mcp"]);
    contract["project"]["root"] = json!(project.canonicalize().unwrap());
    change(&mut contract);
    system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    token_of(&system.call(
        "run.submit",
        json!({"command_id": format!("submit-{run_id}"), "contract": contract, "origin_id": origin}),
    ))
}

pub fn message(run_id: &str, address: &str) -> Value {
    json!({
        "run_id": run_id, "server": "tickets", "resource": format!("{address}/mcp"), "way": "POST",
        "headers": [{"name": "accept", "value": "application/json"}], "body": "{\"jsonrpc\":\"2.0\"}"
    })
}

/// The last piece, and everything that came.
pub fn all_of(worker: &mut Client, run_id: &str, begun: Value) -> (Value, String) {
    let id = ok(begun)["request_id"].clone();
    let until = Instant::now() + Duration::from_secs(30);
    let mut bytes = Vec::new();
    loop {
        assert!(Instant::now() < until, "the answer never ends");
        let piece = ok(worker.call(
            "mcp.read_answer",
            json!({"run_id": run_id, "request_id": id, "wait_ms": 5_000}),
        ));
        let data = piece["data_base64"].as_str().unwrap();
        bytes.extend(STANDARD.decode(data).unwrap());
        if piece["has_ended"] == json!(true) {
            return (piece, String::from_utf8(bytes).unwrap());
        }
    }
}

pub fn stands_in_a_file(folder: &Path, text: &str) -> bool {
    fs::read_dir(folder).unwrap().flatten().any(|entry| {
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            return stands_in_a_file(&entry.path(), text);
        }
        kind.is_file()
            && fs::read(entry.path())
                .unwrap()
                .windows(text.len())
                .any(|part| part == text.as_bytes())
    })
}
