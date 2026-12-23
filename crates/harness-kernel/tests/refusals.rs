//! Values that a ledger table refuses reach the client as `ERR_CONTRACT_RULE` with the field name, never as
//! `ERR_INTERNAL` and never with SQL text (decision 0002, point 7 of round 2). One refused value per table a
//! client can reach is tested through the socket.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use serde_json::{Value, json};

fn system(home: &Home) -> Client {
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    system
}

fn assert_refused_by_field(reply: &Value, field: &str) {
    assert_eq!(
        reply["error"]["data"]["code"],
        json!("ERR_CONTRACT_RULE"),
        "{reply}"
    );
    let text = reply["error"]["message"].as_str().expect("a message");
    assert!(
        text.starts_with(&format!("/{field}:")),
        "the field is named first: {reply}"
    );
    for word in [
        "CHECK",
        "UNIQUE",
        "NOT NULL",
        "constraint",
        "INSERT",
        "SELECT",
        "INTERNAL",
    ] {
        assert!(
            !text.contains(word),
            "no SQL text or internal word in {text:?}"
        );
    }
}

#[test]
fn an_entry_id_that_the_table_refuses_is_a_contract_rule_on_purpose() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let session =
        json!({"session_id": "session-one", "surface": "tui", "mode": "ask", "model_profile": "p"});
    let created = system.call("ledger.session_create", session);
    assert!(created.get("result").is_some(), "{created}");
    let entry = |body: &str| {
        json!({"session_id": "session-one", "entry_id": "entry-one", "turn_index": 1, "role": "user",
            "body": body})
    };
    let first = system.call("ledger.append_entry", entry("Καλημέρα"));
    assert!(first.get("result").is_some(), "{first}");
    let refused = system.call("ledger.append_entry", entry("Καλησπέρα"));
    assert_refused_by_field(&refused, "entry_id");
}

/// Reads have members without a contract type. Each is checked, and the refusal names it.
#[test]
fn a_member_of_a_read_that_is_out_of_range_is_named() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let digest = "ab".repeat(32);
    let range = |length: u64| json!({"sha256": digest, "project_id": "home", "length": length});
    for (method, params, code, member) in [
        (
            "store.get_blob",
            range((1 << 20) + 1),
            "ERR_SCHEMA_RANGE",
            "/length",
        ),
        (
            "run.events",
            json!({"run_id": "r", "follow": "yes"}),
            "ERR_SCHEMA_TYPE",
            "/follow",
        ),
        (
            "run.events",
            json!({"run_id": "r", "after_seq": -1}),
            "ERR_SCHEMA_RANGE",
            "/after_seq",
        ),
        (
            "run.events",
            json!({"run_id": "r", "limit": 501}),
            "ERR_SCHEMA_RANGE",
            "/limit",
        ),
    ] {
        let refused = system.call(method, params);
        assert_eq!(refused["error"]["data"]["code"], json!(code), "{refused}");
        let text = refused["error"]["message"].as_str().expect("a message");
        assert!(text.contains(member), "{member}: {refused}");
    }
}

/// A value that a contract refuses inside a write names the member too, so that the caller knows what to change.
#[test]
fn a_value_that_a_contract_refuses_is_named_by_its_member() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let flag = |id: &str, value: Value| {
        json!({"flag_id": id, "model_id": "*", "value": value,
            "default_value": {"kind": "switch", "value": false}, "proven_benefit": false,
            "evidence_run_id": null, "expected": null})
    };
    let good = json!({"kind": "switch", "value": true});
    let digest = "ab".repeat(32);
    let run = json!({"arena_run_id": "arun-1", "purpose": "validation", "arm": "candidate", "model_id": "model-a",
        "suite_id": "suite-1", "suite_sha256": digest, "started_utc": "2026-12-23T10:01:00.000Z",
        "settings": {}, "cache_state": "unknown", "attempts": []});
    let refused = system.call("arena.record_run", run);
    assert_eq!(refused["error"]["code"], json!(-32602), "{refused}");
    let text = refused["error"]["message"].as_str().expect("a message");
    assert!(text.contains("at /purpose"), "{refused}");
    for (params, field) in [
        (flag("Not A Flag", good), "at /flag_id"),
        (flag("lab.one", json!({"kind": "switch"})), "at /value"),
    ] {
        let refused = system.call("flags.set", params);
        assert_eq!(refused["error"]["code"], json!(-32602), "{refused}");
        let text = refused["error"]["message"].as_str().expect("a message");
        assert!(text.contains(field), "{field}: {refused}");
    }
}
