//! A provider that is not one: a server on this computer that keeps each request and answers as the test says.

use super::work::{ok, system};
use super::{Client, Home};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// One request as it came over the wire.
#[derive(Debug, Clone, Default)]
pub struct Got {
    /// `POST /v1/chat/completions HTTP/1.1`
    pub line: String,
    /// Names in small letters.
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Got {
    pub fn header(&self, name: &str) -> Option<&str> {
        let mut found = self.headers.iter().filter(|(known, _)| known == name);
        let value = found.next().map(|(_, value)| value.as_str());
        assert!(found.next().is_none(), "{name} is there twice");
        value
    }
}

/// Reads one request. Nothing when the connection ends before it is whole.
pub fn read_request(stream: &mut dyn Read) -> Option<Got> {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader
        .read_line(&mut line)
        .ok()
        .filter(|count| *count > 0)?;
    let mut got = Got {
        line: line.trim_end().to_owned(),
        ..Got::default()
    };
    loop {
        let mut line = String::new();
        reader
            .read_line(&mut line)
            .ok()
            .filter(|count| *count > 0)?;
        let Some((name, value)) = line.trim_end().split_once(": ") else {
            break;
        };
        got.headers.push((name.to_lowercase(), value.to_owned()));
    }
    let length = got.header("content-length").map_or(0, |text| {
        text.parse().expect("the length of a request is a number")
    });
    got.body = vec![0; length];
    reader.read_exact(&mut got.body).ok()?;
    Some(got)
}

/// A whole answer with its length.
pub fn answer(status: &str, headers: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\n{headers}\r\n{body}",
        body.len()
    )
}

pub struct Provider {
    pub port: u16,
    got: Arc<Mutex<Vec<Got>>>,
}

impl Provider {
    /// Each request is answered by `play` on a thread of its own. The thread ends with the test.
    pub fn new(play: impl Fn(&Got, TcpStream) + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let port = listener.local_addr().expect("its number").port();
        let got: Arc<Mutex<Vec<Got>>> = Arc::default();
        let kept = Arc::clone(&got);
        let play = Arc::new(play);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (kept, play) = (Arc::clone(&kept), Arc::clone(&play));
                std::thread::spawn(move || {
                    let mut reading = stream.try_clone().expect("a second handle");
                    if let Some(request) = read_request(&mut reading) {
                        kept.lock().expect("the list").push(request.clone());
                        play(&request, stream);
                    }
                });
            }
        });
        Self { port, got }
    }

    /// Always the same answer.
    pub fn saying(text: String) -> Self {
        Self::new(move |_, mut stream| {
            stream.write_all(text.as_bytes()).expect("the answer");
        })
    }

    pub fn got(&self) -> Vec<Got> {
        self.got.lock().expect("the list").clone()
    }

    pub fn address(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
}

/// A key that is made up and put together from pieces.
pub fn key() -> String {
    format!("{}{}", "sk-example-", "q7".repeat(12))
}

/// The settings of an owner who has one provider, at this address.
pub fn models(address: &str) -> Value {
    json!({
        "providers": [{
            "id": "cloud", "dialect": "openai", "base_url": format!("{address}/v1"), "secret": "cloud-key",
            "models": [
                {"id": "big", "max_output_tokens": 1000, "price": {
                    "input_per_mtok": 3.0, "cached_input_per_mtok": 0.3, "output_per_mtok": 15.0, "as_of": "2026-12-01"
                }},
                {"id": "small"},
            ],
        }],
    })
}

/// A home whose owner has a provider at this address and allows it to cost money.
pub fn home_with(address: &str) -> Home {
    let home = Home::new();
    home.config("models.json", &models(address).to_string());
    home.config("limits.json", "{\"day\": {\"max_cost_usd\": null}}");
    home
}

pub fn keep_key(home: &Home) {
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    let wish = json!({"name": "cloud-key", "value": key()});
    ok(owner.call("trust.secret_set", wish));
}

pub fn question(text: &str) -> Value {
    json!({"model": "big", "max_tokens": 100, "stream": true, "messages": [{"role": "user", "content": text}]})
}

/// Reserves for one request to the big model, with more than it can use. `change` has the members that are different.
pub fn reserve(home: &Home, run_id: &str, change: Value) -> String {
    static ATTEMPT: AtomicU64 = AtomicU64::new(1);
    let mut system = system(home);
    let run = ok(system.call("run.get", json!({"run_id": run_id})));
    let mut wish = json!({
        "run_id": run_id, "lease_epoch": run["lease_epoch"], "attempt": ATTEMPT.fetch_add(1, Ordering::SeqCst),
        "provider_id": "cloud", "model_id": "big", "tokens_high": 1_000_000, "cost_usd_high": 1.0
    });
    let members = wish.as_object_mut().expect("an object");
    for (name, value) in change.as_object().expect("an object") {
        if name == "model_id" && value.is_null() {
            members.remove(name);
        } else {
            members.insert(name.clone(), value.clone());
        }
    }
    let entry = ok(system.call("guards.reserve", wish));
    entry["entry_id"].as_str().expect("its ID").to_owned()
}
