//! Commands in the sandbox of one run: a wish, the yes of the owner, and what came of it.

use super::machine::{decision, ok, shell};
use super::{Client, Home};
use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, Instant};

pub const RUN: &str = "run-1";

pub fn wish(id: &str, lease: i64, text: &str) -> Value {
    json!({"command_id": id, "run_id": RUN, "lease_epoch": lease, "request": shell(text), "wall_ms": 60_000})
}

pub fn text_of(client: &mut Client, output: &Value) -> String {
    let request = json!({"sha256": output["sha256"], "project_id": super::machine::PROJECT});
    let blob = ok(client, "store.get_blob", request);
    let hex = blob["data_hex"].as_str().unwrap().to_owned();
    let bytes: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
        .collect();
    assert_eq!(blob["total"], output["bytes"]);
    String::from_utf8(bytes).unwrap()
}

pub fn effects(client: &mut Client) -> Vec<Value> {
    let review = ok(client, "run.review", json!({"run_id": RUN}));
    review["effects"].as_array().unwrap().clone()
}

/// A yes of the owner for this command.
pub fn approved(home: &Home, id: &str, lease: i64, text: &str) -> Value {
    let wish = wish(id, lease, text);
    let question = ok(&mut home.system(), "trust.approval_create", wish);
    let approval_id = question["approval"]["approval_id"].clone();
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        decision(&approval_id, true, 0),
    );
    approval_id
}

pub fn wait_for(path: &Path) {
    let deadline = Instant::now() + Duration::from_secs(120);
    while !path.exists() {
        assert!(Instant::now() < deadline, "{} never came", path.display());
        std::thread::sleep(Duration::from_millis(20));
    }
}
