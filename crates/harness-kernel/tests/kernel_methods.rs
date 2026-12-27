//! `kernel.health`, `kernel.shutdown` and `kernel.resource_status` (Appendix B). Each is checked for its caller
//! kind, and shutdown is checked through the process: the answer comes first, then a clean exit and no socket.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use serde_json::json;
use std::time::{Duration, Instant};

#[test]
fn health_answers_the_owner_and_refuses_a_client_without_a_token() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    let health = owner.call("kernel.health", json!({}));
    assert_eq!(health["result"]["status"], json!("ok"), "answer {health}");
    assert!(health["result"]["clients"].as_u64().unwrap_or(0) >= 1);
    let mut anonymous = Client::connect(&home.socket());
    anonymous.handshake(None);
    let refused = anonymous.call("kernel.health", json!({}));
    assert_eq!(refused["error"]["code"], json!(-32001), "answer {refused}");
}

#[test]
fn resource_status_reports_the_connections_and_the_free_space_to_the_system() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    let status = system.call("kernel.resource_status", json!({}));
    assert_eq!(
        status["result"]["max_clients"],
        json!(256),
        "answer {status}"
    );
    assert!(status["result"]["clients"].as_u64().unwrap_or(0) >= 1);
    assert!(
        status["result"]["free_bytes"].as_u64().unwrap_or(0) > 0,
        "free space is reported: {status}"
    );
}

#[test]
fn a_refused_shutdown_changes_nothing_and_an_owner_shutdown_exits_cleanly() {
    let home = Home::new();
    let mut kernel = start(&home);
    let mut anonymous = Client::connect(&home.socket());
    anonymous.handshake(None);
    let refused = anonymous.call("kernel.shutdown", json!({}));
    assert_eq!(refused["error"]["code"], json!(-32001), "answer {refused}");
    let mut still = Client::connect(&home.socket());
    still.handshake(None);
    assert_eq!(
        still.call("kernel.ping", json!({}))["result"]["pong"],
        json!(true),
        "still running"
    );

    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    let answer = owner.call("kernel.shutdown", json!({}));
    assert_eq!(
        answer["result"]["stopping"],
        json!(true),
        "the answer comes first: {answer}"
    );
    let deadline = Instant::now() + Duration::from_secs(120);
    let status = loop {
        if let Ok(Some(status)) = kernel.child.try_wait() {
            break status;
        }
        assert!(
            Instant::now() < deadline,
            "the kernel did not stop after kernel.shutdown"
        );
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(status.code(), Some(0), "a clean exit: {status:?}");
    assert!(
        !home.socket().exists(),
        "the socket is removed on a clean stop"
    );
}
