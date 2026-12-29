//! The spans of one run for a collector of the owner (plan §15, decision D72): who may ask, where they go, and what goes. Each collector
//! here is a server of the test on this computer.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::start_on_machine;
use common::provider::{Provider, answer};
use common::traces::{
    EXPORT, PATH, PREVIEW, RUN, asked, hex_of, home_of, home_to, owner, preview, send, span,
    spans_in, submitted_free, with_a_turn, with_many, write, yes_to,
};
use common::work::{code_of, contract, ok, submitted, system, token_of, worker};
use common::{Client, Home, devices, start};
use serde_json::{Value, json};
use std::os::unix::fs::PermissionsExt;

/// stands in: the collector of the owner, which is a program of somebody else. It speaks HTTP and answers as OTLP says.
fn collector() -> Provider {
    Provider::saying(answer("200 OK", "", "{}"))
}

fn body_of(collector: &Provider) -> Value {
    let got = collector.got();
    serde_json::from_slice(&got[0].body).unwrap()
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

/// Neither the look nor the send is this caller's, and nothing has gone.
fn may_not(caller: &mut Client, collector: &Provider, who: &str) {
    for method in [PREVIEW, EXPORT] {
        let refused = caller.call(method, asked(method));
        let code = code_of(&refused);
        assert!(
            ["ERR_DENIED", "ERR_UNAUTHENTICATED"].contains(&code),
            "{who} {method}: {refused}"
        );
    }
    assert_eq!(collector.got().len(), 0, "{who}");
}

#[test]
fn a_run_goes_to_the_collector_once_and_in_the_form_of_the_published_proto() {
    let collector = collector();
    let home = home_of(&collector);
    let mut kernel = start(&home);
    with_a_turn(&home);
    write(
        &home,
        [span("call-1", |span| {
            span["name"] = json!("harness.llm.call");
            span["parent_span_id"] = json!("turn-1");
            span["status"] = json!("ERROR");
            span["start_ns"] = json!(5_000);
            span["attributes"] = json!({
                "ttft_ms": 12, "decode_tps": 31.5, "finish_reason": "stop", "cached_tokens": null, "model_id": "big",
            });
        })],
    );
    let created = ok(system(&home).call("run.get", json!({"run_id": RUN})))["created_at"].clone();
    let mut owner = owner(&home);
    let seen = preview(&mut owner);
    assert_eq!(collector.got().len(), 0, "a look sends nothing");
    assert_eq!(seen["host"], json!(format!("127.0.0.1:{}", collector.port)));
    assert_eq!(seen["spans"], json!(2));
    let sent = ok(owner.call(EXPORT, yes_to(&seen, "export-1")));
    assert_eq!(
        sent,
        json!({
            "run_id": RUN, "host": seen["host"], "spans": 2, "taken": 2, "outcome": "taken", "http_status": 200,
            "reason": null, "rejected": 0,
        })
    );
    let [got] = collector.got().try_into().unwrap();
    assert_eq!(got.line, format!("POST {PATH} HTTP/1.1"));
    assert_eq!(
        json!([String::from_utf8(got.body).unwrap()]),
        seen["bodies"]
    );

    let body = body_of(&collector);
    let begun = time::OffsetDateTime::parse(
        created.as_str().unwrap(),
        &time::format_description::well_known::Rfc3339,
    )
    .unwrap()
    .unix_timestamp_nanos();
    let trace = hex_of(RUN, 16);
    let name = harness_protocol::brand::COMMAND;
    let whole = json!({"resourceSpans": [{
        "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": name}}]},
        "scopeSpans": [{
            "scope": {"name": name, "version": env!("CARGO_PKG_VERSION")},
            "spans": [
                {
                    "traceId": trace, "spanId": hex_of("turn-1", 8), "name": "harness.turn", "kind": 1,
                    "startTimeUnixNano": (begun + 1_000).to_string(), "endTimeUnixNano": (begun + 2_500_000).to_string(),
                    "attributes": [{"key": "turn_index", "value": {"intValue": "0"}}],
                    "droppedAttributesCount": 0, "droppedEventsCount": 0, "status": {"code": 1},
                },
                {
                    "traceId": trace, "spanId": hex_of("call-1", 8), "parentSpanId": hex_of("turn-1", 8),
                    "name": "harness.llm.call", "kind": 1,
                    "startTimeUnixNano": (begun + 5_000).to_string(), "endTimeUnixNano": (begun + 2_500_000).to_string(),
                    "attributes": [
                        {"key": "decode_tps", "value": {"doubleValue": 31.5}},
                        {"key": "finish_reason", "value": {"stringValue": "stop"}},
                        {"key": "ttft_ms", "value": {"intValue": "12"}},
                    ],
                    "droppedAttributesCount": 1, "droppedEventsCount": 0, "status": {"code": 2},
                },
            ],
        }],
    }]});
    assert_eq!(body, whole);

    // A repeat of the command says what the first one did, and sends nothing.
    assert_eq!(ok(owner.call(EXPORT, yes_to(&seen, "export-1"))), sent);
    assert_eq!(collector.got().len(), 1);
    kernel.stop();
}

#[test]
fn without_an_address_there_is_nothing_to_ask_and_no_connection() {
    for text in [None, Some("{}")] {
        let home = Home::new();
        if let Some(text) = text {
            home.config("telemetry.json", text);
        }
        let _kernel = start(&home);
        with_a_turn(&home);
        let mut owner = owner(&home);
        for method in [PREVIEW, EXPORT] {
            assert_eq!(code_of(&owner.call(method, asked(method))), "ERR_NOT_FOUND");
        }
    }
}

#[test]
fn a_run_that_is_not_there_and_one_without_spans_have_nothing_to_send() {
    let collector = collector();
    let home = home_of(&collector);
    let _kernel = start(&home);
    let mut owner = owner(&home);
    let asked = json!({"run_id": RUN});
    assert_eq!(code_of(&owner.call(PREVIEW, asked)), "ERR_NOT_FOUND");
    submitted(&mut system(&home), RUN);
    let seen = preview(&mut owner);
    assert_eq!((&seen["spans"], &seen["bodies"]), (&json!(0), &json!([])));
    let refused = owner.call(EXPORT, yes_to(&seen, "export-1"));
    assert_eq!(code_of(&refused), "ERR_NOT_FOUND");
    assert_eq!(collector.got().len(), 0);
}

// Who may ask.

#[test]
fn the_system_may_not_ask_for_it() {
    let collector = collector();
    let home = home_of(&collector);
    let _kernel = start(&home);
    with_a_turn(&home);
    may_not(&mut system(&home), &collector, "the system");
}

#[test]
fn a_run_may_not_ask_for_it() {
    let collector = collector();
    let home = home_of(&collector);
    let _kernel = start(&home);
    let token = submitted(&mut system(&home), RUN);
    write(&home, [span("turn-1", |_| {})]);
    may_not(&mut worker(&home, &token), &collector, "the run itself");
}

#[test]
fn a_helper_of_a_run_may_not_ask_for_it() {
    let collector = collector();
    let home = home_of(&collector);
    let _kernel = start(&home);
    with_a_turn(&home);
    let token = another_run(&home, "tui", json!({"parent_run_id": RUN}));
    may_not(&mut worker(&home, &token), &collector, "a helper");
}

/// A second run, in a session of its own on this surface: its token.
fn another_run(home: &Home, surface: &str, wish: Value) -> String {
    let mut system = system(home);
    let session = json!({"session_id": "sess-8", "surface": surface, "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"});
    ok(system.call("ledger.session_create", session));
    let mut contract = contract("run-2");
    contract["session_id"] = json!("sess-8");
    // A helper has no more time than the run above it.
    let end = time::OffsetDateTime::now_utc() + time::Duration::minutes(30);
    let end = harness_ledger::clock::utc_text(end.unix_timestamp() * 1000);
    contract["deadline_utc"] = json!(end);
    let mut wish = wish;
    wish["command_id"] = json!("submit-2");
    wish["contract"] = contract;
    token_of(&system.call("run.submit", wish))
}

#[test]
fn a_gateway_may_not_ask_for_it() {
    // A gateway speaks with the kernel over the connection of the system, and its chat works as a run of its own.
    let collector = collector();
    let home = home_of(&collector);
    let _kernel = start(&home);
    with_a_turn(&home);
    let token = another_run(&home, "whatsapp", json!({}));
    may_not(&mut system(&home), &collector, "the program of a gateway");
    may_not(&mut worker(&home, &token), &collector, "the run of a chat");
}

#[test]
fn a_job_of_the_clock_may_not_ask_for_it() {
    let collector = collector();
    let home = home_of(&collector);
    // On a computer that is busy work without a person has to wait, and then there is no job that could ask.
    home.calm();
    let _kernel = start_on_machine(&home, &[]);
    with_a_turn(&home);
    let token = another_run(&home, "cron", json!({"origin_id": "cron_run"}));
    may_not(&mut worker(&home, &token), &collector, "a job");
}

#[test]
fn a_run_in_the_mode_away_may_not_ask_for_it() {
    let collector = collector();
    let home = home_of(&collector);
    home.calm();
    let _kernel = start_on_machine(&home, &[]);
    let token = submitted(&mut system(&home), RUN);
    write(&home, [span("turn-1", |_| {})]);
    let until = time::OffsetDateTime::now_utc() + time::Duration::hours(1);
    let set = json!({"until_utc": harness_ledger::clock::utc_text(until.unix_timestamp() * 1000), "may_run": ["cron"]});
    let on = ok(owner(&home).call("kernel.away_mode_set", set));
    assert_eq!(on["is_on"], json!(true));
    may_not(
        &mut worker(&home, &token),
        &collector,
        "a run while the owner is away",
    );
    may_not(
        &mut system(&home),
        &collector,
        "the program while the owner is away",
    );
}

#[test]
fn a_phone_may_not_ask_for_it_also_when_it_acts_for_the_owner() {
    let collector = collector();
    let home = home_of(&collector);
    let _kernel = start(&home);
    with_a_turn(&home);
    let (_, plain) = devices::pair(&home, "a phone");
    let (_, for_owner) = devices::pair_with(&home, "my phone", json!({"acts_for_owner": true}));
    may_not(&mut devices::connect(&home, &plain), &collector, "a phone");
    may_not(
        &mut devices::connect(&home, &for_owner),
        &collector,
        "a phone that acts for the owner",
    );
}

#[test]
fn a_guest_without_a_token_or_with_a_wrong_one_may_not_ask_for_it() {
    let collector = collector();
    let home = home_of(&collector);
    let _kernel = start(&home);
    with_a_turn(&home);
    let mut guest = Client::connect(&home.socket());
    guest.handshake(None);
    may_not(&mut guest, &collector, "a guest");
    // Who shows a wrong token is not let in at all.
    let mut stranger = Client::connect(&home.socket());
    let refused = stranger.handshake(Some(&"0".repeat(64)));
    assert_eq!(code_of(&refused), "ERR_UNAUTHENTICATED", "{refused}");
}

// Where it goes.

#[test]
fn an_address_that_is_not_plain_is_refused_before_anything_is_looked_up() {
    let home = home_to("https://otel.example/v1/traces");
    let mut kernel = start(&home);
    submitted_free(&home);
    let mut owner = owner(&home);
    assert_eq!(preview(&mut owner)["host"], json!("otel.example"));
    for url in [
        "http://otel.example/v1/traces",
        "http://192.168.1.5:4318/v1/traces",
        "http://10.0.0.7:4318/v1/traces",
        "http://localhost:4318/v1/traces",
        "http://127.1:4318/v1/traces",
        "http://127.0.0.2:4318/v1/traces",
        "http://2130706433:4318/v1/traces",
        "http://0x7f000001:4318/v1/traces",
        "http://0.0.0.0:4318/v1/traces",
        "http://[::ffff:127.0.0.1]:4318/v1/traces",
        "http://127.0.0.1.otel.example/v1/traces",
        "http://127.0.0.1@otel.example.com/v1/traces",
        "http://127.0.0.1:0/v1/traces",
        "http://127.0.0.1:99999/v1/traces",
        "http://127.0.0.1:4318",
        "http://127.0.0.1:4318/",
        "http://127.0.0.1:4318//v1/traces",
        "http://127.0.0.1:4318/v1/../traces",
        "http://127.0.0.1:4318/v1/%2e%2e/traces",
        "http://127.0.0.1:4318/v1/traces?x=1",
        "http://127.0.0.1:4318/v1/traces#x",
        "http://127.0.0.1:4318\\v1/traces",
        "https://otel.example",
        "https://OTEL.example/v1/traces",
        "https://otel.example./v1/traces",
        "https://\u{3bf}tel.example/v1/traces",
        "https://otel.example:4318/v1/tra ces",
        "https://otel.example/v1/traces\r\nx: y",
        "https://user@otel.example.com/v1/traces",
        concat!("https://user:", "word@otel.example.com/v1/traces"),
        "https://[fd00::1]/v1/traces",
        "https://-otel.example/v1/traces",
        // Each of these leads to a number that nobody reads there, the first four to this computer.
        "https://2130706433/v1/traces",
        "https://0x7f000001:4318/v1/traces",
        "https://0x7f.0x1/v1/traces",
        "https://127.1/v1/traces",
        "https://0300.0250.1.5/v1/traces",
        "https://10.0.0.05/v1/traces",
        "https://10.0.0.256/v1/traces",
        "https://[::ffff:10.0.0.5]/v1/traces",
        "ftp://otel.example/v1/traces",
        "file:///v1/traces",
        "unix:///tmp/x",
        "//otel.example/v1/traces",
        "otel.example/v1/traces",
        "",
    ] {
        home.config("telemetry.json", &json!({"otlp": {"url": url}}).to_string());
        for method in [PREVIEW, EXPORT] {
            let refused = owner.call(method, asked(method));
            assert_eq!(
                code_of(&refused),
                "ERR_SETTINGS_INVALID",
                "{url}: {refused}"
            );
        }
    }
    kernel.stop();
}

/// On a host that serves many, the path says who gets it. A key can stand there too, and it is shown nowhere.
#[test]
fn the_look_says_the_path_and_of_a_part_that_can_be_a_key_only_the_beginning() {
    let home = home_to("https://otel.example/v1/traces");
    let mut kernel = start(&home);
    submitted_free(&home);
    let mut owner = owner(&home);
    let key = "k7Qz3".repeat(5);
    let hidden = format!("/in/{key}/v1/traces");
    for (path, shown) in [
        ("/v1/traces", "/v1/traces"),
        ("/api/4505281256472576/otlp", "/api/4505281256472576/otlp"),
        ("/api/4505281256472577/otlp", "/api/4505281256472577/otlp"),
        ("/a-name-of-nineteen1/t", "/a-name-of-nineteen1/t"),
        ("/a-name-of-twenty-two/t", "/a-name…/t"),
        (&hidden, "/in/k7Qz3k…/v1/traces"),
    ] {
        let url = format!("https://otel.example{path}");
        home.config("telemetry.json", &json!({"otlp": {"url": url}}).to_string());
        let seen = preview(&mut owner);
        assert_eq!(seen["host"], json!("otel.example"));
        assert_eq!(seen["path"], json!(shown));
        assert!(!seen.to_string().contains(&key), "{seen}");
    }
    kernel.stop();
    std::fs::remove_file(home.path().join("config/telemetry.json")).unwrap();
    assert!(!stands_in_a_file(&home.path(), &key), "the key was kept");
}

#[test]
fn a_key_in_the_file_is_refused_and_stands_nowhere() {
    let key = format!("{}{}", "otel-key-", "k7".repeat(9));
    let told = |file: Value| {
        let home = Home::new();
        home.config("telemetry.json", &file.to_string());
        let mut kernel = start(&home);
        submitted_free(&home);
        let mut owner = owner(&home);
        for method in [PREVIEW, EXPORT] {
            let refused = owner.call(method, asked(method));
            assert_eq!(code_of(&refused), "ERR_SETTINGS_INVALID", "{refused}");
            assert!(!refused.to_string().contains(&key), "{refused}");
        }
        kernel.stop();
        std::fs::remove_file(home.path().join("config/telemetry.json")).unwrap();
        assert!(!stands_in_a_file(&home.path(), &key), "the key was kept");
    };
    let plain = "https://otel.example/v1/traces";
    told(json!({"otlp": {"url": format!("https://x:{key}@otel.example/v1/traces")}}));
    told(json!({"otlp": {"url": format!("{plain}?key={key}")}}));
    told(json!({"otlp": {"url": plain, "headers": {"authorization": format!("Bearer {key}")}}}));
    told(json!({"otlp": {"url": plain, "token": key}}));
    told(json!({"otlp": {"url": plain}, "token": key}));
}

#[test]
fn a_file_that_others_could_have_written_or_that_says_something_else_does_not_count() {
    let collector = collector();
    let url = format!("{}{PATH}", collector.address());
    let home = home_to(&url);
    let _kernel = start(&home);
    with_a_turn(&home);
    let mut owner = owner(&home);
    let file = home.path().join("config/telemetry.json");
    let why = |owner: &mut Client| {
        let refused = owner.call(EXPORT, asked(EXPORT));
        assert_eq!(code_of(&refused), "ERR_SETTINGS_INVALID");
        let refused = owner.call(PREVIEW, asked(PREVIEW));
        assert_eq!(code_of(&refused), "ERR_SETTINGS_INVALID");
        refused["error"]["message"].as_str().unwrap().to_owned()
    };
    for (text, word) in [
        ("{", "not_json"),
        ("[]", "wrong_shape"),
        ("{\"otlp\": {}}", "wrong_shape"),
        ("{\"otlp\": {\"url\": 7}}", "wrong_shape"),
        ("{\"otlp\": {\"url\": \"a\", \"url\": \"b\"}}", "not_json"),
    ] {
        home.config("telemetry.json", text);
        let said = why(&mut owner);
        assert!(said.contains(word), "{text}: {said}");
    }
    home.config("telemetry.json", &json!({"otlp": {"url": url}}).to_string());
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o666)).unwrap();
    assert!(why(&mut owner).contains("writable_by_others"));
    let real = home.marker("elsewhere.json");
    std::fs::rename(&file, &real).unwrap();
    std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o600)).unwrap();
    std::os::unix::fs::symlink(&real, &file).unwrap();
    assert!(why(&mut owner).contains("link"));
    assert_eq!(collector.got().len(), 0);
}

#[test]
fn a_run_that_is_held_to_this_computer_goes_to_no_other() {
    let home = home_to("https://otel.example/v1/traces");
    let _kernel = start(&home);
    // The contract of these tests holds its run here.
    with_a_turn(&home);
    let mut owner = owner(&home);
    // Only the number itself is this computer, and nothing that begins like it.
    for url in [
        "https://otel.example/v1/traces",
        "https://127.0.0.1.example/v1/traces",
        "https://127.0.0.10/v1/traces",
        "https://10.0.0.7:4318/v1/traces",
        "https://localhost/v1/traces",
    ] {
        home.config("telemetry.json", &json!({"otlp": {"url": url}}).to_string());
        for method in [PREVIEW, EXPORT] {
            let refused = owner.call(method, asked(method));
            assert_eq!(code_of(&refused), "ERR_DENIED", "{url}: {refused}");
        }
    }
    let near = collector();
    home.config(
        "telemetry.json",
        &json!({"otlp": {"url": format!("{}{PATH}", near.address())}}).to_string(),
    );
    assert_eq!(ok(send(&mut owner, "export-1"))["outcome"], json!("taken"));
}

// What goes.

#[test]
fn only_the_names_and_words_of_the_list_go_and_the_rest_is_counted() {
    let collector = collector();
    let home = home_of(&collector);
    let _kernel = start(&home);
    submitted(&mut system(&home), RUN);
    let marks = ["Μαρία", "maria", "/Users/someone/taxes.txt", "s3cret-word"];
    write(
        &home,
        [
            span("turn-1", |span| {
                span["attributes"] = json!({
                    "session_id": "sess-7", "project_id": "proj-alpha", "language_mix": "el=1.00",
                    "origin_id": marks[1], "surface": "tui", "asked_model": true, "lost_spans": 0, "turn_index": 3,
                    marks[0]: 1, marks[1]: true,
                });
                span["events"] =
                    json!([{"name": marks[1], "offset_ns": 5, "attributes": {"text": marks[0]}}]);
            }),
            span("tool-1", |span| {
                span["name"] = json!("harness.tool.exec");
                span["attributes"] = json!({
                    "tool_name": marks[1], "scope": marks[1], "sandboxed": "yes", "exit_code": "0", "output_bytes": 10,
                    "compressed_bytes": {"a": 1}, "evidence_handle": marks[2], "failure_code": "ERR_MARIA", "hits": [1],
                });
            }),
            span("hook-1", |span| {
                span["name"] = json!("harness.hook.exec");
                span["attributes"] = json!({
                    "hook_id": marks[1], "event": marks[1], "verdict": "deny", "duration_ms": 4, "hook_status": marks[3],
                    "arguments_before_sha256": "0".repeat(64),
                });
            }),
        ],
    );
    let mut owner = owner(&home);
    let seen = preview(&mut owner);
    assert_eq!(
        seen["attributes"],
        json!([
            "asked_model",
            "duration_ms",
            "lost_spans",
            "output_bytes",
            "surface",
            "turn_index",
            "verdict"
        ])
    );
    assert_eq!(
        (
            &seen["spans"],
            &seen["spans_left_out"],
            &seen["attributes_left_out"],
            &seen["events_left_out"]
        ),
        (&json!(3), &json!(0), &json!(6 + 8 + 4), &json!(1))
    );
    ok(owner.call(EXPORT, yes_to(&seen, "export-1")));
    let text = String::from_utf8(collector.got()[0].body.clone()).unwrap();
    for mark in marks.iter().chain(&[
        "sess-7",
        "proj-alpha",
        "el=1.00",
        "ERR_MARIA",
        "turn-1",
        RUN,
    ]) {
        assert!(!text.contains(mark), "{mark} went out: {text}");
    }
    let spans = spans_in(&[body_of(&collector)]);
    let dropped = |name: &str| {
        let span = spans.iter().find(|span| span["name"] == json!(name));
        let span = span.expect("the span has gone");
        (
            span["droppedAttributesCount"].clone(),
            span["droppedEventsCount"].clone(),
        )
    };
    assert_eq!(dropped("harness.turn"), (json!(6), json!(1)));
    assert_eq!(dropped("harness.tool.exec"), (json!(8), json!(0)));
    assert_eq!(dropped("harness.hook.exec"), (json!(4), json!(0)));
}

#[test]
fn a_secret_that_stands_as_a_number_is_left_out_too() {
    let collector = collector();
    let home = home_of(&collector);
    let _kernel = start(&home);
    submitted(&mut system(&home), RUN);
    let mut owner = owner(&home);
    ok(owner.call(
        "trust.secret_set",
        json!({"name": "door", "value": "8675309123"}),
    ));
    write(
        &home,
        [span("turn-1", |span| {
            span["attributes"] =
                json!({"turn_index": 1, "output_bytes": 8_675_309_123_u64, "hits": 7});
        })],
    );
    let seen = preview(&mut owner);
    assert_eq!(seen["attributes"], json!(["hits", "turn_index"]));
    assert_eq!(seen["attributes_left_out"], json!(1));
    assert!(!seen["bodies"].to_string().contains("8675309123"));
}

#[test]
fn a_span_with_a_name_that_nobody_knows_is_left_out_as_a_whole() {
    // The kernel takes no such span today. A record of another build, or one that somebody has changed by hand, can have one.
    let home = home_to("http://127.0.0.1:9/v1/traces");
    let mut kernel = start(&home);
    with_a_turn(&home);
    write(
        &home,
        [span("turn-2", |span| {
            span["attributes"] = json!({"turn_index": 1, "hits": 2});
            span["events"] = json!([{"name": "x", "offset_ns": 5}]);
        })],
    );
    kernel.stop();
    let ledger = home.path().join("state/ledger.sqlite");
    let database = rusqlite::Connection::open(&ledger).unwrap();
    let changed = database
        .execute(
            "UPDATE otel_spans SET name = 'harness.maria' WHERE span_id = 'turn-2'",
            [],
        )
        .unwrap();
    assert_eq!(changed, 1);
    drop(database);
    let _kernel = start(&home);
    let seen = preview(&mut owner(&home));
    assert_eq!(
        (
            &seen["spans"],
            &seen["spans_left_out"],
            &seen["attributes_left_out"],
            &seen["events_left_out"]
        ),
        (&json!(1), &json!(1), &json!(2), &json!(1))
    );
    assert!(!seen["bodies"].to_string().contains("maria"));
}

#[test]
fn a_yes_counts_only_for_what_was_shown() {
    let collector = collector();
    let home = home_of(&collector);
    let _kernel = start(&home);
    with_a_turn(&home);
    let mut owner = owner(&home);
    let seen = preview(&mut owner);
    write(&home, [span("turn-2", |_| {})]);
    let refused = owner.call(EXPORT, yes_to(&seen, "export-1"));
    assert_eq!(code_of(&refused), "ERR_STALE_EXPORT", "{refused}");
    let seen = preview(&mut owner);
    let elsewhere = format!("{}/v2/traces", collector.address());
    home.config(
        "telemetry.json",
        &json!({"otlp": {"url": elsewhere}}).to_string(),
    );
    let refused = owner.call(EXPORT, yes_to(&seen, "export-2"));
    assert_eq!(code_of(&refused), "ERR_STALE_EXPORT", "{refused}");
    assert_eq!(collector.got().len(), 0);
    // A refused command keeps nothing, so the same one works once it names what is there.
    let seen = preview(&mut owner);
    assert_eq!(
        ok(owner.call(EXPORT, yes_to(&seen, "export-1")))["taken"],
        json!(2)
    );
}

/// Without one nobody could ask again what became of it, and a second try would send a second time.
#[test]
fn a_send_without_an_id_of_its_command_is_refused() {
    let collector = collector();
    let home = home_of(&collector);
    let _kernel = start(&home);
    with_a_turn(&home);
    let mut owner = owner(&home);
    let mut yes = yes_to(&preview(&mut owner), "export-1");
    yes.as_object_mut().unwrap().remove("command_id");
    let refused = owner.call(EXPORT, yes);
    assert_eq!(code_of(&refused), "ERR_SCHEMA_REQUIRED", "{refused}");
    assert_eq!(collector.got().len(), 0);
}

#[test]
fn a_yes_counts_for_every_request_and_not_only_for_the_first() {
    let collector = collector();
    let home = home_of(&collector);
    let _kernel = start(&home);
    with_many(&home, 501);
    let mut owner = owner(&home);
    let seen = preview(&mut owner);
    // It begins last, so it changes only the second request.
    write(
        &home,
        [span("turn-late", |span| span["start_ns"] = json!(2_000))],
    );
    assert_eq!(preview(&mut owner)["bodies"][0], seen["bodies"][0]);
    let refused = owner.call(EXPORT, yes_to(&seen, "export-1"));
    assert_eq!(code_of(&refused), "ERR_STALE_EXPORT", "{refused}");
    assert_eq!(collector.got().len(), 0);
}

#[test]
fn the_record_has_one_entry_with_the_run_the_host_the_number_and_the_outcome() {
    let collector = collector();
    let home = home_to(&format!("{}/v1/private-corner", collector.address()));
    let mut kernel = start(&home);
    with_a_turn(&home);
    let sent = ok(send(&mut owner(&home), "export-1"));
    kernel.stop();
    let database = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    let rows: Vec<(String, String, String, String)> = database
        .prepare(
            "SELECT principal, status, decision_json, answer_json FROM commands WHERE method = ?1",
        )
        .unwrap()
        .query_map([EXPORT], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let [(principal, status, decision, kept)] = &rows[..] else {
        panic!("one entry: {rows:?}")
    };
    assert_eq!((principal.as_str(), status.as_str()), ("owner", "done"));
    let host = format!("127.0.0.1:{}", collector.port);
    assert_eq!(
        serde_json::from_str::<Value>(decision).unwrap(),
        json!({"run_id": RUN, "host": host, "spans": 1})
    );
    assert_eq!(serde_json::from_str::<Value>(kept).unwrap(), sent);
    let log = std::fs::read_to_string(home.path().join("logs/kernel.log")).unwrap();
    let line = format!("{EXPORT} run={RUN} host={host} spans=1 taken=1 outcome=taken status=200");
    assert!(log.lines().any(|one| one == line), "{log}");
    std::fs::remove_file(home.path().join("config/telemetry.json")).unwrap();
    assert!(!stands_in_a_file(&home.path(), "private-corner"));
}

/// A home whose owner has set this address, and with it a key by its name.
fn home_with_a_key(collector: &Provider, more: Value) -> Home {
    let home = Home::new();
    set_key(&home, collector, more);
    home
}

fn set_key(home: &Home, collector: &Provider, more: Value) {
    let mut otlp = json!({"url": format!("{}{PATH}", collector.address())});
    otlp.as_object_mut()
        .unwrap()
        .extend(more.as_object().unwrap().clone());
    home.config("telemetry.json", &json!({"otlp": otlp}).to_string());
}

fn key_of_the_collector() -> String {
    ["otel", "K7".repeat(9).as_str()].join("-")
}

#[test]
fn a_collector_that_wants_a_key_gets_the_stored_one_in_its_header_and_the_look_names_both() {
    let key = key_of_the_collector();
    for (more, header, sent) in [
        (
            json!({"key": "my-collector"}),
            "authorization",
            format!("Bearer {key}"),
        ),
        (
            json!({"key": "my-collector", "header": "x-honeycomb-team"}),
            "x-honeycomb-team",
            key.clone(),
        ),
    ] {
        let collector = collector();
        let home = home_with_a_key(&collector, more);
        let mut kernel = start(&home);
        with_a_turn(&home);
        let mut owner = owner(&home);
        ok(owner.call(
            "trust.secret_set",
            json!({"name": "my-collector", "value": key}),
        ));
        let seen = preview(&mut owner);
        assert_eq!(seen["key_name"], json!("my-collector"));
        assert_eq!(seen["key_header"], json!(header));
        let done = ok(owner.call(EXPORT, yes_to(&seen, "export-1")));
        assert_eq!(done["outcome"], json!("taken"), "{done}");
        let [got] = collector.got().try_into().unwrap();
        assert_eq!(got.header(header), Some(sent.as_str()));
        assert_eq!(
            got.headers
                .iter()
                .filter(|(_, value)| value.contains(&key))
                .count(),
            1
        );
        assert!(!String::from_utf8(got.body).unwrap().contains(&key));
        assert!(!format!("{seen}{done}").contains(&key));
        kernel.stop();
        assert!(!stands_in_a_file(&home.path(), &key), "the key was kept");
    }
}

#[test]
fn without_a_key_in_the_file_none_goes_and_the_look_says_so() {
    let collector = collector();
    let home = home_of(&collector);
    let _kernel = start(&home);
    with_a_turn(&home);
    let mut owner = owner(&home);
    ok(owner.call(
        "trust.secret_set",
        json!({"name": "my-collector", "value": key_of_the_collector()}),
    ));
    let seen = preview(&mut owner);
    for name in ["key_name", "key_header"] {
        assert_eq!(seen.get(name), Some(&Value::Null), "{seen}");
    }
    ok(owner.call(EXPORT, yes_to(&seen, "export-1")));
    let [got] = collector.got().try_into().unwrap();
    assert_eq!(got.header("authorization"), None);
}

/// The look finds it in the store, and only the sending needs its value.
#[test]
fn a_stored_key_that_no_header_can_have_stops_the_export_and_nothing_leaves() {
    let collector = collector();
    let home = home_with_a_key(&collector, json!({"key": "my-collector"}));
    let _kernel = start(&home);
    with_a_turn(&home);
    let mut owner = owner(&home);
    ok(owner.call(
        "trust.secret_set",
        json!({"name": "my-collector", "value": "words with a space"}),
    ));
    let seen = preview(&mut owner);
    let done = ok(owner.call(EXPORT, yes_to(&seen, "export-1")));
    assert_eq!(done["outcome"], json!("refused"), "{done}");
    assert_eq!(done["reason"], json!("key"), "{done}");
    assert_eq!(done["taken"], json!(0), "{done}");
    assert_eq!(collector.got().len(), 0);
}

/// A key that was not on the screen does not go, and neither does the same one in another header.
#[test]
fn a_yes_counts_for_the_key_and_the_header_that_were_shown() {
    let collector = collector();
    let home = home_with_a_key(&collector, json!({"key": "first"}));
    let _kernel = start(&home);
    with_a_turn(&home);
    let mut owner = owner(&home);
    for name in ["first", "second"] {
        let wish = json!({"name": name, "value": format!("{name}-{}", key_of_the_collector())});
        ok(owner.call("trust.secret_set", wish));
    }
    let seen = preview(&mut owner);
    for (at, more) in [
        json!({"key": "second"}),
        json!({"key": "first", "header": "x-api-key"}),
        json!({}),
    ]
    .into_iter()
    .enumerate()
    {
        set_key(&home, &collector, more);
        let refused = owner.call(EXPORT, yes_to(&seen, &format!("export-{at}")));
        assert_eq!(code_of(&refused), "ERR_STALE_EXPORT", "{refused}");
    }
    assert_eq!(collector.got().len(), 0);
}

#[test]
fn a_key_that_cannot_go_stops_the_export_before_the_question_and_its_name_is_not_repeated() {
    let collector = collector();
    // Somebody can write the key itself in the place of its name.
    let key = key_of_the_collector().to_lowercase();
    let home = home_with_a_key(&collector, json!({"key": key}));
    let mut kernel = start(&home);
    with_a_turn(&home);
    let mut owner = owner(&home);
    ok(owner.call(
        "trust.secret_set",
        json!({"name": "stored", "value": "any-key-of-a-test"}),
    ));
    ok(owner.call(
        "trust.secret_command",
        json!({"name": "printed", "command": ["/bin/echo", "from-a-program"]}),
    ));
    for (more, fault) in [
        (json!({"key": key}), "key_missing"),
        (json!({"key": "No Name!"}), "key_name"),
        (json!({"key": "printed"}), "key_of_a_program"),
        (json!({"key": "stored", "header": "host"}), "key_header"),
        (
            json!({"key": "stored", "header": "content-length"}),
            "key_header",
        ),
        (
            json!({"key": "stored", "header": "X-Api-Key"}),
            "key_header",
        ),
        (json!({"key": "stored", "header": "x\r\ny"}), "key_header"),
        (
            json!({"key": "stored", "header": "content-type"}),
            "key_header",
        ),
        (json!({"header": "x-api-key"}), "key_header"),
    ] {
        set_key(&home, &collector, more.clone());
        for method in [PREVIEW, EXPORT] {
            let refused = owner.call(method, asked(method));
            assert_eq!(
                code_of(&refused),
                "ERR_SETTINGS_INVALID",
                "{more}: {refused}"
            );
            let said = &refused["error"]["data"]["details"]["fault"];
            assert_eq!(said, &json!(fault), "{more}: {refused}");
            assert!(!refused.to_string().contains(&key), "{refused}");
        }
    }
    assert_eq!(collector.got().len(), 0);
    kernel.stop();
    std::fs::remove_file(home.path().join("config/telemetry.json")).unwrap();
    assert!(!stands_in_a_file(&home.path(), &key), "it was kept");
}
