//! `kernel.ping`, `kernel.version` and the timing of the two fastest calls (decision 0002, Appendix B).
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use serde_json::json;
use std::time::Instant;

#[test]
fn kernel_ping_answers_a_client_without_a_token() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = Client::connect(&home.socket());
    client.handshake(None);
    let answer = client.call("kernel.ping", json!({}));
    assert_eq!(answer["result"]["pong"], json!(true), "answer {answer}");
}

#[test]
fn kernel_ping_answers_the_owner_with_the_owner_token() {
    let home = Home::new();
    let _kernel = start(&home);
    let owner = home.token("owner.token");
    let mut client = Client::connect(&home.socket());
    let reply = client.handshake(Some(&owner));
    assert_eq!(reply["result"]["protocol"]["major"], json!(1));
    let answer = client.call("kernel.ping", json!({}));
    assert_eq!(answer["result"]["pong"], json!(true));
}

#[test]
fn kernel_version_names_the_version_and_the_protocol() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = Client::connect(&home.socket());
    client.handshake(None);
    let answer = client.call("kernel.version", json!({}));
    assert_eq!(
        answer["result"]["server_version"],
        json!(env!("CARGO_PKG_VERSION"))
    );
    assert_eq!(
        answer["result"]["protocol"],
        json!({"major": 1, "minor": 0})
    );
}

fn percentile(sorted: &[f64], share: f64) -> f64 {
    let index = ((sorted.len() as f64 - 1.0) * share).round() as usize;
    sorted[index]
}

/// Prints the p50 and p95 of `kernel.ping` over 500 calls on one connection. The numbers are for the
/// build report; the test fails only when a call is not answered.
#[test]
fn kernel_ping_timing_is_measured_and_printed() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = Client::connect(&home.socket());
    client.handshake(None);
    let mut millis = Vec::with_capacity(500);
    for _ in 0..500 {
        let started = Instant::now();
        let answer = client.call("kernel.ping", json!({}));
        millis.push(started.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(answer["result"]["pong"], json!(true));
    }
    millis.sort_by(f64::total_cmp);
    println!(
        "kernel.ping over 500 calls: p50 {:.3} ms, p95 {:.3} ms",
        percentile(&millis, 0.50),
        percentile(&millis, 0.95)
    );
}

#[test]
fn a_permission_sized_call_is_timed_and_printed_beside_the_ping() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    let created = system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    assert!(created.get("result").is_some(), "session: {created}");
    let mut timings: Vec<f64> = Vec::new();
    for _ in 0..300 {
        let started = Instant::now();
        let answer = system.call("ledger.session_get", json!({"session_id": "sess-7"}));
        timings.push(started.elapsed().as_secs_f64() * 1000.0);
        assert!(answer.get("result").is_some(), "answer {answer}");
    }
    timings.sort_by(|a, b| a.total_cmp(b));
    println!(
        "ledger.session_get (system, one session) over 300 calls: p50 {:.3} ms, p95 {:.3} ms",
        percentile(&timings, 0.5),
        percentile(&timings, 0.95)
    );
    assert!(
        percentile(&timings, 0.95) < 1000.0,
        "a permission-sized call answers in under a second at p95"
    );
}
