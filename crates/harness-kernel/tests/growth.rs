//! What a request really had in tokens (plan H6, M5.6): one row of numbers when a call has ended, and nothing when nobody can say.
//! Everything here goes through the real kernel. Only the provider is played.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::kills::wait_death;
use common::provider::{Provider, answer, home_with, keep_key, reserve};
use common::work::{code_of, contract, moves, ok, system, token_of, worker};
use common::{Client, Home, start};
use rusqlite::types::Value as Cell;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const RUN: &str = "run-secret-name";
const WORDS: &str = "Η πορτοκαλιά αλεπού remembers nothing";

/// A run whose worker has told which model it has, as the real worker does before its first request.
fn begun(home: &Home, run_id: &str, version: &str) -> Client {
    let mut system = system(home);
    let mut wish = contract(run_id);
    wish["privacy"] = json!({"local_only": false, "allowed_providers": ["cloud"]});
    system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    let submitted = system.call(
        "run.submit",
        json!({"command_id": format!("submit-{run_id}"), "contract": wish}),
    );
    let mut worker = worker(home, &token_of(&submitted));
    ok(worker.call("run.append_event", moves(run_id, "running")));
    ok(worker.call("run.append_event", setup(run_id, "cloud/big", version)));
    worker
}

fn setup(run_id: &str, model: &str, version: &str) -> Value {
    json!({"run_id": run_id, "event_type": "status", "payload": {"phase": "setup", "model": model,
        "model_version": version, "model_quantization": "q8", "context_window": 8192}})
}

fn body(text: &str) -> Value {
    json!({"model": "big", "max_tokens": 100, "stream": true,
        "messages": [{"role": "system", "content": "You are careful. Say what you know."}, {"role": "user", "content": text}],
        "tools": [{"type": "function", "function": {"name": "read", "description": "Reads a file.", "parameters": {"type": "object"}}}]})
}

/// One request until its answer has ended. Returns the name of its reservation.
fn asked(home: &Home, worker: &mut Client, run_id: &str, body: &Value) -> String {
    let entry_id = reserve(home, run_id, json!({}));
    let wish = json!({"run_id": run_id, "entry_id": entry_id, "provider": "cloud", "path": "chat/completions", "body": body});
    let begun = ok(worker.call("provider.open_request", wish));
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        assert!(Instant::now() < deadline, "the answer never ends");
        let wish = json!({"run_id": run_id, "request_id": begun["request_id"], "wait_ms": 5_000});
        if ok(worker.call("provider.read_answer", wish))["has_ended"] == json!(true) {
            return entry_id;
        }
    }
}

/// `change` has the members beside the names.
fn settled(home: &Home, run_id: &str, entry_id: &str, change: Value) -> Value {
    let mut wish = json!({"run_id": run_id, "lease_epoch": 1, "entry_id": entry_id, "outcome": "used", "tokens": 50});
    for (name, value) in change.as_object().unwrap() {
        wish[name] = value.clone();
        if value.is_null() {
            wish.as_object_mut().unwrap().remove(name);
        }
    }
    let mut system = system(home);
    wish["lease_epoch"] =
        ok(system.call("run.get", json!({"run_id": run_id})))["lease_epoch"].clone();
    system.call("guards.settle", wish)
}

fn rows(home: &Home) -> Vec<Vec<(String, Cell)>> {
    let raw = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    let mut statement = raw
        .prepare("SELECT * FROM token_pairs ORDER BY pair_number")
        .unwrap();
    let names: Vec<String> = statement.column_names().map(str::to_owned).collect();
    let rows = statement.query_map([], |row| {
        let cells = names
            .iter()
            .enumerate()
            .map(|(at, name)| Ok((name.clone(), row.get(at)?)));
        cells.collect::<rusqlite::Result<Vec<_>>>()
    });
    rows.unwrap().map(Result::unwrap).collect()
}

fn number(row: &[(String, Cell)], name: &str) -> i64 {
    match row.iter().find(|(known, _)| known == name) {
        Some((_, Cell::Integer(number))) => *number,
        other => panic!("{name}: {other:?}"),
    }
}

fn is_somewhere_below(folder: &std::path::Path, text: &str) -> bool {
    std::fs::read_dir(folder).unwrap().flatten().any(|entry| {
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            return is_somewhere_below(&entry.path(), text);
        }
        let has = |bytes: Vec<u8>| {
            bytes
                .windows(text.len())
                .any(|part| part == text.as_bytes())
        };
        kind.is_file() && std::fs::read(entry.path()).is_ok_and(has)
    })
}

#[test]
fn a_call_that_ended_leaves_one_row_of_numbers_and_nothing_of_its_text_or_its_run() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let mut kernel = start(&home);
    keep_key(&home);
    let mut worker = begun(&home, RUN, "2026-12-01");
    let entry = asked(&home, &mut worker, RUN, &body(WORDS));
    assert!(
        rows(&home).is_empty(),
        "the provider has not said anything yet"
    );
    ok(settled(&home, RUN, &entry, json!({"input_tokens": 61})));
    let [row] = rows(&home).try_into().unwrap();
    let text = |name: &str| {
        row.iter()
            .find(|(known, _)| known == name)
            .unwrap()
            .1
            .clone()
    };
    let of = |text: &str| Cell::Text(text.to_owned());
    assert_eq!(text("provider_id"), of("cloud"));
    assert_eq!(text("model_id"), of("big"));
    assert_eq!(text("model_version"), of("2026-12-01"));
    assert_eq!(text("quantization"), of("q8"));
    assert_eq!(
        (
            number(&row, "reported_tokens"),
            number(&row, "window_tokens")
        ),
        (61, 8192)
    );
    let kinds = [
        "greek_tokens",
        "english_tokens",
        "code_tokens",
        "mixed_tokens",
        "tool_tokens",
    ];
    let guesses = kinds.map(|kind| number(&row, kind));
    let guessed: i64 = guesses.iter().sum();
    assert!((40..160).contains(&guessed), "{guesses:?}");
    assert!(
        guesses[4] > 15,
        "the tools are weighed as tools: {guesses:?}"
    );
    assert!((guessed..=guessed * 2).contains(&number(&row, "bound_tokens")));
    // Four names, a time, and numbers. A name of the run, of its session or of the reservation would be a trace of what somebody did.
    let words: Vec<&str> = row
        .iter()
        .filter(|(_, cell)| !matches!(cell, Cell::Integer(_)))
        .map(|(name, _)| name.as_str())
        .collect();
    assert_eq!(
        words,
        [
            "provider_id",
            "model_id",
            "model_version",
            "quantization",
            "created_at"
        ]
    );
    for cell in row.iter().map(|(_, cell)| format!("{cell:?}")) {
        assert!(
            !cell.contains(RUN) && !cell.contains("sess-7") && !cell.contains(&entry),
            "{cell}"
        );
    }
    kernel.stop();
    assert!(
        !is_somewhere_below(&home.path(), "πορτοκαλιά αλεπού"),
        "the text was kept"
    );
}

#[test]
fn nothing_is_kept_when_nobody_can_say_what_the_provider_has_counted() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let mut worker = begun(&home, RUN, "1");
    let words = body(WORDS);
    let bytes = words.to_string().len();
    let picture = json!({"model": "big", "max_tokens": 100, "messages": [{"role": "user", "content": [
        {"type": "text", "text": "What is this?"},
        {"type": "image_url", "image_url": {"url": "data:image/png;base64,QUJD"}}]}]});
    let cases = [
        (&words, json!({}), "no report"),
        (&words, json!({"input_tokens": 0}), "zero"),
        (&words, json!({"input_tokens": -4}), "negative"),
        (
            &words,
            json!({"input_tokens": bytes + 1}),
            "more tokens than bytes",
        ),
        (
            &words,
            json!({"input_tokens": 9_007_199_254_740_991_i64}),
            "the largest number that the kernel reads",
        ),
        (
            &words,
            json!({"outcome": "unknown", "tokens": null}),
            "a call that was cut off",
        ),
        (
            &words,
            json!({"outcome": "not_made", "tokens": null}),
            "a call that was not made",
        ),
        (&picture, json!({"input_tokens": 40}), "a picture"),
    ];
    for (body, change, case) in cases {
        let entry = asked(&home, &mut worker, RUN, body);
        // The money counts all the same: what the provider says about its tokens never stops a settlement.
        assert_eq!(
            settled(&home, RUN, &entry, change)["error"],
            Value::Null,
            "{case}"
        );
        assert!(rows(&home).is_empty(), "{case}");
    }
    // A report of a call that nobody has made has no text beside it.
    let entry = reserve(&home, RUN, json!({}));
    ok(settled(&home, RUN, &entry, json!({"input_tokens": 40})));
    assert!(rows(&home).is_empty());
    // A call that was not made and one that nobody can tell the end of have no number at all, and saying one is a mistake of the caller.
    for outcome in ["not_made", "unknown"] {
        let entry = asked(&home, &mut worker, RUN, &words);
        let change =
            |tokens: Value| json!({"outcome": outcome, "tokens": null, "input_tokens": tokens});
        let refused = settled(&home, RUN, &entry, change(json!(40)));
        assert_eq!(code_of(&refused), "ERR_SCHEMA_UNKNOWN_FIELD", "{outcome}");
        ok(settled(&home, RUN, &entry, change(Value::Null)));
        assert!(rows(&home).is_empty(), "{outcome}");
    }
    // And as many tokens as bytes are possible.
    let entry = asked(&home, &mut worker, RUN, &words);
    ok(settled(&home, RUN, &entry, json!({"input_tokens": bytes})));
    assert_eq!(rows(&home).len(), 1);
}

#[test]
fn nothing_is_kept_for_a_run_that_has_not_said_which_model_it_has() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let mut worker = begun(&home, RUN, "1");
    // Another model than the one that is asked: nobody knows the version of that one.
    ok(worker.call("run.append_event", setup(RUN, "cloud/another", "7")));
    let entry = asked(&home, &mut worker, RUN, &body(WORDS));
    ok(settled(&home, RUN, &entry, json!({"input_tokens": 40})));
    assert!(rows(&home).is_empty());
    // No cloud says how small its model was made. That is known, and it is no reason to keep nothing.
    let mut unsaid = setup(RUN, "cloud/big", "7");
    unsaid["payload"]["model_quantization"] = Value::Null;
    ok(worker.call("run.append_event", unsaid));
    let entry = asked(&home, &mut worker, RUN, &body(WORDS));
    ok(settled(&home, RUN, &entry, json!({"input_tokens": 40})));
    let [row] = rows(&home).try_into().unwrap();
    let named = |name: &str| {
        row.iter()
            .find(|(known, _)| known == name)
            .unwrap()
            .1
            .clone()
    };
    assert_eq!(named("model_version"), Cell::Text("7".into()));
    assert_eq!(named("quantization"), Cell::Null);
}

#[test]
fn nothing_is_kept_for_a_model_that_is_counted_exactly() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let models = tempfile::TempDir::new().unwrap();
    let folder = models.path().join("big");
    std::fs::create_dir_all(&folder).unwrap();
    let tokenizer = json!({
        "version": "1.0", "truncation": null, "padding": null, "added_tokens": [], "normalizer": null,
        "pre_tokenizer": {"type": "WhitespaceSplit"}, "post_processor": null, "decoder": null,
        "model": {"type": "WordLevel", "vocab": {"?": 0, "μνήμη": 1}, "unk_token": "?"}
    });
    std::fs::write(folder.join("tokenizer.json"), tokenizer.to_string()).unwrap();
    std::fs::write(folder.join("chat_template.jinja"), "{{ messages }}").unwrap();
    let discover = |tokens: fn(u64) -> u64| {
        let kinds = ["greek", "english", "code", "mixed", "tool_schema"];
        let samples: Vec<Value> = (kinds.iter().zip(20_u64..))
            .map(|(kind, words)| json!({"text_class": kind, "input": "μνήμη ".repeat(words as usize), "tokens": tokens(words)}))
            .collect();
        let wish = json!({"root": models.path(), "model_id": "big", "samples": samples});
        ok(system(&home).call("tokenizer.discover_local", wish))["profiles"][0]["profile"]["count_method"].clone()
    };
    let mut worker = begun(&home, RUN, "1");
    assert_eq!(discover(|words| words), json!("exact"));
    let entry = asked(&home, &mut worker, RUN, &body(WORDS));
    ok(settled(&home, RUN, &entry, json!({"input_tokens": 40})));
    assert!(rows(&home).is_empty());
}

#[test]
fn a_request_that_was_refused_as_too_long_leaves_a_row_without_a_number() {
    // What providers say, in their own words.
    let too_long = [
        r#"{"error":{"message":"This model's maximum context length is 8192 tokens.","code":"context_length_exceeded"}}"#,
        r#"{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 210000 tokens > 200000 maximum"}}"#,
        r#"{"error":{"message":"the request exceeds the available context size, try increasing it"}}"#,
        r#"{"error":{"message":"The input token count exceeds the maximum number of tokens allowed"}}"#,
    ];
    let others = [
        r#"{"error":{"message":"max_tokens is too large"}}"#,
        r#"{"error":{"message":"unknown model"}}"#,
    ];
    let words: Vec<&str> = too_long.iter().chain(&others).copied().collect();
    let count = std::sync::atomic::AtomicUsize::new(0);
    let said: Vec<String> = words
        .iter()
        .map(|text| answer("400 Bad Request", "", text))
        .collect();
    let provider = Provider::new(move |_, mut stream| {
        let at = count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        std::io::Write::write_all(&mut stream, said[at].as_bytes()).unwrap();
    });
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let mut worker = begun(&home, RUN, "1");
    for (at, case) in words.iter().enumerate() {
        let entry = asked(&home, &mut worker, RUN, &body(WORDS));
        ok(settled(
            &home,
            RUN,
            &entry,
            json!({"outcome": "not_made", "tokens": null}),
        ));
        let rows = rows(&home);
        assert_eq!(rows.len(), (at + 1).min(too_long.len()), "{case}");
        let told = rows
            .last()
            .unwrap()
            .iter()
            .find(|(name, _)| name == "reported_tokens");
        assert_eq!(told.unwrap().1, Cell::Null, "{case}");
    }
}

#[test]
fn a_kernel_that_is_killed_between_the_answer_and_the_row_loses_only_that_row() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let mut kernel = start(&home);
    keep_key(&home);
    let mut worker = begun(&home, RUN, "1");
    for tokens in [40, 41] {
        let entry = asked(&home, &mut worker, RUN, &body(WORDS));
        ok(settled(&home, RUN, &entry, json!({"input_tokens": tokens})));
    }
    let lost = asked(&home, &mut worker, RUN, &body(WORDS));
    kernel.child.kill().unwrap();
    wait_death(&mut kernel);
    let _next = start(&home);
    // The settlement itself is whole. Nobody knows any more what was in the request, so there is no row for it.
    ok(settled(&home, RUN, &lost, json!({"input_tokens": 42})));
    let told: Vec<i64> = rows(&home)
        .iter()
        .map(|row| number(row, "reported_tokens"))
        .collect();
    assert_eq!(told, [40, 41]);
}

/// A server on this computer that wants no key is asked by the run itself. The kernel has not seen the request, so the run shows it.
#[test]
fn a_request_that_did_not_go_through_the_kernel_leaves_the_same_row() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let mut kernel = start(&home);
    keep_key(&home);
    let mut worker = begun(&home, RUN, "1");
    let mut other = begun(&home, "run-other", "1");
    let words = body(WORDS);
    let shown = |run_id: &str, entry_id: &str, refusal: Value| {
        json!({"run_id": run_id, "entry_id": entry_id, "provider": "cloud", "model_id": "big",
            "body": words.to_string(), "refusal": refusal})
    };
    let carried = asked(&home, &mut worker, RUN, &words);
    ok(settled(&home, RUN, &carried, json!({"input_tokens": 61})));

    let entry = reserve(&home, RUN, json!({}));
    let told = worker.call("tokenizer.weigh_request", shown(RUN, &entry, Value::Null));
    assert_eq!(ok(told), json!({"is_weighed": true}));
    // Another run says something else about the same reservation, and it is heard for nobody.
    let mut false_words = shown("run-other", &entry, Value::Null);
    false_words["body"] = json!(body(&WORDS.repeat(50)).to_string());
    ok(other.call("tokenizer.weigh_request", false_words));
    assert_eq!(
        rows(&home).len(),
        1,
        "the provider has not said anything yet"
    );
    ok(settled(&home, RUN, &entry, json!({"input_tokens": 61})));
    let [first, second] = rows(&home).try_into().unwrap();
    let without_names = |row: Vec<(String, Cell)>| -> Vec<(String, Cell)> {
        let is_said = |name: &str| !["pair_number", "created_at"].contains(&name);
        row.into_iter().filter(|(name, _)| is_said(name)).collect()
    };
    assert_eq!(without_names(first), without_names(second));

    // A refusal comes later than the request, and it is the one that counts.
    for (words, count) in [("unknown model", 2), ("prompt is too long", 3)] {
        let entry = reserve(&home, RUN, json!({}));
        for refusal in [Value::Null, json!(words)] {
            ok(worker.call("tokenizer.weigh_request", shown(RUN, &entry, refusal)));
        }
        let not_made = json!({"outcome": "not_made", "tokens": null});
        ok(settled(&home, RUN, &entry, not_made));
        assert_eq!(rows(&home).len(), count, "{words}");
    }
    let last = rows(&home).pop().unwrap();
    let told = last.iter().find(|(name, _)| name == "reported_tokens");
    assert_eq!(told.unwrap().1, Cell::Null);

    // Nobody speaks for a run but its worker, and a model that the run has not named is nobody's.
    let mut unknown = shown(RUN, &entry, Value::Null);
    unknown["model_id"] = json!("another");
    let told = worker.call("tokenizer.weigh_request", unknown);
    assert_eq!(ok(told), json!({"is_weighed": false}));
    let wish = shown(RUN, &entry, Value::Null);
    let refused = system(&home).call("tokenizer.weigh_request", wish.clone());
    assert_eq!(code_of(&refused), "ERR_DENIED");
    assert_eq!(
        code_of(&other.call("tokenizer.weigh_request", wish)),
        "ERR_DENIED"
    );
    kernel.stop();
    assert!(
        !is_somewhere_below(&home.path(), "πορτοκαλιά αλεπού"),
        "the text was kept"
    );
}
