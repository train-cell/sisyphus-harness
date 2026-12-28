//! Messages of a run to a server of tools that wants a key of the owner (plan M8.2, H4, Appendix B "Brokered use"). The owner names the key in
//! `config/mcp.json`, and the kernel adds it. The server is one of the test on this computer, and each key is made up.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::start_with_vault;
use common::messages::{all_of, message, stands_in_a_file, submit};
use common::provider::{Got, Provider, answer};
use common::work::{code_of, ok, system, worker};
use common::{Client, Home, start};
use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;

/// Put together at run time, and in no file of the test.
fn key(name: &str) -> String {
    ["key", name, "Zx81QvLm2Rk09pTqWe"].join("-")
}

/// Says back every header that can have a key in it.
fn server() -> Provider {
    Provider::new(|got: &Got, mut stream| {
        let heard = [got.header("x-api-key"), got.header("authorization")];
        let body = json!({"you_sent": heard}).to_string();
        // The kernel can have ended the request.
        let _ = stream.write_all(answer("200 OK", "", &body).as_bytes());
    })
}

fn keep(home: &Home, name: &str) {
    let wish = json!({"name": name, "value": key(name)});
    ok(home.owner().call("trust.secret_set", wish));
}

/// The file of the owner with one server.
fn entry(home: &Home, address: &str, key: &Value) {
    let mut one =
        json!({"type": "http", "url": format!("{address}/mcp"), "headers": {"X-Region": "Attica"}});
    if !key.is_null() {
        one["key"] = key.clone();
    }
    let file = json!({"mcpServers": {"tickets": one, "other": {"command": "other-server"}}});
    home.config("mcp.json", &file.to_string());
}

fn asks_with(address: &str, key: &Value) -> Value {
    let mut wish = message("run-1", address);
    wish["key"] = key.clone();
    wish
}

/// A run in a home with this file, and its worker.
fn run_in(home: &Home, project: &tempfile::TempDir) -> Client {
    worker(home, &submit(home, project.path(), "run-1", |_| {}))
}

#[test]
fn a_message_goes_out_with_the_key_that_the_owner_has_named_and_nobody_else_has_it() {
    let served = server();
    let address = served.address();
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let mut kernel = start_with_vault(&home, &[]);
    keep(&home, "tickets");
    let mut worker = run_in(&home, &project);
    // A header has one name in every spelling, and without one the key goes as most services want it.
    for (named, asked, header, value) in [
        (
            json!({"name": "tickets", "header": "X-API-Key"}),
            json!({"name": "tickets", "header": "x-api-key"}),
            "x-api-key",
            key("tickets"),
        ),
        (
            json!({"name": "tickets"}),
            json!({"name": "tickets"}),
            "authorization",
            format!("Bearer {}", key("tickets")),
        ),
    ] {
        entry(&home, &address, &named);
        let begun = worker.call("mcp.open_request", asks_with(&address, &asked));
        let (piece, text) = all_of(&mut worker, "run-1", begun);
        assert_eq!(piece["status"], json!(200), "{piece}");
        assert!(text.contains("***") && !text.contains("Zx81"), "{text}");
        let got = served.got().pop().unwrap();
        assert_eq!(got.header(header), Some(value.as_str()));
        let others = ["authorization", "x-api-key"].map(|name| got.header(name).is_some());
        assert_eq!(others.iter().filter(|is_there| **is_there).count(), 1);
        assert_eq!(got.line, "POST /mcp HTTP/1.1");
        // What stands in the file beside the key is no business of the kernel, and the run says that it does not go along.
        assert_eq!(got.header("x-region"), None);
    }
    kernel.stop();
    assert!(!stands_in_a_file(&home.path(), &key("tickets")));
}

#[test]
fn a_key_goes_only_where_the_file_of_the_owner_says_and_only_as_the_person_was_asked() {
    let served = server();
    let address = served.address();
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = start(&home);
    keep(&home, "tickets");
    keep(&home, "bank");
    let mut worker = run_in(&home, &project);
    let named = json!({"name": "tickets", "header": "x-api-key"});
    let mut refused = |wish: Value, why: &str| {
        let answer = worker.call("mcp.open_request", wish);
        assert_eq!(code_of(&answer), "ERR_DENIED", "{why}: {answer}");
        assert!(!answer.to_string().contains("bank"), "{why}: {answer}");
    };
    refused(asks_with(&address, &named), "there is no file");
    entry(&home, &address, &Value::Null);
    refused(asks_with(&address, &named), "the file names no key");

    entry(&home, &address, &named);
    for (why, asked) in [
        (
            "another key",
            json!({"name": "bank", "header": "x-api-key"}),
        ),
        (
            "another header",
            json!({"name": "tickets", "header": "x-key"}),
        ),
        ("no header", json!({"name": "tickets"})),
    ] {
        refused(asks_with(&address, &asked), why);
    }
    for (member, value) in [
        ("resource", format!("{address}/other")),
        ("resource", format!("{address}/mcp/")),
        ("server", "other".to_owned()),
        ("server", "nobody".to_owned()),
    ] {
        let mut wish = asks_with(&address, &named);
        wish[member] = json!(value);
        refused(wish, &value);
    }
    // The owner changes the file between the question and the message.
    entry(
        &home,
        &address,
        &json!({"name": "bank", "header": "x-api-key"}),
    );
    refused(
        asks_with(&address, &named),
        "the file names another one now",
    );
    // One that is switched off starts in no run.
    let off = json!({"mcpServers": {"tickets": {"url": format!("{address}/mcp"), "enabled": false, "key": named}}});
    home.config("mcp.json", &off.to_string());
    refused(asks_with(&address, &named), "it is switched off");
    assert!(served.got().is_empty());
}

#[test]
fn a_file_that_cannot_count_a_header_with_another_meaning_and_a_key_that_is_not_there_stop_the_message()
 {
    let served = server();
    let address = served.address();
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = start(&home);
    let mut worker = run_in(&home, &project);
    let named = json!({"name": "tickets"});
    entry(&home, &address, &named);
    let begun = worker.call("mcp.open_request", asks_with(&address, &named));
    assert_eq!(code_of(&begun), "ERR_SECRET_MISSING", "{begun}");

    keep(&home, "tickets");
    // Somebody can have written the key itself where its name belongs.
    let typed = ["Sk", "Zx81 typed"].join("-");
    let one = |key: Value| {
        json!({"mcpServers": {"tickets": {"url": format!("{address}/mcp"), "key": key}}})
            .to_string()
    };
    for text in [
        "{\"mcpServers\": {}} // mine".to_owned(),
        "[]".to_owned(),
        one(json!(typed)),
        one(json!({"name": typed})),
        one(json!({"name": "tickets", "value": typed})),
        one(json!({"name": "tickets", "header": "Host"})),
        one(json!({"name": "tickets", "header": "accept"})),
        one(json!({"name": "tickets", "header": "Mcp-Session-Id"})),
        one(json!({"name": "tickets", "header": "x key"})),
        one(json!({"name": "tickets", "header": ""})),
    ] {
        home.config("mcp.json", &text);
        let refused = worker.call("mcp.open_request", asks_with(&address, &named));
        assert_eq!(
            code_of(&refused),
            "ERR_SETTINGS_INVALID",
            "{text}: {refused}"
        );
        assert!(!refused.to_string().contains("Zx81"), "{refused}");
    }
    // What a run asks for is judged in the same way.
    entry(&home, &address, &named);
    let refused = worker.call(
        "mcp.open_request",
        asks_with(&address, &json!({"name": "tickets", "header": "Host"})),
    );
    assert_eq!(code_of(&refused), "ERR_DENIED", "{refused}");
    assert!(served.got().is_empty());
}

#[test]
fn a_message_has_no_part_of_the_key_and_no_header_of_the_run_takes_its_place() {
    let served = server();
    let address = served.address();
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = start(&home);
    keep(&home, "tickets");
    let named = json!({"name": "tickets", "header": "x-api-key"});
    entry(&home, &address, &named);
    let mut worker = run_in(&home, &project);
    let mut with_key = asks_with(&address, &named);
    with_key["body"] = json!(json!({"text": key("tickets")}).to_string());
    let mut with_header = asks_with(&address, &named);
    with_header["headers"] = json!([{"name": "x-api-key", "value": "mine-and-no-other"}]);
    for wish in [with_key, with_header] {
        let begun = worker.call("mcp.open_request", wish);
        let (piece, _) = all_of(&mut worker, "run-1", begun);
        assert_eq!(piece["failed"]["code"], json!("ERR_DENIED"), "{piece}");
    }
    // A run that names no key is one without a sign-in, and gets none.
    let begun = worker.call("mcp.open_request", message("run-1", &address));
    let (piece, _) = all_of(&mut worker, "run-1", begun);
    assert_eq!(piece["failed"]["code"], json!("ERR_SIGN_IN_NEEDED"));
    // Nothing of this run leaves this computer, so its key goes nowhere either.
    let there = "https://mcp.example.com";
    entry(&home, there, &named);
    let token = submit(&home, project.path(), "run-2", |contract| {
        contract["privacy"] = json!({"local_only": true, "allowed_providers": []});
    });
    let mut wish = message("run-2", there);
    wish["key"] = named;
    let refused = common::work::worker(&home, &token).call("mcp.open_request", wish);
    assert_eq!(code_of(&refused), "ERR_DENIED", "{refused}");
    assert!(served.got().is_empty());
}

#[test]
fn a_key_that_a_program_of_the_owner_prints_goes_along_too() {
    let served = server();
    let address = served.address();
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let mut kernel = start(&home);
    let printer = home.path().join("manager");
    let printed = key("printed");
    let (first, second) = printed.split_at(9);
    fs::write(
        &printer,
        format!("#!/bin/sh\nprintf '%s%s\\n' '{first}' '{second}'\n"),
    )
    .unwrap();
    fs::set_permissions(&printer, fs::Permissions::from_mode(0o700)).unwrap();
    let command = [printer.canonicalize().unwrap()];
    let wish = json!({"command_id": "cmd-1", "name": "tickets", "command": command});
    ok(home.owner().call("trust.secret_command", wish));
    let named = json!({"name": "tickets", "header": "x-api-key"});
    entry(&home, &address, &named);
    let mut worker = run_in(&home, &project);
    let begun = worker.call("mcp.open_request", asks_with(&address, &named));
    let (piece, text) = all_of(&mut worker, "run-1", begun);
    assert_eq!(piece["status"], json!(200), "{piece}");
    assert!(!text.contains("Zx81"), "{text}");
    let got = served.got().pop().unwrap();
    assert_eq!(got.header("x-api-key"), Some(printed.as_str()));
    let hidden = ok(system(&home).call("trust.redact", json!({"text": printed})));
    assert_eq!(hidden, json!({"text": "***"}));
    kernel.stop();
}
