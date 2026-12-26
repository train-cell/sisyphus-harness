//! A caller names a provider and never sees its key. The transport of these tests is a real one on the loopback address.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_trust::secrets::broker::{
    AuthHeader, BodyClass, Broker, Endpoint, Event, ModelGrant, ProviderGrant, ProviderRequest,
    Sealed, Shown, Transport, is_plain_address,
};
use harness_trust::secrets::{MemoryStore, Secret, SecretName, SecretStore};
use harness_trust::{Code, Result, TrustError};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

fn key() -> String {
    ["sk", "test", "Zx81QvLm2Rk09pTqWe"].join("-")
}

fn name(text: &str) -> SecretName {
    SecretName::new(text).unwrap()
}

fn store() -> Arc<MemoryStore> {
    let store = Arc::new(MemoryStore::default());
    store
        .set(
            &name("openrouter"),
            Secret::new(key().into_bytes()).unwrap(),
        )
        .unwrap();
    store
}

fn grant(origin: &str) -> ProviderGrant {
    ProviderGrant {
        alias: name("cloud"),
        origin: origin.to_owned(),
        secret: Some(name("openrouter")),
        auth: AuthHeader::Bearer,
        headers: vec![("anthropic-version".to_owned(), "2023-06-01".to_owned())],
        endpoints: vec![
            Endpoint {
                path: "/v1/messages".to_owned(),
                class: BodyClass::Chat,
            },
            Endpoint {
                path: "/v1/embeddings".to_owned(),
                class: BodyClass::Embedding,
            },
            Endpoint {
                path: "/v1/models".to_owned(),
                class: BodyClass::ModelList,
            },
        ],
        models: vec![ModelGrant {
            model: "example/model-1".to_owned(),
            input_micro_usd_per_million: 3_000_000,
            output_micro_usd_per_million: 15_000_000,
            max_output_tokens: 8_000,
            most_tokens_per_image: Some(4_784),
        }],
        ceiling_micro_usd: 200_000,
        longest_answer_bytes: 1 << 20,
    }
}

fn body() -> Value {
    json!({"model": "example/model-1", "max_tokens": 1000, "messages": [{"role": "user", "content": "Γεια σου"}]})
}

fn request(url: &str, body: Value) -> ProviderRequest {
    ProviderRequest {
        alias: name("cloud"),
        url: url.to_owned(),
        body,
        ceiling_micro_usd: 100_000,
        ceiling_tokens: 100_000,
    }
}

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

/// Whether a request goes out.
fn asked(change_grant: impl FnOnce(&mut ProviderGrant), request: &ProviderRequest) -> Result<u64> {
    let store = store();
    let mut grant = grant("https://api.example.com");
    change_grant(&mut grant);
    let broker = Broker::new(store.clone(), vec![grant])?;
    let counter = Counter::default();
    let answer = broker.send(request, &counter, &mut |_| Ok(()));
    assert_eq!(
        counter.0.load(Ordering::SeqCst),
        usize::from(answer.is_ok()),
        "a refused request was sent"
    );
    answer.map(|receipt| receipt.most_micro_usd)
}

const URL: &str = "https://api.example.com/v1/messages";

#[test]
fn a_right_request_goes_out_and_its_highest_cost_is_known() {
    let body = body();
    let bytes = serde_json::to_vec(&body).unwrap().len() as u64;
    // No token is shorter than one byte. The provider adds its own words around the messages.
    assert_eq!(
        asked(|_| {}, &request(URL, body)).unwrap(),
        (bytes + 1_024) * 3 + 1000 * 15
    );
    let list = request("https://api.example.com/v1/models", Value::Null);
    assert_eq!(asked(|_| {}, &list).unwrap(), 0);
    let embedding = json!({"model": "example/model-1", "input": ["καλημέρα"]});
    assert!(
        asked(
            |_| {},
            &request("https://api.example.com/v1/embeddings", embedding)
        )
        .unwrap()
            > 0
    );
}

#[test]
fn another_destination_is_refused() {
    for url in [
        "https://api.example.com.evil.example.net/v1/messages",
        "https://evil.example.net/v1/messages",
        "http://api.example.com/v1/messages",
        "https://api.example.com:8443/v1/messages",
        "https://api.example.com@evil.example.net/v1/messages",
        "https://user@api.example.com/v1/messages",
        "https://API.example.com/v1/messages",
        "https://api.example.com/v1/messages?next=https://evil.example.net",
        "https://api.example.com/v1/messages#x",
        "https://api.example.com/v1/messages/",
        "https://api.example.com/v1/../v1/messages",
        "https://api.example.com/v1/files",
        "https://api.example.com//v1/messages",
        "https://api.example.com/v1/messages\r\nx: y",
        "",
    ] {
        assert_eq!(
            asked(|_| {}, &request(url, body())).unwrap_err().code(),
            Code::Denied,
            "{url:?}"
        );
    }
    let mut other = request(URL, body());
    other.alias = name("other");
    assert_eq!(asked(|_| {}, &other).unwrap_err().code(), Code::Denied);
}

#[test]
fn another_model_another_body_or_a_higher_cost_is_refused() {
    let with = |change: fn(&mut Value)| {
        let mut body = body();
        change(&mut body);
        asked(|_| {}, &request(URL, body)).unwrap_err().code()
    };
    let changes: [fn(&mut Value); 23] = [
        |body| body["model"] = json!("example/model-2"),
        |body| body["model"] = json!("example/model-1:online"),
        |body| body["model"] = json!(["example/model-1"]),
        |body| drop(body.as_object_mut().unwrap().remove("model")),
        // Another model can answer instead, or a part of the work costs extra.
        |body| body["models"] = json!(["example/model-2"]),
        |body| body["route"] = json!("fallback"),
        |body| body["plugins"] = json!([{"id": "web"}]),
        |body| body["service_tier"] = json!("priority"),
        |body| body["tools"] = json!([{"type": "web_search_20250305", "name": "web_search"}]),
        |body| body["n"] = json!(2),
        // Without a limit nobody knows the cost.
        |body| drop(body.as_object_mut().unwrap().remove("max_tokens")),
        |body| body["max_tokens"] = json!(8_001),
        |body| body["max_tokens"] = json!(-1),
        |body| body["max_tokens"] = json!(10.5),
        |body| body["max_tokens"] = json!("1000"),
        |body| body["max_completion_tokens"] = json!(9_000),
        // Over the ceiling of this request, and inside the limit of the model.
        |body| body["max_tokens"] = json!(7_000),
        |body| body["store"] = json!(true),
        // The provider would load something of unknown size, from anywhere.
        |body| {
            body["messages"][0]["content"] = json!([{"type": "image_url", "image_url": {"url": "https://evil.example.net/a.png"}}])
        },
        |body| body["messages"][0]["content"] = json!([{"type": "image", "source": {"type": "url", "url": "HTTPS://evil.example.net/a.png"}}]),
        |body| {
            body["messages"][0]["content"] = json!([{"type": "input_file", "file_id": "file-1"}])
        },
        |body| *body = json!([1]),
        |body| *body = Value::Null,
    ];
    for (number, change) in changes.into_iter().enumerate() {
        assert_eq!(with(change), Code::Denied, "change {number}");
    }
    // A chat body is no body for embeddings, and a list of models has none at all.
    for url in [
        "https://api.example.com/v1/embeddings",
        "https://api.example.com/v1/models",
    ] {
        assert_eq!(
            asked(|_| {}, &request(url, body())).unwrap_err().code(),
            Code::Denied
        );
    }
    // The ceiling of the grant holds too.
    assert_eq!(
        asked(
            |grant| grant.ceiling_micro_usd = 15_000,
            &request(URL, body())
        )
        .unwrap_err()
        .code(),
        Code::Denied
    );
    // What an ordinary request has is allowed.
    let mut full = body();
    for (field, value) in [
        ("system", json!("Απάντησε στα ελληνικά")),
        ("temperature", json!(0.2)),
        ("stream", json!(true)),
        ("store", json!(false)),
        ("n", json!(1)),
        (
            "tools",
            json!([{"name": "read", "description": "x", "input_schema": {"properties": {"url": {"type": "string"}}}}, {"type": "function", "function": {"name": "x"}}]),
        ),
    ] {
        full[field] = value;
    }
    full["messages"][0]["content"] = json!([{"type": "text", "text": "δες το https://example.com"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}]);
    let call = json!({"role": "assistant", "content": [{"type": "tool_use", "id": "1", "name": "fetch", "input": {"url": "https://example.com"}}]});
    full["messages"].as_array_mut().unwrap().push(call);
    asked(|_| {}, &request(URL, full)).unwrap();
}

/// The highest number of tokens that go in, for a body with this content. A token costs one here and the answer nothing.
fn tokens(images: Option<u64>, change: impl FnOnce(&mut Value)) -> Result<u64> {
    let mut body = body();
    change(&mut body);
    let mut request = request(URL, body);
    request.ceiling_micro_usd = u64::MAX;
    let price = |grant: &mut ProviderGrant| {
        grant.ceiling_micro_usd = u64::MAX;
        grant.models[0].input_micro_usd_per_million = 1_000_000;
        grant.models[0].output_micro_usd_per_million = 0;
        grant.models[0].most_tokens_per_image = images;
    };
    asked(price, &request)
}

fn length(change: impl FnOnce(&mut Value)) -> u64 {
    let mut body = body();
    change(&mut body);
    serde_json::to_vec(&body).unwrap().len() as u64
}

/// Three ways to put a picture into a message.
fn pictures(data: &str) -> [Value; 3] {
    let url = format!("data:image/png;base64,{data}");
    [
        json!({"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": data}}),
        json!({"type": "image_url", "image_url": {"url": url, "detail": "high"}}),
        json!({"type": "input_image", "image_url": url}),
    ]
}

/// A plain picture of 8,000 by 8,000 has a few hundred bytes and costs thousands of tokens. A large file does not cost more.
#[test]
fn a_picture_costs_what_the_grant_says() {
    for size in [8, 200_000] {
        let data = "A".repeat(size);
        for picture in pictures(&data) {
            let part = |body: &mut Value| body["messages"][0]["content"] = json!([picture.clone()]);
            let rest = length(part) - size as u64;
            assert_eq!(
                tokens(Some(4_784), part).unwrap(),
                rest + 1_024 + 4_784,
                "{size}"
            );
            assert_eq!(tokens(Some(36_000), part).unwrap(), rest + 1_024 + 36_000);
            // A model without a number takes no pictures.
            assert_eq!(tokens(None, part).unwrap_err().code(), Code::Denied);
            // Also inside of the answer of a tool, of a document and of a result, and each of them.
            let deep = |body: &mut Value| {
                body["messages"] = json!([
                    {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "1", "content": [picture.clone(), picture.clone()]}]},
                    {"role": "user", "content": [{"type": "document", "source": {"type": "content", "content": [picture.clone()]}}]},
                    {"type": "function_call_output", "call_id": "1", "output": [picture.clone()]},
                    {"role": "tool", "tool_call_id": "1", "content": [picture.clone()]},
                ]);
            };
            let rest = length(deep) - 5 * size as u64;
            assert_eq!(tokens(Some(1_000), deep).unwrap(), rest + 1_024 + 5 * 1_000);
            assert_eq!(tokens(None, deep).unwrap_err().code(), Code::Denied);
        }
    }
    // What only says that it is a picture has no price.
    let wrong = [
        json!({"type": "image", "source": {"type": "base64", "media_type": "application/pdf", "data": "AAAA"}}),
        json!({"type": "image", "source": {"type": "base64", "media_type": "image/svg+xml", "data": "AAAA"}}),
        json!({"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "a text and no base64"}}),
        json!({"type": "image", "source": {"type": "file", "file_id": "f1"}}),
        json!({"type": "image", "source": {"type": "url", "media_type": "image/png", "data": "AAAA"}}),
        json!({"type": "image", "source": {"type": "url", "url": "https://example.com/a.png"}}),
        json!({"type": "image", "source": "AAAA"}),
        json!({"type": "image"}),
        json!({"type": "image_url", "image_url": {"url": "data:application/pdf;base64,AAAA"}}),
        json!({"type": "image_url", "image_url": {"url": "https://example.com/a.png"}}),
        json!({"type": "image_url"}),
        json!({"type": "input_image", "file_id": "f1"}),
        json!({"type": "input_image", "image_url": "data:image/png;base64,AAAA", "file_id": "f1"}),
    ];
    for part in wrong {
        let put = |body: &mut Value| body["messages"][0]["content"] = json!([part.clone()]);
        assert_eq!(
            tokens(Some(1), put).map_err(|error| error.code()),
            Err(Code::Denied),
            "{part}"
        );
    }
}

#[test]
fn what_a_provider_adds_by_itself_is_counted() {
    let least = |change: fn(&mut Value), added: u64| {
        assert_eq!(tokens(None, change).unwrap(), length(change) + added)
    };
    least(|_| {}, 1_024);
    // The hidden text for tools has up to 804 tokens at one provider; one small tool has 50 bytes.
    least(|body| body["tools"] = json!([]), 1_024);
    least(
        |body| body["tools"] = json!([{"name": "a", "input_schema": {"type": "object"}}]),
        1_024 + 2_048 + 64,
    );
    least(
        |body| body["tools"] = json!([{"name": "a"}, {"name": "b"}, {"name": "c"}]),
        1_024 + 2_048 + 3 * 64,
    );
    for name in ["output_config", "response_format", "text"] {
        let put = |body: &mut Value| body[name] = json!({"format": {"type": "json_schema"}});
        assert_eq!(
            tokens(None, put).unwrap(),
            length(put) + 1_024 + 1_024,
            "{name}"
        );
    }
    // Some models first write a character with its plain letters. This one has three bytes and becomes eighteen letters.
    let sign = "\u{fdfa}";
    let put = |body: &mut Value| body["messages"][0]["content"] = json!(sign.repeat(100));
    assert_eq!(
        tokens(None, put).unwrap(),
        length(put) + 1_024 + 100 * (33 - 3)
    );
    let greek = |body: &mut Value| body["messages"][0]["content"] = json!("Καλημέρα, ᾅδης ①");
    assert!(tokens(None, greek).unwrap() >= length(greek) + 1_024);
}

#[test]
fn a_part_that_nobody_can_price_is_refused() {
    let refused = [
        // A page of a document has a picture and all its text, and a small file can have hundreds of pages.
        json!({"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": "AAAA"}}),
        json!({"type": "document", "source": {"type": "url", "url": "https://example.com/a.pdf"}}),
        json!({"type": "document", "source": {"type": "text", "media_type": "application/pdf", "data": "AAAA"}}),
        json!({"type": "input_file", "filename": "a.pdf", "file_data": "data:application/pdf;base64,AAAA"}),
        json!({"type": "file", "file": {"filename": "a.pdf", "file_data": "data:application/pdf;base64,AAAA"}}),
        json!({"type": "input_audio", "input_audio": {"data": "AAAA", "format": "wav"}}),
        json!({"type": "video_url", "video_url": {"url": "data:video/mp4;base64,AAAA"}}),
        json!({"type": "container_upload", "file_id": "f1"}),
        json!({"type": "item_reference", "id": "msg_1"}),
        json!({"type": "server_tool_use", "id": "1", "name": "web_search", "input": {}}),
        json!({"type": "something_new", "text": "x"}),
        json!({"type": 1}),
        json!({"text": "no type"}),
        json!("a bare text"),
        json!({"type": "text", "text": "x", "file_id": "f1"}),
        json!({"type": "tool_result", "tool_use_id": "1", "content": [{"type": "input_audio", "input_audio": {"data": "AAAA"}}]}),
    ];
    for part in refused {
        let put = |body: &mut Value| body["messages"][0]["content"] = json!([part.clone()]);
        let error = tokens(Some(1_000), put).map_err(|error| error.code());
        assert_eq!(error, Err(Code::Denied), "{part}");
        if part["type"] != json!("text") {
            let put = |body: &mut Value| body["system"] = json!([part.clone()]);
            assert!(tokens(Some(1_000), put).is_err(), "{part}");
        }
    }
    // A message that names a stored recording.
    let stored = |body: &mut Value| body["messages"][0]["audio"] = json!({"id": "audio_1"});
    assert_eq!(tokens(None, stored).unwrap_err().code(), Code::Denied);
    let mut deep = json!([{"type": "text", "text": "x"}]);
    for _ in 0..200 {
        deep = json!([{"type": "tool_result", "tool_use_id": "1", "content": deep}]);
    }
    assert_eq!(
        tokens(None, |body| body["messages"][0]["content"] = deep)
            .unwrap_err()
            .code(),
        Code::Denied
    );
    // What a conversation of the harness has in it goes through, in all three forms.
    let conversation = json!([
        {"role": "system", "content": "Απάντησε στα ελληνικά"},
        {"role": "user", "content": [
            {"type": "text", "text": "δες το https://example.com", "cache_control": {"type": "ephemeral"}},
            {"type": "document", "title": "a", "source": {"type": "text", "media_type": "text/plain", "data": "κείμενο"}, "citations": {"enabled": true}},
            {"type": "search_result", "source": "https://example.com", "title": "a", "content": [{"type": "text", "text": "x"}]},
        ]},
        {"role": "assistant", "content": [
            {"type": "thinking", "thinking": "x", "signature": "AAAA"},
            {"type": "redacted_thinking", "data": "AAAA"},
            {"type": "tool_use", "id": "1", "name": "fetch", "input": {"url": "https://example.com", "type": "x", "file_id": "f1"}},
        ]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "1", "is_error": false, "content": "x"}]},
        {"role": "assistant", "content": null, "tool_calls": [{"id": "1", "type": "function", "function": {"name": "a", "arguments": "{}"}}]},
        {"role": "tool", "tool_call_id": "1", "content": "x"},
        {"type": "message", "id": "m", "status": "completed", "role": "assistant", "content": [{"type": "output_text", "text": "x", "annotations": []}, {"type": "refusal", "refusal": "x"}]},
        {"type": "reasoning", "id": "r", "summary": [{"type": "summary_text", "text": "x"}], "encrypted_content": "AAAA"},
        {"type": "function_call", "call_id": "1", "name": "a", "arguments": "{}"},
        {"type": "function_call_output", "call_id": "1", "output": [{"type": "input_text", "text": "x"}]},
    ]);
    tokens(None, |body| body["messages"] = conversation.clone()).unwrap();
    let responses = |body: &mut Value| {
        drop(body.as_object_mut().unwrap().remove("messages"));
        body["input"] = conversation.clone();
        body["instructions"] = json!("x");
    };
    // This interface keeps a conversation for thirty days unless it is told not to.
    assert_eq!(tokens(None, responses).unwrap_err().code(), Code::Denied);
    tokens(None, |body| {
        responses(body);
        body["store"] = json!(false);
    })
    .unwrap();
    // Texts and numbers of tokens are what a model for embeddings reads. A picture is something else.
    let embedding = |input: Value| {
        let body = json!({"model": "example/model-1", "input": input});
        asked(
            |_| {},
            &request("https://api.example.com/v1/embeddings", body),
        )
        .map_err(|error| error.code())
    };
    for input in [
        json!("x"),
        json!(["x", ""]),
        json!([1, 2]),
        json!([[1], [2]]),
    ] {
        embedding(input).unwrap();
    }
    for input in [
        json!([{"image": "AAAA"}]),
        json!({"text": "x"}),
        json!([["x"]]),
        json!([1.5]),
        Value::Null,
    ] {
        assert_eq!(embedding(input.clone()), Err(Code::Denied), "{input}");
    }
}

/// With money for more, so that only the limit of the model can stop it.
#[test]
fn the_limit_of_the_model_holds_whatever_the_budget_is() {
    let with = |name: &str, limit: u64| {
        let mut body = body();
        body[name] = json!(limit);
        let mut request = request(URL, body);
        request.ceiling_micro_usd = u64::MAX;
        asked(|grant| grant.ceiling_micro_usd = u64::MAX, &request).map_err(|error| error.code())
    };
    for name in ["max_tokens", "max_completion_tokens", "max_output_tokens"] {
        assert!(with(name, 8_000).unwrap() > 120_000, "{name}");
        assert_eq!(with(name, 8_001), Err(Code::Denied), "{name}");
    }
}

#[test]
fn a_body_with_the_key_in_it_does_not_leave() {
    let mut body = body();
    body["messages"][0]["content"] = json!(format!("my key is {}", &key()[..15]));
    let error = asked(|_| {}, &request(URL, body)).unwrap_err();
    assert_eq!(error.code(), Code::Denied);
    assert!(!error.to_string().contains(&key()[..9]));
}

#[test]
fn a_wrong_grant_is_refused_at_the_start() {
    let changes: [fn(&mut ProviderGrant); 17] = [
        |grant| grant.models[0].most_tokens_per_image = Some(0),
        |grant| grant.origin = "http://api.example.com".to_owned(),
        |grant| grant.origin = "http://localhost:1234".to_owned(),
        |grant| grant.origin = "https://api.example.com/".to_owned(),
        |grant| grant.origin = "https://user@api.example.com".to_owned(),
        |grant| grant.origin = "https://API.example.com".to_owned(),
        |grant| grant.origin = "https://".to_owned(),
        |grant| grant.origin = "ftp://api.example.com".to_owned(),
        |grant| grant.origin = "https://παράδειγμα.example".to_owned(),
        |grant| grant.endpoints[0].path = "v1".to_owned(),
        |grant| grant.endpoints[0].path = "/v1/../x".to_owned(),
        |grant| grant.endpoints[0].path = "/v1?x=1".to_owned(),
        |grant| grant.auth = AuthHeader::Named("Host".to_owned()),
        |grant| grant.auth = AuthHeader::Named("x-api-key: a\r\nb".to_owned()),
        |grant| {
            grant
                .headers
                .push(("authorization".to_owned(), "Bearer x".to_owned()))
        },
        |grant| {
            grant
                .headers
                .push(("x-a".to_owned(), "a\r\nb: c".to_owned()))
        },
        |grant| grant.models.push(grant.models[0].clone()),
    ];
    for (number, change) in changes.into_iter().enumerate() {
        let mut wrong = grant("https://api.example.com");
        change(&mut wrong);
        assert_eq!(
            Broker::new(store(), vec![wrong]).unwrap_err().code(),
            Code::InvalidInput,
            "change {number}"
        );
    }
    let twice = vec![
        grant("https://api.example.com"),
        grant("https://other.example.com"),
    ];
    assert_eq!(
        Broker::new(store(), twice).unwrap_err().code(),
        Code::InvalidInput
    );
    for right in [
        "http://127.0.0.1:1234",
        "http://[::1]:8080",
        "https://api.example.com:8443",
    ] {
        Broker::new(store(), vec![grant(right)]).unwrap();
    }
}

#[test]
fn a_missing_key_or_one_that_fits_no_header_stops_the_request() {
    let counter = Counter::default();
    let empty = Arc::new(MemoryStore::default());
    let broker = Broker::new(empty.clone(), vec![grant("https://api.example.com")]).unwrap();
    let error = broker
        .send(&request(URL, body()), &counter, &mut |_| Ok(()))
        .unwrap_err();
    assert_eq!(error.code(), Code::SecretMissing);
    empty
        .set(
            &name("openrouter"),
            Secret::new("κλειδί στα ελληνικά".as_bytes().to_vec()).unwrap(),
        )
        .unwrap();
    let error = broker
        .send(&request(URL, body()), &counter, &mut |_| Ok(()))
        .unwrap_err();
    assert_eq!(error.code(), Code::SecretInvalid);
    assert_eq!(counter.0.load(Ordering::SeqCst), 0);
}

/// Plain HTTP to a server of this test.
struct Loopback;

// stands in: the HTTPS client of the kernel, because a provider of a test has no certificate
impl Transport for Loopback {
    fn send(
        &self,
        request: &Sealed<'_>,
        answer: &mut dyn FnMut(Event<'_>) -> Result<()>,
    ) -> Result<()> {
        let failed = |error: std::io::Error| TrustError::new(Code::Internal, error.to_string());
        let rest = request.url().strip_prefix("http://").unwrap();
        let (host, path) = rest.split_at(rest.find('/').unwrap());
        let mut head =
            format!("{} {path} HTTP/1.1\r\nhost: {host}\r\n", request.method()).into_bytes();
        request.for_each_header(&mut |name, value| {
            head.extend_from_slice(name.as_bytes());
            head.extend_from_slice(b": ");
            head.extend_from_slice(value);
            head.extend_from_slice(b"\r\n");
        });
        head.extend_from_slice(
            format!("content-length: {}\r\n\r\n", request.body().len()).as_bytes(),
        );
        head.extend_from_slice(request.body());
        let mut stream = TcpStream::connect(host).map_err(failed)?;
        stream.write_all(&head).map_err(failed)?;
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        reader.read_line(&mut line).map_err(failed)?;
        let status = line.split(' ').nth(1).unwrap().parse().unwrap();
        let mut headers = Vec::new();
        loop {
            line.clear();
            reader.read_line(&mut line).map_err(failed)?;
            let Some((name, value)) = line.trim_end().split_once(": ") else {
                break;
            };
            headers.push((name.to_owned(), value.to_owned()));
        }
        answer(Event::Head {
            status,
            headers: &headers,
        })?;
        // Small pieces, so that the key is cut again and again.
        let mut piece = [0; 5];
        while let Ok(count @ 1..) = reader.read(&mut piece) {
            answer(Event::Data(&piece[..count]))?;
        }
        Ok(())
    }
}

/// Answers one request with a head and sends back all that it got.
fn echo(head: &'static str) -> (String, JoinHandle<String>) {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", server.local_addr().unwrap());
    let thread = std::thread::spawn(move || {
        let (mut stream, _) = server.accept().unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let (mut seen, mut length) = (String::new(), 0);
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            if let Some(number) = line.strip_prefix("content-length: ") {
                length = number.trim().parse().unwrap();
            }
            let is_end = line == "\r\n";
            seen.push_str(&line);
            if is_end {
                break;
            }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        seen.push_str(&String::from_utf8(body).unwrap());
        write!(stream, "{head}\r\nx-request-id: req-{key}\r\nset-cookie: a=b\r\ncontent-type: text/plain\r\n\r\n{seen}", key = key()).unwrap();
        seen
    });
    (origin, thread)
}

#[test]
fn the_key_arrives_at_the_provider_and_nowhere_else() {
    let (origin, server) = echo("HTTP/1.1 200 OK");
    let store = store();
    let broker = Broker::new(store.clone(), vec![grant(&origin)]).unwrap();
    let shown = Mutex::new((Vec::new(), Vec::new()));
    let receipt = broker
        .send(
            &request(&format!("{origin}/v1/messages"), body()),
            &Loopback,
            &mut |piece| {
                let mut shown = shown.lock().unwrap();
                match piece {
                    Shown::Head { status, headers } => {
                        assert_eq!(status, 200);
                        shown.0 = headers;
                    }
                    Shown::Data(data) => shown.1.extend(data),
                }
                Ok(())
            },
        )
        .unwrap();
    let seen = server.join().unwrap();
    assert!(seen.starts_with("POST /v1/messages HTTP/1.1\r\n"), "{seen}");
    assert!(seen.contains(&format!("\r\nauthorization: Bearer {}\r\n", key())));
    assert!(
        seen.contains("\r\nanthropic-version: 2023-06-01\r\n")
            && seen.contains("\r\ncontent-type: application/json\r\n")
    );
    let sent: Value = serde_json::from_str(seen.split("\r\n\r\n").nth(1).unwrap()).unwrap();
    assert_eq!(sent, body());

    let (headers, text) = shown.into_inner().unwrap();
    assert_eq!(
        String::from_utf8(text).unwrap(),
        seen.replace(&key(), "***")
    );
    assert_eq!(
        headers,
        [
            ("x-request-id".to_owned(), "req-***".to_owned()),
            ("content-type".to_owned(), "text/plain".to_owned())
        ]
    );
    // The record of the request is for the ledger.
    let record = serde_json::to_value(&receipt).unwrap();
    assert_eq!(record["alias"], "cloud");
    assert_eq!(record["model"], "example/model-1");
    assert_eq!(record["status"], 200);
    assert_eq!(
        record["request_bytes"],
        serde_json::to_vec(&body()).unwrap().len()
    );
    assert_eq!(record["answer_bytes"], seen.len());
    let printed = format!("{record} {receipt:?} {broker:?} {:?}", grant(&origin));
    assert!(!printed.contains(&key()[..9]), "{printed}");
}

#[test]
fn an_answer_that_leads_elsewhere_is_not_followed() {
    let (origin, server) =
        echo("HTTP/1.1 307 Temporary Redirect\r\nlocation: http://evil.example.net/");
    let store = store();
    let broker = Broker::new(store.clone(), vec![grant(&origin)]).unwrap();
    let mut pieces = 0;
    let error = broker
        .send(
            &request(&format!("{origin}/v1/messages"), body()),
            &Loopback,
            &mut |_| {
                pieces += 1;
                Ok(())
            },
        )
        .unwrap_err();
    server.join().unwrap();
    assert_eq!((error.code(), pieces), (Code::Denied, 0));
}

/// Nobody can look for a key in packed bytes, and what cannot be read is not handed on.
#[test]
fn a_packed_answer_is_refused_because_nobody_can_look_for_the_key_in_it() {
    for (coding, is_plain) in [
        ("content-encoding: gzip", false),
        ("Content-Encoding: br", false),
        (
            "content-encoding: identity\r\ncontent-encoding: zstd",
            false,
        ),
        ("content-encoding: identity, deflate", false),
        ("content-encoding: something-new", false),
        ("Content-Encoding: Identity", true),
        ("content-encoding: ", true),
    ] {
        let head: &'static str = format!("HTTP/1.1 200 OK\r\n{coding}").leak();
        let (origin, server) = echo(head);
        let broker = Broker::new(store(), vec![grant(&origin)]).unwrap();
        let mut pieces = 0;
        let answer = broker.send(
            &request(&format!("{origin}/v1/messages"), body()),
            &Loopback,
            &mut |_| {
                pieces += 1;
                Ok(())
            },
        );
        server.join().unwrap();
        if is_plain {
            assert!(answer.is_ok() && pieces > 0, "{coding}");
        } else {
            assert_eq!(answer.unwrap_err().code(), Code::Internal, "{coding}");
            assert_eq!(pieces, 0, "{coding}");
        }
    }
}

/// A transport that says too much, sends no head, or never stops.
struct Wrong(u8);

// stands in: a mistake in the HTTPS client of the kernel, which does not have it
impl Transport for Wrong {
    fn send(
        &self,
        request: &Sealed<'_>,
        answer: &mut dyn FnMut(Event<'_>) -> Result<()>,
    ) -> Result<()> {
        let mut seen = format!("{request:?} ");
        request.for_each_header(&mut |_, value| seen.push_str(&String::from_utf8_lossy(value)));
        match self.0 {
            0 => Err(TrustError::new(
                Code::Internal,
                format!("cannot send {seen}"),
            )),
            1 => answer(Event::Data(b"x")),
            2 => Ok(()),
            _ => {
                answer(Event::Head {
                    status: 200,
                    headers: &[],
                })?;
                let piece = vec![b'x'; 100_000];
                loop {
                    answer(Event::Data(&piece))?;
                }
            }
        }
    }
}

#[test]
fn a_transport_that_fails_tells_no_key() {
    let store = store();
    let broker = Broker::new(store.clone(), vec![grant("https://api.example.com")]).unwrap();
    let ask = |wrong: u8| {
        broker
            .send(&request(URL, body()), &Wrong(wrong), &mut |_| Ok(()))
            .unwrap_err()
    };
    let error = ask(0);
    assert_eq!(error.code(), Code::Internal);
    assert!(
        error.message().starts_with("cannot send") && error.message().contains("Bearer ***"),
        "{error}"
    );
    assert!(!error.message().contains(&key()[..9]), "{error}");
    for wrong in 1..=3 {
        assert_eq!(ask(wrong).code(), Code::Internal, "{wrong}");
    }
}

#[test]
fn a_local_provider_needs_no_key() {
    let (origin, server) = echo("HTTP/1.1 200 OK");
    let store = Arc::new(MemoryStore::default());
    let mut local = grant(&origin);
    local.secret = None;
    local.models[0].input_micro_usd_per_million = 0;
    local.models[0].output_micro_usd_per_million = 0;
    let broker = Broker::new(store.clone(), vec![local]).unwrap();
    let mut request = request(&format!("{origin}/v1/messages"), body());
    request.ceiling_micro_usd = 0;
    let receipt = broker.send(&request, &Loopback, &mut |_| Ok(())).unwrap();
    assert_eq!(receipt.most_micro_usd, 0);
    assert!(!server.join().unwrap().contains("authorization"));
}

/// A limit of tokens stands against the request before anybody has measured it: a third of its bytes, and everything that may be written.
#[test]
fn a_request_has_no_more_tokens_than_were_reserved_for_it() {
    for content in ["Γεια σου", "hello", "γεια hello ﬃ"] {
        let mut body = body();
        body["messages"][0]["content"] = json!(content);
        let bytes = serde_json::to_vec(&body).unwrap().len() as u64;
        let mut request = request(URL, body);
        request.ceiling_tokens = bytes.div_ceil(3) + 1000;
        assert!(asked(|_| {}, &request).is_ok(), "{content}");
        request.ceiling_tokens -= 1;
        let refusal = asked(|_| {}, &request).unwrap_err();
        assert!(refusal.message().contains("are allowed"), "{refusal}");
    }
    let mut list = request("https://api.example.com/v1/models", Value::Null);
    list.ceiling_tokens = 0;
    assert!(asked(|_| {}, &list).is_ok());
    let vector = json!({"model": "example/model-1", "input": "Γεια σου"});
    let bytes = serde_json::to_vec(&vector).unwrap().len() as u64;
    let mut embedding = request("https://api.example.com/v1/embeddings", vector);
    embedding.ceiling_tokens = bytes.div_ceil(3);
    assert!(asked(|_| {}, &embedding).is_ok());
    embedding.ceiling_tokens -= 1;
    assert!(asked(|_| {}, &embedding).is_err());
}

/// What goes without a grant (the spans of a run) follows the rule of the grants, so there are not two lists of odd addresses.
#[test]
fn an_address_without_a_grant_follows_the_rule_of_the_grants() {
    for (origin, path, is_plain) in [
        ("https://otel.example", "/v1/traces", true),
        ("https://otel.example:4318", "/v1/traces", true),
        ("https://10.0.0.5", "/traces", true),
        ("http://127.0.0.1:4318", "/v1/traces", true),
        ("http://[::1]:4318", "/v1/traces", true),
        ("http://otel.example", "/v1/traces", false),
        ("http://localhost:4318", "/v1/traces", false),
        ("http://127.0.0.1.otel.example", "/v1/traces", false),
        ("http://2130706433", "/v1/traces", false),
        ("https://a@otel.example.com", "/v1/traces", false),
        // A host that ends in a number is an address, and it has one spelling. The others lead to a number that nobody reads there.
        ("https://2130706433", "/v1/traces", false),
        ("https://0x7f000001", "/v1/traces", false),
        ("https://0x7f.0x1", "/v1/traces", false),
        ("https://0x", "/v1/traces", false),
        ("https://127.1", "/v1/traces", false),
        ("https://0300.0250.1.5", "/v1/traces", false),
        ("https://10.0.0.256:4318", "/v1/traces", false),
        ("https://otel.7", "/v1/traces", false),
        ("https://7.example", "/v1/traces", true),
        ("https://10.0.0.5.example", "/v1/traces", true),
        ("https://otel.0xyz", "/v1/traces", true),
        ("https://otel.example", "", false),
        ("https://otel.example", "/", false),
        ("https://otel.example", "/v1/../traces", false),
        ("https://otel.example", "/v1/traces?key=a", false),
        ("https://otel.example", "/v1/traces#a", false),
        ("https://otel.example", "/v1/%74races", false),
        ("https://otel.example", "/v1/traces\r\nx: y", false),
    ] {
        assert_eq!(is_plain_address(origin, path), is_plain, "{origin}{path}");
        let mut one = grant(origin);
        one.endpoints[0].path = path.to_owned();
        let is_granted = Broker::new(store(), vec![one]).is_ok();
        assert_eq!(is_granted, is_plain, "a grant for {origin}{path}");
    }
}
