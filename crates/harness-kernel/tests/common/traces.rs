//! A run with spans, a collector on this computer, and what the owner asks of the kernel about them.

use super::provider::Provider;
use super::work::{contract, ok, submitted, system};
use super::{Client, Home};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

pub const RUN: &str = "run-1";
pub const PREVIEW: &str = "trace.export_preview";
pub const EXPORT: &str = "trace.export_run";
pub const PATH: &str = "/v1/traces";

/// A home whose owner has set this address.
pub fn home_to(url: &str) -> Home {
    let home = Home::new();
    home.config("telemetry.json", &json!({"otlp": {"url": url}}).to_string());
    home
}

pub fn home_of(collector: &Provider) -> Home {
    home_to(&format!("{}{PATH}", collector.address()))
}

/// Waits until the collector has got so many requests.
pub fn until_it_has_got(collector: &Provider, count: usize) {
    let begun = Instant::now();
    while collector.got().len() < count {
        assert!(begun.elapsed() < Duration::from_secs(60), "it never came");
        std::thread::sleep(Duration::from_millis(20));
    }
}

pub fn owner(home: &Home) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token("owner.token")));
    client.wait_up_to(Duration::from_secs(90));
    client
}

pub fn span(id: &str, change: impl FnOnce(&mut Value)) -> Value {
    let mut span = json!({
        "span_id": id, "trace_id": RUN, "parent_span_id": null, "session_id": "sess-7", "turn_index": 0,
        "name": "harness.turn", "start_ns": 1_000, "end_ns": 2_500_000, "status": "OK",
        "attributes": {"turn_index": 0}, "events": [],
    });
    change(&mut span);
    span
}

pub fn write(home: &Home, spans: impl IntoIterator<Item = Value>) {
    let mut system = system(home);
    for span in spans {
        ok(system.call("ledger.write_span", span));
    }
}

/// The run with one turn.
pub fn with_a_turn(home: &Home) {
    submitted(&mut system(home), RUN);
    write(home, [span("turn-1", |_| {})]);
}

/// A run with more spans than one request holds.
pub fn with_many(home: &Home, count: usize) {
    submitted(&mut system(home), RUN);
    write(
        home,
        (0..count).map(|at| {
            span(&format!("turn-{at:04}"), |span| {
                span["start_ns"] = json!(at)
            })
        }),
    );
}

pub fn preview(owner: &mut Client) -> Value {
    ok(owner.call(PREVIEW, json!({"run_id": RUN})))
}

/// What a caller sends who has seen nothing: whole and well formed, with a digest that fits no body.
pub fn asked(method: &str) -> Value {
    if method == PREVIEW {
        return json!({"run_id": RUN});
    }
    json!({"run_id": RUN, "agreed_sha256": "0".repeat(64), "command_id": "export-0"})
}

/// The yes of the owner to what `preview` shows now.
pub fn send(owner: &mut Client, command_id: &str) -> Value {
    let seen = preview(owner);
    owner.call(EXPORT, yes_to(&seen, command_id))
}

pub fn yes_to(seen: &Value, command_id: &str) -> Value {
    json!({"run_id": RUN, "agreed_sha256": seen["sha256"], "command_id": command_id})
}

/// All spans of all bodies.
pub fn spans_in(bodies: &[Value]) -> Vec<Value> {
    bodies
        .iter()
        .flat_map(|body| {
            body["resourceSpans"][0]["scopeSpans"][0]["spans"]
                .as_array()
                .unwrap()
                .clone()
        })
        .collect()
}

pub fn hex_of(text: &str, bytes: usize) -> String {
    Sha256::digest(text.as_bytes())[..bytes]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// A run whose contract lets it leave this computer.
pub fn submitted_free(home: &Home) {
    let mut contract = contract(RUN);
    contract["privacy"] = json!({"local_only": false, "allowed_providers": []});
    let mut system = system(home);
    system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    ok(system.call(
        "run.submit",
        json!({"command_id": "submit-1", "contract": contract}),
    ));
    write(home, [span("turn-1", |_| {})]);
}
