//! The first message, the protocol major and the wire rules of the socket (decision 0002, "Socket protocol").
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use serde_json::{Value, json};
use std::io::Write;

fn assert_failure(message: &Value, code: i64, data_code: &str, id: Value) {
    assert!(
        message.get("result").is_none(),
        "expected a failure, got {message}"
    );
    let error = &message["error"];
    assert_eq!(error["code"], json!(code), "message {message}");
    assert_eq!(error["data"]["code"], json!(data_code), "message {message}");
    assert_eq!(message["id"], id, "message {message}");
}

#[test]
fn the_first_message_must_be_the_handshake() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = Client::connect(&home.socket());
    let answer = client.call("kernel.ping", json!({}));
    assert_failure(&answer, -32001, "ERR_UNAUTHENTICATED", json!("req-000001"));
    assert!(
        client.read_raw().is_none(),
        "the kernel closes the connection"
    );
}

#[test]
fn a_handshake_returns_the_protocol_the_version_and_the_offered_namespaces() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = Client::connect(&home.socket());
    let reply = client.handshake(None);
    let result = &reply["result"];
    assert_eq!(result["protocol"], json!({"major": 1, "minor": 0}));
    assert_eq!(result["server_version"], json!(env!("CARGO_PKG_VERSION")));
    let capabilities = result["capabilities"].as_array().expect("a list");
    assert!(
        capabilities.contains(&json!("kernel")),
        "capabilities {capabilities:?}"
    );
    for missing in ["trust", "guards", "codeidx", "tokenizer", "promotion"] {
        assert!(
            !capabilities.contains(&json!(missing)),
            "{missing} is not implemented, so it is not offered"
        );
    }
    let instance = result["instance_id"].as_str().expect("an instance id");
    assert!(!instance.is_empty() && instance.len() <= 128);
}

#[test]
fn another_protocol_major_is_refused_before_anything_else() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = Client::connect(&home.socket());
    let answer = client.handshake_as(2, None);
    assert_failure(&answer, -32600, "ERR_PROTOCOL_VERSION", json!("req-000001"));
    assert!(client.read_raw().is_none());
}

#[test]
fn a_foreign_token_is_refused_and_the_connection_is_closed() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = Client::connect(&home.socket());
    let answer = client.handshake(Some("v1.forged.payload-that-is-not-ours"));
    assert_failure(&answer, -32001, "ERR_UNAUTHENTICATED", json!("req-000001"));
    assert!(client.read_raw().is_none());
}

#[test]
fn a_line_that_is_not_json_is_answered_with_a_null_id_and_the_connection_stays_open() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = Client::connect(&home.socket());
    client.handshake(None);
    client.send_raw(r#"{"jsonrpc":"2.0","id":"x-1","method":"kernel.ping""#);
    let answer = client.read_message();
    assert_failure(&answer, -32700, "ERR_JSON_SYNTAX", Value::Null);
    client.send_raw(r#"{"λέξη":"καλημέρα", "jsonrpc":"2.0""#);
    let greek = client.read_message();
    assert_failure(&greek, -32700, "ERR_JSON_SYNTAX", Value::Null);
    let ping = client.call("kernel.ping", json!({}));
    assert_eq!(
        ping["result"]["pong"],
        json!(true),
        "the connection still works: {ping}"
    );
}

#[test]
fn a_duplicate_key_is_refused_before_any_field_is_used() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = Client::connect(&home.socket());
    client.handshake(None);
    client
        .send_raw(r#"{"jsonrpc":"2.0","id":"d-1","id":"d-2","method":"kernel.ping","params":{}}"#);
    let answer = client.read_message();
    assert_failure(&answer, -32700, "ERR_JSON_DUPLICATE_KEY", Value::Null);
}

#[test]
fn a_line_longer_than_four_mebibytes_is_refused_and_the_connection_is_closed() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = Client::connect(&home.socket());
    client.handshake(None);
    let mut writer = client.writer();
    // The kernel stops reading at the limit and closes, so the writer may see a broken pipe. That is
    // the expected end of this line, and the answer is read from the client.
    let long = vec![b'a'; (4 << 20) + 64];
    let writing = std::thread::spawn(move || {
        writer.write_all(&long).ok();
        writer.write_all(b"\n").ok();
    });
    let answer = client.next_answer();
    assert_failure(&answer, -32600, "ERR_JSON_SIZE", Value::Null);
    assert!(client.read_raw().is_none(), "the connection is closed");
    writing.join().ok();
}

#[test]
fn an_envelope_that_breaks_the_schema_answers_with_its_code_and_the_request_id() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = Client::connect(&home.socket());
    client.handshake(None);
    let answer = client.call_with(json!({"jsonrpc": "2.0", "method": "kernel.ping", "id": "e-8"}));
    assert_failure(&answer, -32600, "ERR_SCHEMA_REQUIRED", json!("e-8"));
    let answer = client.call_with(
        json!({"jsonrpc": "2.0", "method": "kernel.ping", "params": {}, "id": "e-9", "extra": 1}),
    );
    assert_failure(&answer, -32600, "ERR_SCHEMA_UNKNOWN_FIELD", json!("e-9"));
}
