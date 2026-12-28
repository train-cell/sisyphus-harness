//! Messages of a run to a server of tools at which the owner has signed in (plan M8.2, Appendix B "Brokered use"). The server, and the place
//! that renews its tokens, are one server of the test on this computer, and each token is made up.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use common::machine::{start_calm, start_with_vault};
use common::provider::{Got, Provider, answer};
use common::work::{code_of, contract, ok, system, token_of, worker};
use common::{Client, Home, start};
use serde_json::{Value, json};
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Mutex;
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

/// Put together at run time, and in no file of the test.
fn token(name: &str) -> String {
    ["tok", name, "Zx81QvLm2Rk09pTqWe"].join("-")
}

fn sign_in(address: &str) -> Value {
    json!({
        "server": "tickets", "resource": format!("{address}/mcp"), "issuer": address,
        "token_endpoint": format!("{address}/token"), "client_id": "client-1",
        "access_token": token("first"), "refresh_token": token("renew"), "expires_in": 3600, "scope": "read"
    })
}

/// Takes only the token of this name, and gives the one that is called `second` for the renewing word.
fn server(takes: &'static str) -> Provider {
    Provider::new(move |got: &Got, mut stream| {
        let bearer = format!("Bearer {}", token(takes));
        let said = if got.line.starts_with("POST /token ") {
            let new = json!({"access_token": token("second"), "token_type": "bearer", "expires_in": 3600});
            answer("200 OK", "", &new.to_string())
        } else if got.header("authorization") == Some(bearer.as_str()) {
            let body = json!({"you_sent": bearer}).to_string();
            answer(
                "200 OK",
                "mcp-session-id: talk-1\r\nset-cookie: a=b\r\n",
                &body,
            )
        } else {
            answer(
                "401 Unauthorized",
                "www-authenticate: Bearer scope=\"read\"\r\n",
                "{}",
            )
        };
        // The kernel can have ended the request.
        let _ = stream.write_all(said.as_bytes());
    })
}

/// The rules are those of a project, so its folder has to be there.
fn submit(home: &Home, project: &Path, run_id: &str, change: impl FnOnce(&mut Value)) -> String {
    submit_as("user", home, project, run_id, change)
}

fn submit_as(
    origin: &str,
    home: &Home,
    project: &Path,
    run_id: &str,
    change: impl FnOnce(&mut Value),
) -> String {
    let mut system = system(home);
    let mut contract = contract(run_id);
    contract["privacy"] = json!({"local_only": false, "allowed_providers": []});
    contract["tool_classes"] = json!(["read", "mcp"]);
    contract["project"]["root"] = json!(project.canonicalize().unwrap());
    change(&mut contract);
    system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    token_of(&system.call(
        "run.submit",
        json!({"command_id": format!("submit-{run_id}"), "contract": contract, "origin_id": origin}),
    ))
}

fn message(run_id: &str, address: &str) -> Value {
    json!({
        "run_id": run_id, "server": "tickets", "resource": format!("{address}/mcp"), "way": "POST",
        "headers": [{"name": "accept", "value": "application/json"}], "body": "{\"jsonrpc\":\"2.0\"}"
    })
}

/// The last piece, and everything that came.
fn all_of(worker: &mut Client, run_id: &str, begun: Value) -> (Value, String) {
    let id = ok(begun)["request_id"].clone();
    let until = Instant::now() + Duration::from_secs(30);
    let mut bytes = Vec::new();
    loop {
        assert!(Instant::now() < until, "the answer never ends");
        let piece = ok(worker.call(
            "mcp.read_answer",
            json!({"run_id": run_id, "request_id": id, "wait_ms": 5_000}),
        ));
        let data = piece["data_base64"].as_str().unwrap();
        bytes.extend(STANDARD.decode(data).unwrap());
        if piece["has_ended"] == json!(true) {
            return (piece, String::from_utf8(bytes).unwrap());
        }
    }
}

fn stands_in_a_file(folder: &Path, text: &str) -> bool {
    fs::read_dir(folder).unwrap().flatten().any(|entry| {
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            return stands_in_a_file(&entry.path(), text);
        }
        kind.is_file()
            && fs::read(entry.path())
                .unwrap()
                .windows(text.len())
                .any(|part| part == text.as_bytes())
    })
}

#[test]
fn a_message_goes_out_with_the_token_and_no_file_and_no_answer_has_it() {
    let served = server("first");
    let address = served.address();
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let mut kernel = start_with_vault(&home, &[]);
    let at = ok(home.owner().call("mcp.sign_in", sign_in(&address)));
    let expected = json!({"server": "tickets", "resource": format!("{address}/mcp"), "issuer": address, "scope": "read"});
    assert_eq!(at, expected);

    let token_of_run = submit(&home, project.path(), "run-1", |_| {});
    let mut worker = worker(&home, &token_of_run);
    let begun = worker.call("mcp.open_request", message("run-1", &address));
    let (piece, text) = all_of(&mut worker, "run-1", begun);
    assert_eq!(
        (&piece["status"], &piece["failed"]),
        (&json!(200), &Value::Null)
    );
    assert_eq!(text, "{\"you_sent\":\"Bearer ***\"}");
    let names: Vec<_> = piece["headers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|one| &one["name"])
        .collect();
    assert_eq!(names, [&json!("content-type"), &json!("mcp-session-id")]);
    let [got] = &served.got()[..] else {
        panic!("one message")
    };
    assert_eq!(got.line, "POST /mcp HTTP/1.1");
    assert_eq!(
        got.header("authorization"),
        Some(format!("Bearer {}", token("first")).as_str())
    );
    assert_eq!(got.body, b"{\"jsonrpc\":\"2.0\"}");

    // The tokens are hidden in a text like every stored key.
    for name in ["first", "renew"] {
        let text = json!({"text": format!("<{}>", token(name))});
        assert_eq!(
            ok(system(&home).call("trust.redact", text)),
            json!({"text": "<***>"})
        );
    }
    kernel.stop();
    for name in ["first", "renew"] {
        assert!(!stands_in_a_file(&home.path(), &token(name)), "{name}");
    }

    // Another kernel of this home knows the sign-in, and still hides the tokens.
    let _next = start_with_vault(&home, &[]);
    assert_eq!(
        ok(system(&home).call("mcp.sign_ins", json!({}))),
        json!({"servers": [expected]})
    );
    let text = json!({"text": token("renew")});
    assert_eq!(
        ok(system(&home).call("trust.redact", text)),
        json!({"text": "***"})
    );
}

#[test]
fn a_token_that_is_not_taken_is_renewed_and_the_run_hears_nothing_of_it() {
    let served = server("second");
    let address = served.address();
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = start(&home);
    ok(home.owner().call("mcp.sign_in", sign_in(&address)));
    let token_of_run = submit(&home, project.path(), "run-1", |_| {});
    let mut worker = worker(&home, &token_of_run);
    for _ in 0..2 {
        let begun = worker.call("mcp.open_request", message("run-1", &address));
        assert_eq!(all_of(&mut worker, "run-1", begun).0["status"], json!(200));
    }
    let lines: Vec<_> = served.got().iter().map(|got| got.line.clone()).collect();
    assert_eq!(
        lines,
        [
            "POST /mcp HTTP/1.1",
            "POST /token HTTP/1.1",
            "POST /mcp HTTP/1.1",
            "POST /mcp HTTP/1.1"
        ]
    );
}

#[test]
fn a_run_reaches_only_a_server_at_which_the_owner_has_signed_in_and_only_when_it_may() {
    let served = server("first");
    let address = served.address();
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = start(&home);
    ok(home.owner().call("mcp.sign_in", sign_in(&address)));
    let token_of_run = submit(&home, project.path(), "run-1", |_| {});
    let mut one = worker(&home, &token_of_run);
    for (member, value) in [
        ("server", json!("other")),
        ("resource", json!(format!("{address}/other"))),
    ] {
        let mut wish = message("run-1", &address);
        wish[member] = value;
        let begun = one.call("mcp.open_request", wish);
        let (piece, _) = all_of(&mut one, "run-1", begun);
        assert_eq!(
            piece["failed"]["code"],
            json!("ERR_SIGN_IN_NEEDED"),
            "{member}"
        );
    }
    let mut wish = message("run-1", &address);
    wish["headers"] = json!([{"name": "authorization", "value": "Bearer mine"}]);
    let begun = one.call("mcp.open_request", wish);
    assert_eq!(
        all_of(&mut one, "run-1", begun).0["failed"]["code"],
        json!("ERR_DENIED")
    );
    let mut wish = message("run-1", &address);
    wish["way"] = json!("PUT");
    assert_eq!(code_of(&one.call("mcp.open_request", wish)), "ERR_DENIED");

    // One without servers, and one of which nothing leaves this computer.
    let token_of_run = submit(&home, project.path(), "run-2", |contract| {
        contract["tool_classes"] = json!(["read"])
    });
    let refused = worker(&home, &token_of_run).call("mcp.open_request", message("run-2", &address));
    assert_eq!(code_of(&refused), "ERR_DENIED");
    let token_of_run = submit(&home, project.path(), "run-3", |contract| {
        contract["privacy"] = json!({"local_only": true, "allowed_providers": []});
    });
    let mut far = message("run-3", &address);
    far["resource"] = json!("https://mcp.example.com/mcp");
    let mut third = worker(&home, &token_of_run);
    assert_eq!(code_of(&third.call("mcp.open_request", far)), "ERR_DENIED");
    let begun = third.call("mcp.open_request", message("run-3", &address));
    assert_eq!(all_of(&mut third, "run-3", begun).0["status"], json!(200));
    assert_eq!(served.got().len(), 1);

    // A run that has ended sends nothing more.
    let stop = json!({"command_id": "stop-3", "run_id": "run-3", "reason": "enough"});
    ok(home.owner().call("run.cancel", stop));
    let refused = third.call("mcp.open_request", message("run-3", &address));
    assert!(refused.get("error").is_some(), "{refused}");
    assert_eq!(served.got().len(), 1);
}

/// The renewal goes on, because its new token is for the next run too. The message of the stopped run does not go after it.
#[test]
fn a_run_that_is_stopped_while_its_token_is_renewed_sends_nothing_any_more() {
    let (may_go, waits) = channel::<()>();
    let waits = Mutex::new(waits);
    let served = Provider::new(move |got: &Got, mut stream| {
        if got.line.starts_with("POST /token ") {
            waits.lock().unwrap().recv().unwrap();
        }
        let new = json!({"access_token": token("second"), "expires_in": 3600});
        // The kernel can have ended the request.
        let _ = stream.write_all(answer("200 OK", "", &new.to_string()).as_bytes());
    });
    let address = served.address();
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = start(&home);
    let mut given = sign_in(&address);
    given["expires_in"] = json!(0);
    ok(home.owner().call("mcp.sign_in", given));
    let token_of_run = submit(&home, project.path(), "run-1", |_| {});
    let mut worker = worker(&home, &token_of_run);
    let begun = ok(worker.call("mcp.open_request", message("run-1", &address)));
    let until = Instant::now() + Duration::from_secs(20);
    while served.got().is_empty() {
        assert!(Instant::now() < until, "nobody renews the token");
        std::thread::sleep(Duration::from_millis(20));
    }
    let stop = json!({"run_id": "run-1", "request_id": begun["request_id"], "stop": true});
    ok(worker.call("mcp.read_answer", stop));
    may_go.send(()).unwrap();
    let (piece, _) = all_of(&mut worker, "run-1", json!({"result": begun}));
    assert!(piece["failed"].to_string().contains("stopped"), "{piece}");
    let lines: Vec<_> = served.got().iter().map(|got| got.line.clone()).collect();
    assert_eq!(lines, ["POST /token HTTP/1.1"]);
    // The next message goes with the new token, and nobody renews it once more.
    let begun = worker.call("mcp.open_request", message("run-1", &address));
    assert_eq!(all_of(&mut worker, "run-1", begun).0["status"], json!(200));
    let bearer = format!("Bearer {}", token("second"));
    let last = served.got().pop().unwrap();
    assert_eq!(
        (last.line.as_str(), last.header("authorization")),
        ("POST /mcp HTTP/1.1", Some(bearer.as_str()))
    );
    assert_eq!(served.got().len(), 2);
}

/// A server can keep the stream open in which it speaks by itself. It ends with its run, and nobody has to ask for that.
#[test]
fn a_stream_of_a_server_ends_with_its_run() {
    let (tell, gone) = channel();
    let served = Provider::new(move |_, mut stream| {
        let head = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\n: here\n\n";
        stream.write_all(head.as_bytes()).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(60)))
            .unwrap();
        // The kernel says nothing more, so this ends with the connection.
        if !matches!(stream.read(&mut [0; 8]), Ok(1..)) {
            // intentionally ignored: a test that has ended listens no more
            let _ = tell.send(());
        }
    });
    let address = served.address();
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = start(&home);
    ok(home.owner().call("mcp.sign_in", sign_in(&address)));
    let token_of_run = submit(&home, project.path(), "run-1", |_| {});
    let mut worker = worker(&home, &token_of_run);
    let mut wish = message("run-1", &address);
    (wish["way"], wish["body"]) = (json!("GET"), json!(""));
    let id = ok(worker.call("mcp.open_request", wish))["request_id"].clone();
    let read = json!({"run_id": "run-1", "request_id": id, "wait_ms": 20_000});
    let piece = ok(worker.call("mcp.read_answer", read));
    assert_eq!(
        (&piece["status"], &piece["has_ended"]),
        (&json!(200), &json!(false))
    );
    assert!(gone.recv_timeout(Duration::from_millis(1_500)).is_err());
    let stop = json!({"command_id": "stop-1", "run_id": "run-1", "reason": "enough"});
    ok(home.owner().call("run.cancel", stop));
    gone.recv_timeout(Duration::from_secs(20))
        .expect("the end with the run");
}

#[test]
fn a_trial_sends_no_message_when_its_switch_is_off() {
    let served = server("first");
    let address = served.address();
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = start_calm(&home);
    home.switches(true, true);
    ok(home.owner().call("mcp.sign_in", sign_in(&address)));
    let token_of_run = submit_as("evolve_trial", &home, project.path(), "run-1", |contract| {
        contract["caps"] = json!({"max_tokens": 1000});
    });
    let mut worker = worker(&home, &token_of_run);
    let begun = worker.call("mcp.open_request", message("run-1", &address));
    assert_eq!(all_of(&mut worker, "run-1", begun).0["status"], json!(200));
    home.switches(false, true);
    let refused = worker.call("mcp.open_request", message("run-1", &address));
    assert_eq!(code_of(&refused), "ERR_EVOLUTION_OFF");
    assert_eq!(served.got().len(), 1);
}

/// The log of the kernel has a line for each message with the name of its server, and that name comes from the run.
#[test]
fn a_run_writes_no_line_of_its_own_into_the_log() {
    let served = server("first");
    let address = served.address();
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = start(&home);
    ok(home.owner().call("mcp.sign_in", sign_in(&address)));
    let token_of_run = submit(&home, project.path(), "run-1", |_| {});
    let mut worker = worker(&home, &token_of_run);
    for name in [
        "tickets\nstopped by the owner".to_owned(),
        "tickets\u{1b}[2K".to_owned(),
        "words of the run ".repeat(100),
        String::new(),
    ] {
        let mut wish = message("run-1", &address);
        wish["server"] = json!(name);
        assert_eq!(
            code_of(&worker.call("mcp.open_request", wish)),
            "ERR_DENIED"
        );
    }
    let begun = worker.call("mcp.open_request", message("run-1", &address));
    assert_eq!(all_of(&mut worker, "run-1", begun).0["status"], json!(200));
    let log = fs::read_to_string(home.path().join("logs/kernel.log")).unwrap();
    assert!(
        log.contains("\nserver of tools tickets answered status=200 "),
        "{log}"
    );
    for words in ["stopped by the owner", "\u{1b}", "words of the run"] {
        assert!(!log.contains(words), "{log}");
    }
}

#[test]
fn only_the_owner_signs_in_and_out_and_nobody_reads_a_token() {
    let served = server("first");
    let address = served.address();
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = start(&home);
    let token_of_run = submit(&home, project.path(), "run-1", |_| {});
    for mut client in [system(&home), worker(&home, &token_of_run)] {
        let refused = client.call("mcp.sign_in", sign_in(&address));
        assert_eq!(refused["error"]["code"], json!(-32001), "{refused}");
    }
    let mut wrong = sign_in(&address);
    wrong["more"] = json!(token("more"));
    let refused = home.owner().call("mcp.sign_in", wrong);
    assert_eq!(code_of(&refused), "ERR_DENIED");
    assert!(!refused.to_string().contains("Zx81"), "{refused}");
    // The words of a decoder repeat a value that has another form.
    let mut wrong = sign_in(&address);
    wrong["expires_in"] = json!(token("more"));
    let refused = home.owner().call("mcp.sign_in", wrong);
    assert!(refused.get("error").is_some(), "{refused}");
    assert!(!refused.to_string().contains("Zx81"), "{refused}");
    ok(home.owner().call("mcp.sign_in", sign_in(&address)));

    let out =
        json!({"command_id": "out-1", "server": "tickets", "resource": format!("{address}/mcp")});
    let refused = system(&home).call("mcp.sign_out", out.clone());
    assert_eq!(refused["error"]["code"], json!(-32001), "{refused}");
    let gone = ok(home.owner().call("mcp.sign_out", out));
    assert_eq!(gone, json!({"server": "tickets", "was_signed_in": true}));
    assert_eq!(
        ok(system(&home).call("mcp.sign_ins", json!({}))),
        json!({"servers": []})
    );
    let mut one = worker(&home, &token_of_run);
    let begun = one.call("mcp.open_request", message("run-1", &address));
    let (piece, _) = all_of(&mut one, "run-1", begun);
    assert_eq!(piece["failed"]["code"], json!("ERR_SIGN_IN_NEEDED"));
    assert!(served.got().is_empty());
}

#[test]
fn a_server_elsewhere_is_reached_through_the_proxy_of_the_company_and_a_place_here_is_not() {
    let (served, proxy) = (
        server("second"),
        Provider::saying(answer("407 Proxy Authentication Required", "", "")),
    );
    let (address, there) = (served.address(), "https://tools.example");
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = start_with_vault(&home, &[]);
    let file = json!({"proxy": proxy.address()}).to_string();
    home.config("network.json", &file);
    let mut given = sign_in(&address);
    given["resource"] = json!(format!("{there}/mcp"));
    given["expires_in"] = json!(0);
    ok(home.owner().call("mcp.sign_in", given));
    let token_of_run = submit(&home, project.path(), "run-1", |_| {});
    let mut worker = worker(&home, &token_of_run);
    let begun = worker.call("mcp.open_request", message("run-1", there));
    let (piece, _) = all_of(&mut worker, "run-1", begun);
    assert_eq!(piece["failed"]["code"], json!("ERR_PROVIDER_CONNECTION"));
    assert!(
        piece["failed"].to_string().contains("password_key"),
        "{piece}"
    );
    // The token was renewed here, without the proxy, and the proxy heard the name of the host and nothing else.
    let lines = |of: &Provider| {
        of.got()
            .iter()
            .map(|got| got.line.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(lines(&served), ["POST /token HTTP/1.1"]);
    assert_eq!(lines(&proxy), ["CONNECT tools.example:443 HTTP/1.1"]);

    // The next message goes with the password that the proxy wants, and the server that renews tokens here hears nothing of it.
    let password = ["tide", "-of-", "march"].concat();
    let wish = json!({"name": "corp-proxy", "value": password});
    ok(home.owner().call("trust.secret_set", wish));
    let file = json!({"proxy": proxy.address(), "user": "me", "password_key": "corp-proxy"});
    home.config("network.json", &file.to_string());
    let begun = worker.call("mcp.open_request", message("run-1", there));
    all_of(&mut worker, "run-1", begun);
    let given = |got: &Got| got.header("proxy-authorization").map(str::to_owned);
    let pair = STANDARD.encode(format!("me:{password}"));
    assert_eq!(
        proxy.got().iter().map(given).collect::<Vec<_>>(),
        [None, Some(format!("Basic {pair}"))]
    );
    assert!(served.got().iter().all(|got| given(got).is_none()));

    // Nobody goes around a proxy because its line is wrong.
    home.config("network.json", "{\"proxy\":\"proxy.example\"}");
    let refused = worker.call("mcp.open_request", message("run-1", there));
    assert_eq!(code_of(&refused), "ERR_SETTINGS_INVALID", "{refused}");
    assert_eq!(proxy.got().len(), 2);
}
