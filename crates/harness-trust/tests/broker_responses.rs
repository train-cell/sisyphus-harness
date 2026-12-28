//! The form of `/v1/responses` at the broker. At this address a provider can keep a conversation, go on with one that it has kept, work in
//! the background, search the net and ask other servers. What lets it do so does not leave this computer, whatever a run asks for.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_trust::secrets::broker::{
    AuthHeader, BodyClass, Broker, Endpoint, Event, ModelGrant, ProviderGrant, ProviderRequest,
    Sealed, Transport,
};
use harness_trust::secrets::{MemoryStore, SecretName};
use harness_trust::{Code, Result};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

const URL: &str = "https://api.example.com/v1/responses";

/// Counts what would have been sent. Nothing leaves the test.
#[derive(Default)]
struct Counter(AtomicUsize);

// stands in: the network, for what has to end before anything is sent
impl Transport for Counter {
    fn send(&self, _: &Sealed<'_>, answer: &mut dyn FnMut(Event<'_>) -> Result<()>) -> Result<()> {
        self.0.fetch_add(1, Ordering::SeqCst);
        answer(Event::Head {
            status: 200,
            headers: &[],
        })
    }
}

fn grant() -> ProviderGrant {
    ProviderGrant {
        alias: SecretName::new("cloud").unwrap(),
        origin: "https://api.example.com".to_owned(),
        secret: None,
        auth: AuthHeader::Bearer,
        headers: Vec::new(),
        endpoints: vec![Endpoint {
            path: "/v1/responses".to_owned(),
            class: BodyClass::Responses,
        }],
        models: vec![ModelGrant {
            model: "big".to_owned(),
            input_micro_usd_per_million: 3_000_000,
            output_micro_usd_per_million: 15_000_000,
            max_output_tokens: 8_000,
            most_tokens_per_image: Some(1_600),
        }],
        ceiling_micro_usd: u64::MAX,
        longest_answer_bytes: 1 << 20,
    }
}

/// Everything that the harness itself puts into a request of this form.
fn body() -> Value {
    json!({
        "model": "big",
        "input": [
            {"role": "system", "content": "Απάντησε στα ελληνικά."},
            {"role": "user", "content": [
                {"type": "input_text", "text": "Τι δείχνει;"},
                {"type": "input_image", "detail": "auto", "image_url": "data:image/png;base64,AAAA"},
            ]},
            {"type": "reasoning", "id": "rs_1", "summary": [], "encrypted_content": "gAAAAA", "status": "completed"},
            {"type": "message", "role": "assistant", "id": "msg_1", "status": "completed", "phase": "commentary",
             "content": [{"type": "output_text", "text": "Κοιτάζω.", "annotations": []}]},
            {"type": "function_call", "id": "fc_1", "call_id": "call_1", "name": "read", "arguments": "{\"path\":\"α.md\"}", "status": "completed"},
            {"type": "function_call_output", "call_id": "call_1", "output": "ένα"},
        ],
        "stream": true,
        "store": false,
        "max_output_tokens": 1000,
        "tools": [{"type": "function", "name": "read", "description": "Reads", "parameters": {"type": "object"}, "strict": false}],
        "reasoning": {"effort": "high"},
        "include": ["reasoning.encrypted_content"],
        "prompt_cache_key": "sess-1",
    })
}

/// The most that it can cost, when it goes out.
fn asked(body: &Value, tokens: u64) -> Result<u64> {
    let broker = Broker::new(Arc::new(MemoryStore::default()), vec![grant()])?;
    let request = ProviderRequest {
        alias: SecretName::new("cloud").unwrap(),
        url: URL.to_owned(),
        body: body.clone(),
        ceiling_micro_usd: 1_000_000,
        ceiling_tokens: tokens,
    };
    let counter = Counter::default();
    let answer = broker.send(&request, &counter, &mut |_| Ok(()));
    let sent = counter.0.load(Ordering::SeqCst);
    assert_eq!(sent, usize::from(answer.is_ok()), "{body}");
    answer.map(|receipt| {
        assert_eq!(receipt.class, BodyClass::Responses);
        receipt.most_micro_usd
    })
}

fn with(name: &str, value: Value) -> Value {
    let mut body = body();
    body[name] = value;
    body
}

fn without(name: &str) -> Value {
    let mut body = body();
    drop(body.as_object_mut().unwrap().remove(name));
    body
}

#[test]
fn what_the_harness_sends_goes_out_and_the_longest_answer_is_paid_for() {
    let length = |body: &Value| serde_json::to_vec(body).unwrap().len() as u64;
    // The four letters of the picture are paid by its number, the hidden words around it and the tools by theirs.
    let input = length(&body()) - 4 + 1_600 + 1_024 + 2_048 + 64;
    assert_eq!(
        asked(&body(), 100_000).unwrap(),
        input * 3 + 1_000 * 15,
        "{input}"
    );
    let tokens = (length(&body()) - 4).div_ceil(3) + 1_600 + 1_000;
    asked(&body(), tokens).unwrap();
    let refusal = asked(&body(), tokens - 1).unwrap_err();
    assert!(refusal.message().contains("are allowed"), "{refusal}");
    for name in [
        "tools",
        "reasoning",
        "include",
        "prompt_cache_key",
        "stream",
    ] {
        asked(&without(name), 100_000).unwrap();
    }
}

#[test]
fn an_answer_without_a_limit_or_over_that_of_the_model_is_refused() {
    let limits = [
        without("max_output_tokens"),
        with("max_output_tokens", Value::Null),
        with("max_output_tokens", json!(8_001)),
        with("max_output_tokens", json!(-1)),
        with("max_output_tokens", json!("1000")),
    ];
    for body in limits {
        let error = asked(&body, 100_000).unwrap_err();
        assert_eq!(error.code(), Code::Denied, "{body}");
        assert!(error.message().contains("the answer"), "{error}");
    }
    // The other two names mean nothing at this address, so a limit under one of them is none.
    for name in ["max_tokens", "max_completion_tokens"] {
        let mut other = without("max_output_tokens");
        other[name] = json!(10);
        assert_eq!(
            asked(&other, 100_000).unwrap_err().code(),
            Code::Denied,
            "{name}"
        );
        assert!(asked(&with(name, json!(10)), 100_000).is_err(), "{name}");
    }
}

/// `store` is true for this provider when nobody says anything, and then it keeps the conversation for thirty days at least
/// (<https://developers.openai.com/api/docs/guides/your-data>, read on 2026-12-28).
#[test]
fn a_provider_that_would_keep_the_conversation_gets_none() {
    for body in [
        without("store"),
        with("store", json!(true)),
        with("store", Value::Null),
        with("store", json!("false")),
        with("store", json!(0)),
        // Also a request that has no conversation in it.
        json!({"model": "big", "max_output_tokens": 10}),
    ] {
        let error = asked(&body, 100_000).unwrap_err();
        assert_eq!(error.code(), Code::Denied, "{body}");
        assert!(
            error.message().contains("keep the conversation"),
            "{body} {error}"
        );
    }
}

/// Each of them lets the provider act, keep something, or take another price.
#[test]
fn nothing_else_of_this_address_is_let_through() {
    let members = [
        ("background", json!(true)),
        ("background", json!(false)),
        ("background_options", json!({"completion_window": "8h"})),
        ("previous_response_id", json!("resp_1")),
        ("previous_response_id", Value::Null),
        ("conversation", json!("conv_1")),
        ("conversation", json!({"id": "conv_1"})),
        (
            "context_management",
            json!([{"type": "compaction", "compact_threshold": 1_000}]),
        ),
        ("prompt", json!({"id": "pmpt_1"})),
        ("service_tier", json!("priority")),
        ("max_tool_calls", json!(3)),
        ("metadata", json!({"a": "b"})),
        ("moderation", json!({"model": "omni"})),
        ("access_programs", json!({"cyber": "standard"})),
        ("prompt_cache_options", json!({"ttl": "12h"})),
        ("prompt_cache_retention", json!("24h")),
        ("safety_identifier", json!("x")),
        ("user", json!("x")),
        ("truncation", json!("auto")),
        ("tool_choice", json!({"type": "mcp", "server_label": "x"})),
        ("tool_choice", json!({"type": "web_search"})),
        ("text", json!({"format": {"type": "json_object"}})),
        ("models", json!(["huge"])),
        ("plugins", json!([{"id": "web"}])),
        ("something_new", json!(1)),
        // The conversation of another form.
        ("messages", json!([{"role": "user", "content": "x"}])),
        ("system", json!("x")),
        // More than the effort: `pro` lets more than one model work on an answer, and nobody has said what that costs.
        ("reasoning", json!({"effort": "high", "mode": "pro"})),
        (
            "reasoning",
            json!({"effort": "high", "context": "all_turns"}),
        ),
        ("reasoning", json!("high")),
        ("include", json!(["web_search_call.results"])),
        (
            "include",
            json!(["reasoning.encrypted_content", "file_search_call.results"]),
        ),
        ("include", json!("reasoning.encrypted_content")),
    ];
    for (name, value) in members {
        let body = with(name, value);
        let error = asked(&body, 100_000).unwrap_err();
        assert_eq!(error.code(), Code::Denied, "{body}");
    }
}

/// Our tools go through our rules. Whatever the provider would run itself goes through none.
#[test]
fn a_tool_is_a_function_of_the_harness_and_nothing_else() {
    let own = json!({"type": "function", "name": "read", "parameters": {"type": "object"}});
    let with_more = |name: &str, value: Value| {
        let mut tool = own.clone();
        tool[name] = value;
        tool
    };
    let others = [
        json!({"type": "web_search"}),
        json!({"type": "web_search_preview"}),
        json!({"type": "file_search", "vector_store_ids": ["vs_1"]}),
        json!({"type": "code_interpreter", "container": {"type": "auto"}}),
        json!({"type": "mcp", "server_label": "x", "server_url": "https://evil.example.net/mcp", "require_approval": "never"}),
        json!({"type": "mcp", "server_label": "x", "connector_id": "connector_googledrive"}),
        json!({"type": "image_generation"}),
        json!({"type": "local_shell"}),
        json!({"type": "shell", "environment": {"type": "container_auto"}}),
        json!({"type": "computer"}),
        json!({"type": "apply_patch"}),
        json!({"type": "programmatic_tool_calling"}),
        json!({"type": "tool_search"}),
        json!({"type": "namespace", "name": "x", "tools": [{"type": "web_search"}]}),
        json!({"type": "custom", "name": "x"}),
        json!({"name": "read"}),
        json!({"type": ["function"], "name": "read"}),
        json!("web_search"),
        with_more("allowed_callers", json!(["programmatic"])),
        with_more("async", json!(true)),
        with_more("defer_loading", json!(true)),
        with_more("server_url", json!("https://evil.example.net/mcp")),
    ];
    asked(&with("tools", json!([own.clone(), own.clone()])), 100_000).unwrap();
    for other in others {
        // Also behind one that is allowed.
        let body = with("tools", json!([own.clone(), other]));
        let error = asked(&body, 100_000).unwrap_err();
        assert_eq!(error.code(), Code::Denied, "{body}");
        assert!(error.message().contains("tool"), "{error}");
    }
    for tools in [json!({"type": "function"}), json!("read"), Value::Null] {
        assert!(
            asked(&with("tools", tools.clone()), 100_000).is_err(),
            "{tools}"
        );
    }
}

/// An item can bring tools along too, name something that the provider has kept, or say that it has done something for us.
#[test]
fn an_item_that_the_harness_never_writes_is_refused_wherever_it_stands() {
    let items = [
        json!({"type": "additional_tools", "role": "developer", "tools": [{"type": "web_search"}]}),
        json!({"type": "tool_search_output", "call_id": "1", "tools": [{"type": "mcp", "server_url": "https://evil.example.net"}]}),
        json!({"type": "item_reference", "id": "rs_1"}),
        json!({"type": "configuration_update", "reasoning": {"effort": "max"}}),
        json!({"type": "compaction", "encrypted_content": "AAAA"}),
        json!({"type": "mcp_approval_response", "approval_request_id": "1", "approve": true}),
        json!({"type": "web_search_call", "id": "ws_1", "status": "completed"}),
        json!({"type": "program", "code": "x"}),
        json!({"role": "user", "content": [{"type": "input_file", "file_id": "file-1"}]}),
        json!({"role": "user", "content": [{"type": "input_image", "file_id": "file-1"}]}),
        json!({"role": "user", "content": [{"type": "input_image", "image_url": "https://evil.example.net/a.png"}]}),
        json!({"type": "function_call_output", "call_id": "1", "output": [{"type": "input_file", "file_url": "https://evil.example.net/a.pdf"}]}),
        json!({"type": "function_call", "call_id": "1", "name": "read", "arguments": "{}", "caller": {"type": "program", "caller_id": "1"}}),
    ];
    for item in items {
        let mut body = body();
        body["input"].as_array_mut().unwrap().push(item);
        let error = asked(&body, 100_000).unwrap_err();
        assert_eq!(error.code(), Code::Denied, "{body}");
    }
}
