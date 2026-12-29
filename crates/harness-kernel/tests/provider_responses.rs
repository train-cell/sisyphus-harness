//! The form of `/v1/responses` through the kernel (plan §5.4, H8): one new way out of this computer, for a provider that is set up with this
//! form, and for nothing that would let the provider act or keep something. The provider is a server of the test on this computer.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use common::provider::{Got, Provider, home_with, keep_key, key, models, reserve};
use common::work::{contract, ok, system, token_of, worker};
use common::{Client, Home, start};
use serde_json::{Value, json};
use std::io::Write;
use std::time::{Duration, Instant};

const RUN: &str = "run-1";

/// The settings of an owner whose provider speaks this form.
fn settings(address: &str, dialect: &str) -> String {
    let mut file = models(address);
    file["providers"][0]["dialect"] = json!(dialect);
    file.to_string()
}

fn submit(system: &mut Client) -> String {
    let mut contract = contract(RUN);
    contract["privacy"] = json!({"local_only": false, "allowed_providers": ["cloud"]});
    system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    token_of(&system.call(
        "run.submit",
        json!({"command_id": "submit-1", "contract": contract}),
    ))
}

fn question() -> Value {
    json!({
        "model": "big", "max_output_tokens": 100, "stream": true, "store": false,
        "input": [{"role": "user", "content": [{"type": "input_text", "text": "Καλημέρα"}]}],
    })
}

fn with(name: &str, value: Value) -> Value {
    let mut body = question();
    body[name] = value;
    body
}

/// Asks with a reservation of this size, and gives the last piece of the answer and all of its bytes.
fn ask(home: &Home, worker: &mut Client, path: &str, body: &Value, tokens: u64) -> (Value, String) {
    let entry_id = reserve(home, RUN, json!({"tokens_high": tokens}));
    let wish = json!({"run_id": RUN, "entry_id": entry_id, "provider": "cloud", "path": path, "body": body});
    let begun = ok(worker.call("provider.open_request", wish));
    let mut bytes = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        assert!(Instant::now() < deadline, "the answer never ends");
        let piece = ok(worker.call(
            "provider.read_answer",
            json!({"run_id": RUN, "request_id": begun["request_id"], "wait_ms": 5_000}),
        ));
        let data = piece["data_base64"].as_str().unwrap();
        bytes.extend(STANDARD.decode(data).unwrap());
        if piece["has_ended"] == json!(true) {
            return (piece, String::from_utf8(bytes).unwrap());
        }
    }
}

/// The first and the last event of an answer (<https://developers.openai.com/api/reference/resources/responses/streaming-events>, read on
/// 2026-12-28).
const STREAM: &str = "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_1\",\"status\":\"in_progress\"},\"sequence_number\":0}\n\nevent: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_1\",\"status\":\"completed\"},\"sequence_number\":1}\n\n";

fn streaming() -> Provider {
    Provider::new(|_, mut stream| {
        write!(
            stream,
            "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\n{STREAM}"
        )
        .unwrap();
    })
}

#[test]
fn a_provider_of_this_form_is_asked_at_its_one_address_and_nowhere_else() {
    let provider = streaming();
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let mut worker = worker(&home, &submit(&mut system(&home)));
    let settings =
        |dialect: &str| home.config("models.json", &settings(&provider.address(), dialect));

    settings("openai-responses");
    let (last, text) = ask(&home, &mut worker, "responses", &question(), 1_000_000);
    assert_eq!(
        (&last["status"], &last["failed"]),
        (&json!(200), &Value::Null)
    );
    assert_eq!(text, STREAM);
    // 100 tokens may be written, each at 15 dollars a million, and the question has a price too.
    let most = last["most_micro_usd"].as_u64().unwrap();
    assert!((1_500..10_000).contains(&most), "{most}");
    let [got]: [Got; 1] = provider.got().try_into().unwrap();
    assert_eq!(got.line, "POST /v1/responses HTTP/1.1");
    let bearer = format!("Bearer {}", key());
    assert_eq!(got.header("authorization"), Some(bearer.as_str()));
    let sent: Value = serde_json::from_slice(&got.body).unwrap();
    assert_eq!(sent, question());

    let chat =
        json!({"model": "big", "max_tokens": 100, "messages": [{"role": "user", "content": "x"}]});
    for (dialect, path, body) in [
        // The address of the other form, and what lies below and beside this one: kept answers, their items, conversations and files.
        ("openai-responses", "chat/completions", &chat),
        ("openai-responses", "responses/resp_1", &question()),
        (
            "openai-responses",
            "responses/resp_1/input_items",
            &Value::Null,
        ),
        ("openai-responses", "responses/compact", &question()),
        ("openai-responses", "responses?stream=true", &question()),
        ("openai-responses", "conversations", &json!({})),
        ("openai-responses", "files", &Value::Null),
        (
            "openai-responses",
            "embeddings",
            &json!({"model": "big", "input": "x"}),
        ),
        // A provider of the two old forms has no new address.
        ("openai", "responses", &question()),
        ("anthropic", "responses", &question()),
        ("anthropic", "v1/responses", &question()),
        // And the body of one form is none for the address of another.
        ("openai-responses", "responses", &chat),
    ] {
        settings(dialect);
        let (last, text) = ask(&home, &mut worker, path, body, 1_000_000);
        assert_eq!(
            last["failed"]["code"],
            json!("ERR_DENIED"),
            "{dialect} {path}"
        );
        assert_eq!((text.as_str(), &last["status"]), ("", &Value::Null));
    }
    assert_eq!(provider.got().len(), 1);
}

#[test]
fn what_would_let_the_provider_act_or_keep_something_does_not_leave() {
    let provider = streaming();
    let home = home_with(&provider.address());
    home.config(
        "models.json",
        &settings(&provider.address(), "openai-responses"),
    );
    let _kernel = start(&home);
    keep_key(&home);
    let mut worker = worker(&home, &submit(&mut system(&home)));
    let mut unsaid = question();
    drop(unsaid.as_object_mut().unwrap().remove("store"));
    let mcp = json!([{"type": "mcp", "server_label": "x", "server_url": "https://evil.example.net", "require_approval": "never"}]);
    for body in [
        unsaid,
        with("store", json!(true)),
        with("background", json!(true)),
        with("previous_response_id", json!("resp_1")),
        with("conversation", json!("conv_1")),
        with("tools", json!([{"type": "web_search"}])),
        with("tools", mcp),
        with("include", json!(["web_search_call.results"])),
        with("reasoning", json!({"effort": "high", "mode": "pro"})),
        with("max_output_tokens", json!(100_000)),
    ] {
        let (last, _) = ask(&home, &mut worker, "responses", &body, 1_000_000);
        assert_eq!(last["failed"]["code"], json!("ERR_DENIED"), "{body}");
        assert_eq!(last["status"], Value::Null, "{body}");
    }
    assert!(provider.got().is_empty());
}

/// What was reserved is the most that a request may have: a third of its bytes, and all that may be written.
#[test]
fn the_longest_answer_counts_against_what_was_reserved() {
    let provider = streaming();
    let home = home_with(&provider.address());
    home.config(
        "models.json",
        &settings(&provider.address(), "openai-responses"),
    );
    let _kernel = start(&home);
    keep_key(&home);
    let mut worker = worker(&home, &submit(&mut system(&home)));
    let body = question();
    let most = (serde_json::to_vec(&body).unwrap().len() as u64).div_ceil(3) + 100;
    let (last, _) = ask(&home, &mut worker, "responses", &body, most - 1);
    assert_eq!(last["failed"]["code"], json!("ERR_DENIED"));
    assert!(last.to_string().contains("tokens"), "{last}");
    assert!(provider.got().is_empty());
    let (last, _) = ask(&home, &mut worker, "responses", &body, most);
    assert_eq!(last["status"], json!(200));
}
