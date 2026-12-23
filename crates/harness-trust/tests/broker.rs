//! A caller names a provider and never sees its key. The transport of these tests is a real one on the loopback address.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_trust::secrets::broker::{
    AuthHeader, BodyClass, Broker, Endpoint, Event, ModelGrant, ProviderGrant, ProviderRequest,
    Sealed, Shown, Transport,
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
    }
}

/// Counts what would have been sent. Nothing leaves the test.
#[derive(Default)]
struct Counter(AtomicUsize);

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
    // No token is shorter than one byte, so the body cannot have more tokens than bytes.
    assert_eq!(
        asked(|_| {}, &request(URL, body)).unwrap(),
        bytes * 3 + 1000 * 15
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
    let changes: [fn(&mut ProviderGrant); 16] = [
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

/// A transport that says too much, sends no head, or never stops.
struct Wrong(u8);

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
