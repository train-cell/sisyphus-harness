//! A run asks a provider through the kernel (plan §5.4 "Provider broker", Appendix B "Brokered use"). Each provider here is a server of
//! the test on this computer, and each key is made up and put together from pieces.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use common::kills::wait_death;
use common::provider::{Provider, answer, home_with, keep_key, key, models, question, reserve};
use common::work::{
    code_of, contract, moves, ok, receipt, submitted, system, token_of, until_lost, worker,
};
use common::{Client, Home, spawn_with_env, start, wait_for_socket};
use serde_json::{Value, json};
use std::io::{ErrorKind, Read, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

const RUN: &str = "run-1";

fn submit(system: &mut Client, run_id: &str, change: impl FnOnce(&mut Value)) -> String {
    let mut contract = contract(run_id);
    contract["privacy"] = json!({"local_only": false, "allowed_providers": ["cloud"]});
    change(&mut contract);
    system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    token_of(&system.call(
        "run.submit",
        json!({"command_id": format!("submit-{run_id}"), "contract": contract}),
    ))
}

/// A question with a reservation of its own.
fn ask(home: &Home, run_id: &str, body: Value) -> Value {
    let model = body["model"].clone();
    let entry_id = reserve(home, run_id, json!({"model_id": model}));
    json!({"run_id": run_id, "entry_id": entry_id, "provider": "cloud", "path": "chat/completions", "body": body})
}

fn begin(home: &Home, worker: &mut Client, run_id: &str, body: Value) -> String {
    let begun = ok(worker.call("provider.open_request", ask(home, run_id, body)));
    begun["request_id"].as_str().unwrap().to_owned()
}

fn read(worker: &mut Client, run_id: &str, request_id: &str, wait_ms: u64) -> Value {
    ok(worker.call(
        "provider.read_answer",
        json!({"run_id": run_id, "request_id": request_id, "wait_ms": wait_ms}),
    ))
}

/// Everything until the end: the last piece and all the bytes.
fn read_all(worker: &mut Client, run_id: &str, request_id: &str) -> (Value, String) {
    let mut bytes = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        assert!(Instant::now() < deadline, "the answer never ends");
        let piece = read(worker, run_id, request_id, 5_000);
        bytes.extend(
            STANDARD
                .decode(piece["data_base64"].as_str().unwrap())
                .unwrap(),
        );
        if piece["has_ended"] == json!(true) {
            return (piece, String::from_utf8(bytes).unwrap());
        }
    }
}

/// Whether anything below the home has this text, in any file.
fn stands_in_a_file(folder: &std::path::Path, text: &str) -> bool {
    std::fs::read_dir(folder).unwrap().flatten().any(|entry| {
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            return stands_in_a_file(&entry.path(), text);
        }
        kind.is_file()
            && std::fs::read(entry.path())
                .unwrap()
                .windows(text.len())
                .any(|part| part == text.as_bytes())
    })
}

#[test]
fn a_question_goes_out_with_the_key_and_the_answer_comes_back_without_it() {
    // The provider says the key again, once in a header and once in two halves with a pause between them.
    let provider = Provider::new(|_, mut stream| {
        let key = key();
        let (first, second) = key.split_at(15);
        write!(
            stream,
            "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nx-request-id: r-{key}\r\nset-cookie: a={key}\r\n\r\ndata: γεια {first}"
        )
        .unwrap();
        stream.flush().unwrap();
        std::thread::sleep(Duration::from_millis(200));
        write!(stream, "{second} τέλος\n\n").unwrap();
    });
    let home = home_with(&provider.address());
    let mut kernel = start(&home);
    keep_key(&home);
    let token = submit(&mut system(&home), RUN, |_| {});
    let mut worker = worker(&home, &token);
    let id = begin(&home, &mut worker, RUN, question("Καλημέρα"));
    let (last, text) = read_all(&mut worker, RUN, &id);
    assert_eq!(last["failed"], Value::Null);
    assert_eq!(last["status"], json!(200));
    assert_eq!(text, "data: γεια *** τέλος\n\n");
    assert_eq!(
        last["headers"],
        json!([
            {"name": "content-type", "value": "text/event-stream"},
            {"name": "x-request-id", "value": "r-***"},
        ])
    );
    // 100 tokens may be written, each at 15 dollars a million, and the question has a price too.
    let most = last["most_micro_usd"].as_u64().unwrap();
    assert!((1_500..10_000).contains(&most), "{most}");
    let [got] = provider.got().try_into().unwrap();
    assert_eq!(got.line, "POST /v1/chat/completions HTTP/1.1");
    assert_eq!(
        got.header("authorization"),
        Some(format!("Bearer {}", key()).as_str())
    );
    assert_eq!(got.header("content-type"), Some("application/json"));
    assert_eq!(got.header("cookie"), None);
    assert_eq!(
        serde_json::from_slice::<Value>(&got.body).unwrap(),
        question("Καλημέρα")
    );
    kernel.stop();
    assert!(!stands_in_a_file(&home.path(), &key()), "the key was kept");
    let log = std::fs::read_to_string(home.path().join("logs/kernel.log")).unwrap();
    assert!(log.contains("provider cloud answered status=200"), "{log}");
}

/// The store of the system is one for all homes of a person, so a key can be there that another home has stored. This home learns its name when
/// a run uses it first, because only what has a name here is taken out of what a command prints.
#[test]
fn a_key_that_another_home_has_stored_is_taken_out_of_texts_from_its_first_use() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    // As it is in a home that has never stored it.
    let names = home.path().join("secrets/names.json");
    std::fs::remove_file(&names).unwrap();
    let mut system = system(&home);
    let mut redacted = |text: &str| {
        let told = ok(system.call("trust.redact", json!({"text": text})));
        told["text"].as_str().unwrap().to_owned()
    };
    let text = format!("κλειδί: {}", key());
    assert_eq!(redacted(&text), text);
    // A name that has no key is not written down, however often somebody asks for it.
    let nobodys = json!({"name": "webhook.nobody", "id": "msg_1", "timestamp": "1", "body_base64": "", "signatures": "v1,AA=="});
    let answer = common::work::system(&home).call("trust.webhook_verify", nobodys);
    assert_ne!(code_of(&answer), "no code");
    assert!(!names.exists());

    let token = submit(&mut common::work::system(&home), RUN, |_| {});
    let mut worker = worker(&home, &token);
    let id = begin(&home, &mut worker, RUN, question("Καλημέρα"));
    read_all(&mut worker, RUN, &id);
    assert_eq!(redacted(&text), "κλειδί: ***");
    let mode = std::os::unix::fs::MetadataExt::mode(&std::fs::metadata(&names).unwrap());
    assert_eq!(mode & 0o777, 0o600);
}

/// Only what has a name in this list is taken out of a text, so no request gets a key while nobody can trust the list. A link is not followed,
/// and what stands there stays as it is.
#[test]
fn no_question_gets_a_key_while_the_list_of_names_cannot_be_trusted() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let token = submit(&mut system(&home), RUN, |_| {});
    let mut worker = worker(&home, &token);
    let names = home.path().join("secrets/names.json");
    let elsewhere = home.path().join("elsewhere.json");
    let nobody = r#"{"names":[]}"#;
    let put = |path: &std::path::Path, text: &str, mode: u32| {
        std::fs::write(path, text).unwrap();
        let mode = std::os::unix::fs::PermissionsExt::from_mode(mode);
        std::fs::set_permissions(path, mode).unwrap();
    };
    put(&elsewhere, nobody, 0o600);
    for how in ["cut off", "with another store", "open to others", "a link"] {
        std::fs::remove_file(&names).unwrap();
        match how {
            "cut off" => put(&names, r#"{"names":["#, 0o600),
            "with another store" => put(&names, r#"{"names":[],"kind":"vault"}"#, 0o600),
            "open to others" => put(&names, nobody, 0o644),
            _ => std::os::unix::fs::symlink(&elsewhere, &names).unwrap(),
        }
        let wish = ask(&home, RUN, question("Καλημέρα"));
        let said = worker.call("provider.open_request", wish);
        assert_eq!(code_of(&said), "ERR_SECRET_STORE", "{how}: {said}");
        for hidden in [key().as_str(), "cloud-key", home.path().to_str().unwrap()] {
            assert!(!said.to_string().contains(hidden), "{how}: {said}");
        }
    }
    assert_eq!(std::fs::read_to_string(&elsewhere).unwrap(), nobody);
    assert_eq!(provider.got().len(), 0);
}

#[test]
fn nothing_is_sent_that_the_contract_or_the_settings_do_not_allow() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let token = submit(&mut system, RUN, |_| {});
    let mut mine = worker(&home, &token);
    let with = |name: &str, value: Value| {
        let is_body = name == "body";
        let mut wish = ask(
            &home,
            RUN,
            if is_body {
                value.clone()
            } else {
                question("a")
            },
        );
        wish[name] = value;
        wish
    };
    // Refused at once.
    for (wish, code) in [
        (with("provider", json!("other")), "ERR_DENIED"),
        (with("provider", json!("Not A Name")), "ERR_DENIED"),
        (with("run_id", json!("run-2")), "ERR_DENIED"),
        (with("key", json!("x")), "ERR_SCHEMA_UNKNOWN_FIELD"),
    ] {
        let answer = mine.call("provider.open_request", wish);
        assert_eq!(code_of(&answer), code, "{answer}");
    }
    // Refused by the broker, before anything is sent.
    let mut other_model = question("a");
    other_model["model"] = json!("huge");
    let mut long = question("a");
    long["max_tokens"] = json!(100_000);
    let mut leaking = question("a");
    leaking["messages"][0]["content"] = json!(format!("my key is {}", key()));
    for wish in [
        with("path", json!("files")),
        with("path", json!("../v1/chat/completions")),
        with("path", json!("@example.com/chat")),
        with("body", other_model),
        with("body", long),
        with("body", leaking),
        with(
            "body",
            json!({"model": "big", "tools": [{"type": "web_search"}]}),
        ),
    ] {
        let begun = ok(mine.call("provider.open_request", wish.clone()));
        let id = begun["request_id"].as_str().unwrap();
        let (last, text) = read_all(&mut mine, RUN, id);
        assert_eq!(last["failed"]["code"], json!("ERR_DENIED"), "{wish}");
        assert_eq!((text.as_str(), &last["status"]), ("", &Value::Null));
        assert!(!last.to_string().contains(&key()));
    }
    // The provider of this test is on this computer, so no price is needed. Elsewhere it is, and the answer says what to do.
    let mut unpriced = question("a");
    unpriced["model"] = json!("small");
    let begun = ok(mine.call("provider.open_request", with("body", unpriced)));
    let (last, _) = read_all(&mut mine, RUN, begun["request_id"].as_str().unwrap());
    assert_eq!(last["status"], json!(200));
    home.config("models.json", &models("https://models.example").to_string());
    let mut unpriced = question("a");
    unpriced["model"] = json!("small");
    let answer = mine.call("provider.open_request", with("body", unpriced));
    assert_eq!(code_of(&answer), "ERR_PRICE_UNKNOWN");
    assert!(
        answer.to_string().contains("config/models.json"),
        "{answer}"
    );
    // Settings that somebody else could have written, or that are wrong, stop every request.
    home.config("models.json", "{\"providers\": [{\"id\": \"cloud\"}]}");
    let answer = mine.call("provider.open_request", ask(&home, RUN, question("a")));
    assert_eq!(code_of(&answer), "ERR_SETTINGS_INVALID");
    std::fs::remove_file(home.path().join("config/models.json")).unwrap();
    let answer = mine.call("provider.open_request", ask(&home, RUN, question("a")));
    assert_eq!(code_of(&answer), "ERR_DENIED");
    // Only the one request without a price has arrived.
    assert_eq!(provider.got().len(), 1);
}

#[test]
fn a_run_that_stays_here_or_has_no_money_asks_nobody_elsewhere() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with("https://models.example");
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let token = submit(&mut system, RUN, |contract| {
        contract["privacy"]["local_only"] = json!(true);
    });
    let mut stays = worker(&home, &token);
    let answer = stays.call("provider.open_request", ask(&home, RUN, question("a")));
    assert_eq!(code_of(&answer), "ERR_DENIED");
    assert!(answer.to_string().contains("stays on this computer"));
    // The same with a provider on this computer goes.
    home.config("models.json", &models(&provider.address()).to_string());
    let id = begin(&home, &mut stays, RUN, question("a"));
    let (last, text) = read_all(&mut stays, RUN, &id);
    assert_eq!((last["status"].as_u64(), text.as_str()), (Some(200), "{}"));
    let token = submit(&mut system, "run-2", |contract| {
        contract["caps"]["max_cost_usd"] = json!(0.001);
    });
    let mut poor = worker(&home, &token);
    let entry_id = reserve(&home, "run-2", json!({"cost_usd_high": 0.001}));
    let begun = ok(poor.call(
        "provider.open_request",
        json!({"run_id": "run-2", "entry_id": entry_id, "provider": "cloud", "path": "chat/completions", "body": question("a")}),
    ));
    let id = begun["request_id"].as_str().unwrap();
    let (last, _) = read_all(&mut poor, "run-2", id);
    assert_eq!(last["failed"]["code"], json!("ERR_DENIED"));
    assert!(last.to_string().contains("1000 are allowed"), "{last}");
    assert_eq!(provider.got().len(), 1);
}

#[test]
fn a_redirect_is_not_followed_and_the_key_goes_nowhere_else() {
    let elsewhere = Provider::saying(answer("200 OK", "", "{}"));
    let target = elsewhere.address();
    for status in ["301 Moved", "302 Found", "307 Temporary", "308 Permanent"] {
        let to = format!("location: {target}/v1/chat/completions\r\n");
        let provider = Provider::saying(answer(status, &to, "{}"));
        let home = home_with(&provider.address());
        let _kernel = start(&home);
        keep_key(&home);
        let token = submit(&mut system(&home), RUN, |_| {});
        let mut worker = worker(&home, &token);
        let id = begin(&home, &mut worker, RUN, question("a"));
        let (last, _) = read_all(&mut worker, RUN, &id);
        assert!(!last.to_string().contains(&target), "{last}");
        assert_ne!(last["status"], json!(200));
        assert_eq!(provider.got().len(), 1);
    }
    assert!(elsewhere.got().is_empty());
}

/// Both are instructions to whoever asks again: how long to wait to the millisecond, and whether to ask again at all. They hold nothing of
/// the owner, and what a provider writes into them goes through the redactor as in every header.
#[test]
fn what_a_provider_says_about_asking_again_comes_through_and_no_other_word_beside_it() {
    let said = format!(
        "Retry-After-Ms: 1500\r\nX-Should-Retry: false {key}\r\nx-should-retry-too: a\r\nretry-after-msx: b\r\nset-cookie: c={key}\r\nserver: d\r\n",
        key = key()
    );
    let provider = Provider::saying(answer("429 Too Many", &said, "{}"));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let token = submit(&mut system(&home), RUN, |_| {});
    let mut worker = worker(&home, &token);
    let id = begin(&home, &mut worker, RUN, question("a"));
    let (last, _) = read_all(&mut worker, RUN, &id);
    assert_eq!(last["status"], json!(429));
    assert_eq!(
        last["headers"],
        json!([
            {"name": "content-type", "value": "application/json"},
            {"name": "retry-after-ms", "value": "1500"},
            {"name": "x-should-retry", "value": "false ***"},
        ])
    );
}

#[test]
fn an_error_of_a_provider_comes_through_and_a_broken_answer_is_no_whole_one() {
    let provider = Provider::new(|got, mut stream| {
        let body = String::from_utf8_lossy(&got.body);
        let text = if body.contains("busy") {
            answer(
                "429 Too Many",
                "retry-after: 7\r\n",
                "{\"error\":\"αργότερα\"}",
            )
        } else if body.contains("half") {
            answer("200 OK", "", "{\"a\": 1}").replace("content-length: 8", "content-length: 80")
        } else if body.contains("nothing") {
            String::new()
        } else {
            "SSH-2.0-other\r\n\r\n".to_owned()
        };
        stream.write_all(text.as_bytes()).unwrap();
    });
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let token = submit(&mut system(&home), RUN, |_| {});
    let mut worker = worker(&home, &token);
    let id = begin(&home, &mut worker, RUN, question("busy"));
    let (last, text) = read_all(&mut worker, RUN, &id);
    assert_eq!(
        (last["status"].as_u64(), &last["failed"]),
        (Some(429), &Value::Null)
    );
    assert_eq!(text, "{\"error\":\"αργότερα\"}");
    assert!(last["headers"].to_string().contains("retry-after"));
    for (wish, status) in [("half", Some(200)), ("nothing", None), ("other", None)] {
        let id = begin(&home, &mut worker, RUN, question(wish));
        let (last, _) = read_all(&mut worker, RUN, &id);
        assert_eq!(last["status"].as_u64(), status, "{wish}");
        assert_eq!(
            last["failed"]["code"],
            json!("ERR_PROVIDER_CONNECTION"),
            "{wish}"
        );
        assert_eq!(
            last["most_micro_usd"],
            Value::Null,
            "nobody knows what it cost"
        );
    }
    // Nobody listens there.
    let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = free.local_addr().unwrap().port();
    drop(free);
    home.config(
        "models.json",
        &models(&format!("http://127.0.0.1:{port}")).to_string(),
    );
    let id = begin(&home, &mut worker, RUN, question("a"));
    let (last, _) = read_all(&mut worker, RUN, &id);
    assert_eq!(last["failed"]["code"], json!("ERR_PROVIDER_CONNECTION"));
}

#[test]
fn no_proxy_of_the_environment_gets_a_question_or_its_key() {
    let proxy = Provider::saying(answer("200 OK", "", "{\"from\": \"proxy\"}"));
    let provider = Provider::saying(answer("200 OK", "", "{\"from\": \"provider\"}"));
    let home = home_with(&provider.address());
    let there = proxy.address();
    let names = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"];
    let small = names.map(str::to_lowercase);
    let words = names.into_iter().chain(small.iter().map(String::as_str));
    let env: Vec<(&str, &str)> = words.map(|name| (name, there.as_str())).collect();
    let _kernel = spawn_with_env(&home, &env);
    wait_for_socket(&home.socket());
    keep_key(&home);
    let token = submit(&mut system(&home), RUN, |_| {});
    let mut worker = worker(&home, &token);
    let id = begin(&home, &mut worker, RUN, question("a"));
    let (_, text) = read_all(&mut worker, RUN, &id);
    assert_eq!(text, "{\"from\": \"provider\"}");
    assert_eq!((provider.got().len(), proxy.got().len()), (1, 0));
}

/// The worker of a run tries one letter after the other. The provider is no accomplice: it does what every model does and puts the pieces
/// together that the question names. No answer may say which letter was right.
#[test]
fn a_worker_cannot_read_the_key_off_the_marks() {
    let provider = Provider::new(|request, mut stream| {
        let body: Value = serde_json::from_slice(&request.body).unwrap();
        let words = body["messages"][0]["content"].as_str().unwrap();
        let said = words.replace('|', "");
        stream
            .write_all(answer("200 OK", "", &said).as_bytes())
            .unwrap();
    });
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let mut worker = worker(&home, &submit(&mut system, RUN, |_| {}));
    let letters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";
    // The first letters of a key are the same for everybody, and one more is what tells a key from another word.
    for known in 8..key().len() {
        let words: Vec<String> = letters
            .chars()
            .map(|letter| format!("{}{letter}", &key()[..known]))
            .collect();
        let apart: String = words.join(" ").chars().flat_map(|one| [one, '|']).collect();
        let id = begin(&home, &mut worker, RUN, question(&apart));
        let (end, said) = read_all(&mut worker, RUN, &id);
        assert_eq!(end["failed"], Value::Null, "{end}");
        assert_eq!(said, vec!["***"; letters.len()].join(" "), "letter {known}");
    }
}

#[test]
fn a_packed_answer_stops_at_the_kernel() {
    let packed = answer("200 OK", "content-encoding: gzip\r\n", "a packed key");
    let provider = Provider::saying(packed);
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let token = submit(&mut system(&home), RUN, |_| {});
    let mut worker = worker(&home, &token);
    let id = begin(&home, &mut worker, RUN, question("a"));
    let (last, text) = read_all(&mut worker, RUN, &id);
    assert_eq!(text, "");
    assert_eq!(last["failed"]["code"], json!("ERR_PROVIDER_CONNECTION"));
    let [got] = provider.got().try_into().unwrap();
    assert_eq!(got.header("accept-encoding"), None, "nobody asks for it");
}

/// A provider that begins an answer and never ends it. It tells when its caller has gone.
fn endless() -> (Provider, Receiver<Instant>) {
    let (gone, tell) = channel();
    let provider = Provider::new(move |_, mut stream| {
        stream
            .write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\ndata: 1\n\n")
            .unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(60)))
            .unwrap();
        // The caller says nothing more, so this ends with the connection.
        let end = stream.read(&mut [0; 8]);
        let is_gone = match end {
            Ok(count) => count == 0,
            Err(error) => error.kind() == ErrorKind::ConnectionReset,
        };
        if is_gone {
            // intentionally ignored: a test that has ended listens no more
            let _ = gone.send(Instant::now());
        }
    });
    (provider, tell)
}

/// Takes the first word of an answer.
fn first_word(worker: &mut Client, run_id: &str, request_id: &str) {
    for _ in 0..50 {
        let piece = read(worker, run_id, request_id, 5_000);
        if piece["data_base64"] != json!("") {
            assert_eq!(piece["has_ended"], json!(false));
            return;
        }
    }
    panic!("no first word");
}

#[test]
fn a_request_ends_when_its_worker_stops_it_and_when_its_run_ends() {
    let (provider, gone) = endless();
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let token = submit(&mut system, RUN, |_| {});
    let mut mine = worker(&home, &token);
    let id = begin(&home, &mut mine, RUN, question("a"));
    first_word(&mut mine, RUN, &id);
    let quiet = read(&mut mine, RUN, &id, 300);
    assert_eq!(quiet["has_ended"], json!(false), "nothing new is no end");
    assert_eq!(quiet["status"], json!(200));
    let asked = Instant::now();
    ok(mine.call(
        "provider.read_answer",
        json!({"run_id": RUN, "request_id": id, "stop": true}),
    ));
    let ended = gone.recv_timeout(Duration::from_secs(10)).expect("the end");
    assert!(ended - asked < Duration::from_secs(2));
    let (last, _) = read_all(&mut mine, RUN, &id);
    assert_eq!(last["failed"]["code"], json!("ERR_PROVIDER_CONNECTION"));
    assert!(last.to_string().contains("stopped"), "{last}");

    // The run is over.
    let late = ask(&home, RUN, question("c"));
    let id = begin(&home, &mut mine, RUN, question("b"));
    first_word(&mut mine, RUN, &id);
    ok(mine.call("run.append_event", moves(RUN, "running")));
    ok(mine.call("run.append_event", moves(RUN, "verifying")));
    ok(mine.call(
        "run.finish",
        json!({"command_id": "fin", "run_id": RUN, "receipt": receipt(RUN, "succeeded", None, "passed")}),
    ));
    gone.recv_timeout(Duration::from_secs(20))
        .expect("the end with the run");
    let answer = mine.call("provider.open_request", late);
    assert_eq!(code_of(&answer), "ERR_DENIED");
}

#[test]
fn a_request_ends_with_a_killed_kernel_and_the_next_one_knows_nothing_of_it() {
    let (provider, gone) = endless();
    let home = home_with(&provider.address());
    let mut kernel = start(&home);
    keep_key(&home);
    let token = submit(&mut system(&home), "run-2", |_| {});
    let mut second = worker(&home, &token);
    let id = begin(&home, &mut second, "run-2", question("d"));
    first_word(&mut second, "run-2", &id);
    kernel.child.kill().unwrap();
    wait_death(&mut kernel);
    gone.recv_timeout(Duration::from_secs(10))
        .expect("the end with the kernel");
    let _next = start(&home);
    let take = json!({"command_id": "take", "run_id": "run-2"});
    let mut system = system(&home);
    let taken = until_lost(|| system.call("run.take_over", take.clone()));
    let mut again = worker(&home, &token_of(&taken));
    let answer = again.call(
        "provider.read_answer",
        json!({"run_id": "run-2", "request_id": id}),
    );
    assert_eq!(code_of(&answer), "ERR_NOT_FOUND");
}

#[test]
fn two_runs_ask_at_once_and_neither_sees_the_answer_of_the_other() {
    let provider = Provider::new(|got, mut stream| {
        let body: Value = serde_json::from_slice(&got.body).unwrap();
        let word = body["messages"][0]["content"].as_str().unwrap().to_owned();
        std::thread::sleep(Duration::from_millis(100));
        stream
            .write_all(answer("200 OK", "", &format!("{{\"echo\":\"{word}\"}}")).as_bytes())
            .unwrap();
    });
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let tokens = ["run-1", "run-2"].map(|run| (run, submit(&mut system, run, |_| {})));
    let mut workers = tokens.map(|(run, token)| (run, worker(&home, &token)));
    let asked: Vec<(usize, String, String)> = (0..8)
        .map(|n| {
            let (run, worker) = &mut workers[n % 2];
            let word = format!("λέξη-{n}");
            (n % 2, begin(&home, worker, run, question(&word)), word)
        })
        .collect();
    let (_, foreign, _) = &asked[1];
    let answer = workers[0].1.call(
        "provider.read_answer",
        json!({"run_id": "run-1", "request_id": foreign}),
    );
    assert_eq!(code_of(&answer), "ERR_NOT_FOUND");
    for (whose, id, word) in &asked {
        let (run, worker) = &mut workers[*whose];
        let (last, text) = read_all(worker, run, id);
        assert_eq!(last["failed"], Value::Null);
        assert_eq!(text, format!("{{\"echo\":\"{word}\"}}"));
    }
}

#[test]
fn a_run_has_only_so_many_requests_at_once_and_a_forgotten_one_ends() {
    let (provider, _gone) = endless();
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let token = submit(&mut system(&home), RUN, |_| {});
    let mut mine = worker(&home, &token);
    let ids: Vec<String> = (0..8)
        .map(|_| begin(&home, &mut mine, RUN, question("a")))
        .collect();
    let answer = mine.call("provider.open_request", ask(&home, RUN, question("a")));
    assert_eq!(code_of(&answer), "ERR_PAUSED");
    ok(mine.call(
        "provider.read_answer",
        json!({"run_id": RUN, "request_id": ids[0], "stop": true}),
    ));
    let (_, _) = read_all(&mut mine, RUN, &ids[0]);
    begin(&home, &mut mine, RUN, question("a"));
    let answer = mine.call(
        "provider.read_answer",
        json!({"run_id": RUN, "request_id": ids[1], "wait_ms": 30_001}),
    );
    assert_eq!(code_of(&answer), "ERR_SCHEMA_RANGE");
}

/// The monitor of the models shows it (plan §14, §15). A server that has said its status has not begun to answer: only a word counts.
#[test]
fn the_owner_hears_how_many_requests_each_provider_has_and_how_many_wait_for_a_first_word() {
    let stage = Arc::new(AtomicU8::new(0));
    let seen = Arc::clone(&stage);
    let provider = Provider::new(move |request, mut stream| {
        let body: Value = serde_json::from_slice(&request.body).unwrap();
        let is_first = body["messages"][0]["content"] == json!("πρώτη");
        let until = |wanted: u8| {
            while seen.load(Ordering::SeqCst) < wanted {
                std::thread::sleep(Duration::from_millis(5));
            }
        };
        let head = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\n";
        stream.write_all(head.as_bytes()).unwrap();
        until(if is_first { 1 } else { 2 });
        stream.write_all(b"data: 1\n\n").unwrap();
        until(if is_first { 2 } else { 3 });
    });
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let token = submit(&mut system, RUN, |_| {});
    let mut mine = worker(&home, &token);
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    let mut expect = |open: u64, waiting: u64| {
        let wanted = match open {
            0 => json!({"providers": []}),
            _ => json!({"providers": [{"provider": "cloud", "open": open, "waiting": waiting}]}),
        };
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let told = ok(owner.call("provider.now", json!({})));
            if told == wanted {
                return;
            }
            assert!(Instant::now() < deadline, "{told} is not {wanted}");
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    expect(0, 0);
    let ids = ["πρώτη", "δεύτερη"].map(|word| begin(&home, &mut mine, RUN, question(word)));
    // Both have their status, and nobody has said a word.
    for id in &ids {
        let head = read(&mut mine, RUN, id, 10_000);
        assert_eq!(head["status"], json!(200));
        assert_eq!(head["data_base64"], json!(""));
    }
    expect(2, 2);
    stage.store(1, Ordering::SeqCst);
    // Also while the worker has not taken the word yet, and after it.
    expect(2, 1);
    first_word(&mut mine, RUN, &ids[0]);
    expect(2, 1);
    stage.store(2, Ordering::SeqCst);
    expect(1, 0);
    stage.store(3, Ordering::SeqCst);
    // An answer that has ended is no request any more, although its worker can still take it.
    expect(0, 0);
    let (last, text) = read_all(&mut mine, RUN, &ids[1]);
    assert_eq!(
        (&last["failed"], text.as_str()),
        (&Value::Null, "data: 1\n\n")
    );
    let refused = mine.call("provider.now", json!({}));
    assert_eq!(code_of(&refused), "ERR_DENIED");
}

/// Each answer that nobody takes stays in the memory of the kernel for a while.
#[test]
fn a_run_cannot_fill_the_kernel_with_answers_that_nobody_reads() {
    let provider = Provider::saying(answer("200 OK", "", &"a".repeat(1000)));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let token = submit(&mut system(&home), RUN, |_| {});
    let mut mine = worker(&home, &token);
    let mut ids = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(60);
    while ids.len() < 30 {
        assert!(Instant::now() < deadline, "the requests never end");
        let begun = mine.call("provider.open_request", ask(&home, RUN, question("a")));
        if begun["error"] == Value::Null {
            ids.push(ok(begun)["request_id"].as_str().unwrap().to_owned());
        } else {
            assert_eq!(code_of(&begun), "ERR_PAUSED");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    let known = |mine: &mut Client, id: &String| {
        let answer = mine.call(
            "provider.read_answer",
            json!({"run_id": RUN, "request_id": id}),
        );
        answer["error"] == Value::Null
    };
    let (first, last) = (known(&mut mine, &ids[0]), known(&mut mine, &ids[29]));
    assert_eq!((first, last), (false, true));
    let kept = ids.iter().filter(|id| known(&mut mine, id)).count();
    assert!(kept <= 24, "{kept}");
}

#[test]
fn only_the_worker_of_a_run_asks_a_provider() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    submitted(&mut system, RUN);
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    for client in [&mut system, &mut owner] {
        let answer = client.call("provider.open_request", ask(&home, RUN, question("a")));
        assert_eq!(code_of(&answer), "ERR_DENIED");
        let answer = client.call(
            "provider.read_answer",
            json!({"run_id": RUN, "request_id": "req-1"}),
        );
        assert_eq!(code_of(&answer), "ERR_DENIED");
    }
    assert!(provider.got().is_empty());
}

/// What `now` tells of the one provider of these tests: all requests, and those that wait for a first word.
fn load_of(owner: &mut Client) -> (u64, u64) {
    let told = ok(owner.call("provider.now", json!({})));
    let found = told["providers"].as_array().unwrap().first().cloned();
    found.map_or((0, 0), |one| {
        let count = |name: &str| one[name].as_u64().unwrap();
        (count("open"), count("waiting"))
    })
}

/// A worker that is killed settles nothing, and its run stays open until somebody takes it over, perhaps for hours. What it asked is open for
/// nobody, and the requests of a worker that lives stay.
#[test]
fn a_killed_worker_leaves_no_request_that_counts() {
    let home = home_with("http://127.0.0.1:9");
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let tokens = [RUN, "run-2"].map(|run_id| submit(&mut system, run_id, |_| {}));
    let [mut mine, mut lost] = tokens.map(|token| worker(&home, &token));
    for (one, run_id) in [(&mut mine, RUN), (&mut lost, "run-2")] {
        let entry_id = reserve(&home, run_id, json!({"model_id": "big"}));
        let sent = json!({"run_id": run_id, "entry_id": entry_id, "provider": "cloud", "model_id": "big",
            "body": question("μία").to_string(), "refusal": null});
        ok(one.call("tokenizer.weigh_request", sent));
    }
    assert_eq!(load_of(&mut system), (2, 2));
    let run_of = |system: &mut Client| {
        let run = ok(system.call("run.get", json!({"run_id": "run-2"})));
        (run["state"].clone(), run["lease_epoch"].clone())
    };
    let before = run_of(&mut system);
    drop(lost);
    let deadline = Instant::now() + Duration::from_secs(40);
    while load_of(&mut system) != (1, 1) {
        assert!(Instant::now() < deadline, "{:?}", load_of(&mut system));
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(run_of(&mut system), before, "nobody has taken it over");
    ok(mine.call("run.get", json!({"run_id": RUN})));
}

/// A local server that loads its model says nothing for minutes. Whoever waited for it and was killed is gone all the same: the run can go on
/// at once, and the server hears that nobody wants its answer any more.
#[test]
fn a_worker_that_is_killed_while_it_waits_for_the_first_word_is_lost_at_once() {
    let (gone, tell) = channel();
    let provider = Provider::new(move |_, mut stream| {
        stream
            .set_read_timeout(Some(Duration::from_secs(90)))
            .unwrap();
        if !matches!(stream.read(&mut [0; 8]), Ok(count) if count > 0) {
            // intentionally ignored: a test that has ended listens no more
            let _ = gone.send(Instant::now());
        }
    });
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let token = submit(&mut system, RUN, |_| {});
    let mut mine = worker(&home, &token);
    let id = begin(&home, &mut mine, RUN, question("a"));
    let wish = json!({"jsonrpc": "2.0", "id": "wait", "method": "provider.read_answer",
        "params": {"run_id": RUN, "request_id": id, "wait_ms": 30_000}});
    mine.send_raw(&wish.to_string());
    std::thread::sleep(Duration::from_secs(1));
    let killed = Instant::now();
    drop(mine);
    let taken = until_lost(|| {
        system.call(
            "run.take_over",
            json!({"command_id": "take", "run_id": RUN}),
        )
    });
    assert_eq!(ok(taken)["run"]["run_id"], json!(RUN));
    // Five seconds are the time in which a worker may come back.
    assert!(
        killed.elapsed() < Duration::from_secs(9),
        "{:?}",
        killed.elapsed()
    );
    let ended = tell
        .recv_timeout(Duration::from_secs(20))
        .expect("the server never hears of it");
    assert!(ended - killed < Duration::from_secs(20));
}

/// What the run has reserved, what is uncertain, and what is settled, in tokens.
fn paid(system: &mut Client) -> [Value; 3] {
    let wish = json!({"run_id": RUN, "lease_epoch": lease_of(system), "attempt": 1, "provider_id": "cloud",
        "model_id": "big", "tokens_high": 1, "cost_usd_high": 0.0});
    let run = ok(system.call("guards.check_budget", wish))["run"].clone();
    ["reserved_tokens", "uncertain_tokens", "settled_tokens"].map(|name| run[name].clone())
}

fn lease_of(system: &mut Client) -> Value {
    ok(system.call("run.get", json!({"run_id": RUN})))["lease_epoch"].clone()
}

/// Perhaps nobody ever takes the run over. Its request ends all the same, long before it would count as forgotten, and what was reserved for
/// it is closed once: it waits for whoever goes on, or for the end of the run.
#[test]
fn the_request_of_a_killed_worker_ends_although_nobody_takes_its_run_over() {
    let (provider, gone) = endless();
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let token = submit(&mut system, RUN, |_| {});
    let mut mine = worker(&home, &token);
    let wish = ask(&home, RUN, question("a"));
    let entry_id = wish["entry_id"].clone();
    let begun = ok(mine.call("provider.open_request", wish));
    first_word(&mut mine, RUN, begun["request_id"].as_str().unwrap());
    let killed = Instant::now();
    drop(mine);
    let ended = gone
        .recv_timeout(Duration::from_secs(40))
        .expect("the server never hears of it");
    assert!(
        ended - killed >= Duration::from_secs(4),
        "a worker may come back"
    );
    while load_of(&mut system) != (0, 0) {
        assert!(ended.elapsed() < Duration::from_secs(10), "it still counts");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(lease_of(&mut system), json!(0), "nobody has taken it over");

    let whole = json!(1_000_000);
    assert_eq!(paid(&mut system), [whole.clone(), json!(0), json!(0)]);
    ok(system.call("run.close", json!({"command_id": "close", "run_id": RUN})));
    assert_eq!(paid(&mut system), [json!(0), whole, json!(0)]);
    // Somebody who hears later how much it was says so once.
    let lease = lease_of(&mut system);
    let settle = |command: &str| {
        json!({"command_id": command, "run_id": RUN, "lease_epoch": lease, "entry_id": entry_id,
            "outcome": "used", "tokens": 80, "cost_usd": 0.001})
    };
    ok(system.call("guards.settle", settle("first")));
    let again = system.call("guards.settle", settle("second"));
    assert!(again["error"].is_object(), "{again}");
    assert_eq!(paid(&mut system), [json!(0), json!(0), json!(80)]);
}

/// A worker has several connections. The one that waits for the answer can break while the worker lives, and then nothing of the answer is lost
/// and the request goes on, however long the server is silent.
#[test]
fn a_request_goes_on_when_only_the_connection_that_waited_for_it_ends() {
    let provider = Provider::new(|_, mut stream| {
        std::thread::sleep(Duration::from_secs(18));
        let text = answer("200 OK", "", "{\"it\":\"goes on\"}");
        // intentionally ignored: the test sees that nothing came
        let _ = stream.write_all(text.as_bytes());
    });
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let token = submit(&mut system(&home), RUN, |_| {});
    let (mut mine, mut waits) = (worker(&home, &token), worker(&home, &token));
    let id = begin(&home, &mut waits, RUN, question("a"));
    let wish = json!({"jsonrpc": "2.0", "id": "wait", "method": "provider.read_answer",
        "params": {"run_id": RUN, "request_id": id, "wait_ms": 30_000}});
    waits.send_raw(&wish.to_string());
    std::thread::sleep(Duration::from_secs(1));
    drop(waits);
    let (end, text) = read_all(&mut mine, RUN, &id);
    assert_eq!(
        (&end["status"], &end["failed"]),
        (&json!(200), &Value::Null)
    );
    assert_eq!(text, "{\"it\":\"goes on\"}");
}

/// A run that says of a request that it sends it itself, and lets the kernel send it then, has asked once.
#[test]
fn a_request_that_the_kernel_sends_does_not_count_as_one_of_the_run_too() {
    let home = home_with("http://127.0.0.1:9");
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let token = submit(&mut system, RUN, |_| {});
    let mut mine = worker(&home, &token);
    let mut asked = ask(&home, RUN, question("μία"));
    let sent = json!({"run_id": RUN, "entry_id": asked["entry_id"], "provider": "cloud", "model_id": "big",
        "body": asked["body"].to_string(), "refusal": null});
    ok(mine.call("tokenizer.weigh_request", sent));
    asked["path"] = json!("chat/completions");
    let id = ok(mine.call("provider.open_request", asked))["request_id"].clone();
    // Nobody listens there, so it has ended at once.
    let (last, _) = read_all(&mut mine, RUN, id.as_str().unwrap());
    assert_ne!(last["failed"], Value::Null);
    assert_eq!(load_of(&mut system), (0, 0));
}

/// A run asks a server on this computer that wants no key by itself. It tells the kernel of the request and of its first word, and the
/// settlement ends it. So the owner hears of these requests too.
#[test]
fn a_request_that_did_not_go_through_the_kernel_counts_too_until_it_is_settled() {
    let home = home_with("http://127.0.0.1:9");
    let mut kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let tokens = [RUN, "run-2"].map(|run_id| submit(&mut system, run_id, |_| {}));
    let [mut mine, mut other] = tokens.map(|token| worker(&home, &token));
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    let mut now = || {
        let told = ok(owner.call("provider.now", json!({})));
        let found = told["providers"].as_array().unwrap().first().cloned();
        found.map_or((0, 0), |one| {
            assert_eq!(one["provider"], json!("cloud"));
            (
                one["open"].as_u64().unwrap(),
                one["waiting"].as_u64().unwrap(),
            )
        })
    };
    let sent = |entry_id: &str, refusal: Value| {
        json!({"run_id": RUN, "entry_id": entry_id, "provider": "cloud", "model_id": "big",
            "body": question("μία").to_string(), "refusal": refusal})
    };
    let first = |run_id: &str, entry_id: &str| json!({"run_id": run_id, "entry_id": entry_id});
    let epoch = ok(system.call("run.get", json!({"run_id": RUN})))["lease_epoch"].clone();
    let settle = |entry_id: &str| {
        json!({"command_id": format!("settle-{entry_id}"), "run_id": RUN, "lease_epoch": epoch,
            "entry_id": entry_id, "outcome": "used", "tokens": 5})
    };
    let entries = [(); 3].map(|()| reserve(&home, RUN, json!({"model_id": "big"})));
    let [one, two, three] = &entries;

    // Nobody can count a request without a reservation of its own run.
    let mut stranger = sent(one, Value::Null);
    stranger["run_id"] = json!("run-2");
    ok(other.call("tokenizer.weigh_request", stranger));
    ok(mine.call("tokenizer.weigh_request", sent("entry-nobody", Value::Null)));
    assert_eq!(now(), (0, 0));

    ok(mine.call("tokenizer.weigh_request", sent(one, Value::Null)));
    ok(mine.call("tokenizer.weigh_request", sent(two, Value::Null)));
    assert_eq!(now(), (2, 2));
    // Another run says nothing about it, and a request that nobody knows is no mistake: it may be settled already.
    assert_eq!(
        ok(other.call("provider.has_begun", first("run-2", one))),
        json!({"is_known": false})
    );
    assert_eq!(now(), (2, 2));
    for _ in 0..2 {
        assert_eq!(
            ok(mine.call("provider.has_begun", first(RUN, one))),
            json!({"is_known": true})
        );
    }
    assert_eq!(now(), (2, 1));
    ok(system.call("guards.settle", settle(one)));
    assert_eq!(now(), (1, 1));
    assert_eq!(
        ok(mine.call("provider.has_begun", first(RUN, one))),
        json!({"is_known": false})
    );
    // A refusal is an answer, although no word of the model is in it.
    ok(mine.call("tokenizer.weigh_request", sent(two, json!("unknown model"))));
    assert_eq!(now(), (1, 0));
    // The program of the run is lost: what it asked is open for nobody.
    ok(mine.call("tokenizer.weigh_request", sent(three, Value::Null)));
    assert_eq!(now(), (2, 1));
    let refused = system.call("provider.has_begun", first(RUN, three));
    assert_eq!(code_of(&refused), "ERR_DENIED");
    ok(system.call(
        "run.cancel",
        json!({"command_id": "cancel-1", "run_id": RUN}),
    ));
    let deadline = Instant::now() + Duration::from_secs(20);
    while now() != (0, 0) {
        assert!(Instant::now() < deadline, "{:?} are still open", now());
        std::thread::sleep(Duration::from_millis(20));
    }
    drop((mine, other));
    kernel.child.kill().unwrap();
    wait_death(&mut kernel);
}

/// A run whose program was killed has no end yet: somebody takes it over or closes it, perhaps the next day. Its server hears nobody any more.
#[test]
fn a_request_of_a_run_whose_program_is_lost_is_not_open_any_more() {
    let home = home_with("http://127.0.0.1:9");
    let mut kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let token = submit(&mut system, RUN, |_| {});
    let mut mine = worker(&home, &token);
    let entry = reserve(&home, RUN, json!({"model_id": "big"}));
    ok(mine.call(
        "tokenizer.weigh_request",
        json!({"run_id": RUN, "entry_id": entry, "provider": "cloud", "model_id": "big", "body": "{}"}),
    ));
    let mut now = || ok(system.call("provider.now", json!({})))["providers"].clone();
    let one = json!([{"provider": "cloud", "open": 1, "waiting": 1}]);
    // Longer than a worker may be without a connection, and longer than one look at the requests.
    std::thread::sleep(Duration::from_secs(12));
    assert_eq!(now(), one, "its program is there and waits");
    drop(mine);
    let deadline = Instant::now() + Duration::from_secs(20);
    while now() != json!([]) {
        assert!(Instant::now() < deadline, "{} is still open", now());
        std::thread::sleep(Duration::from_millis(50));
    }
    let run = ok(system.call("run.get", json!({"run_id": RUN})));
    assert_ne!(run["state"], json!("failed"), "nobody has closed it");
    kernel.child.kill().unwrap();
    wait_death(&mut kernel);
}

/// The answer of a small model can be over before the kernel has read what was asked: both are said on connections of their own.
#[test]
fn a_request_that_is_settled_while_it_is_told_stays_open_for_nobody() {
    let home = home_with("http://127.0.0.1:9");
    let mut kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let token = submit(&mut system, RUN, |_| {});
    let mut mine = worker(&home, &token);
    let epoch = ok(system.call("run.get", json!({"run_id": RUN})))["lease_epoch"].clone();
    for round in 0..400_u64 {
        let entry = reserve(&home, RUN, json!({"model_id": "big"}));
        let told = json!({"run_id": RUN, "entry_id": entry, "provider": "cloud", "model_id": "big", "body": "{}"});
        let settled = json!({"command_id": format!("settle-{round}"), "run_id": RUN, "lease_epoch": epoch,
            "entry_id": entry, "outcome": "used", "tokens": 5});
        std::thread::scope(|threads| {
            threads.spawn(|| {
                std::thread::sleep(Duration::from_micros(round * 37 % 3_000));
                ok(mine.call("tokenizer.weigh_request", told));
            });
            ok(system.call("guards.settle", settled));
        });
        let now = ok(system.call("provider.now", json!({})));
        assert_eq!(now, json!({"providers": []}), "round {round}");
    }
    kernel.child.kill().unwrap();
    wait_death(&mut kernel);
}
