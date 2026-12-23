//! `tokenizer.count`, `tokenizer.discover_local` and `tokenizer.list_profiles` through the kernel (plan H6).
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::in_process::{World, call, code};
use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use tempfile::TempDir;

/// A tokenizer with one token for each word that it knows, and one for every other word.
fn write_model(root: &Path, template: &str) {
    let folder = root.join("maker/words");
    fs::create_dir_all(&folder).expect("a folder");
    let tokenizer = json!({
        "version": "1.0", "truncation": null, "padding": null, "added_tokens": [], "normalizer": null,
        "pre_tokenizer": {"type": "WhitespaceSplit"}, "post_processor": null, "decoder": null,
        "model": {"type": "WordLevel", "vocab": {"?": 0, "μνήμη": 1, "test": 2}, "unk_token": "?"}
    });
    fs::write(folder.join("tokenizer.json"), tokenizer.to_string()).expect("a tokenizer");
    fs::write(folder.join("chat_template.jinja"), template).expect("a template");
}

fn samples(tokens: impl Fn(u64) -> u64) -> Value {
    let kinds = ["greek", "english", "code", "mixed", "tool_schema"];
    let list = kinds.iter().zip(20_u64..).map(|(kind, words)| {
        json!({"text_class": kind, "input": "μνήμη ".repeat(words as usize), "tokens": tokens(words)})
    });
    Value::Array(list.collect())
}

#[test]
fn a_model_is_found_compared_and_counted_exactly() {
    let world = World::new();
    let mut system = world.session("system.token");
    let models = TempDir::new().expect("a folder");
    write_model(models.path(), "{{ messages }}");
    let found = call(
        &mut system,
        "tokenizer.discover_local",
        json!({"root": models.path(), "model_id": "maker/words", "samples": samples(|words| words)}),
    );
    assert_eq!(found["profiles"][0]["parity"], json!("passed"));
    assert_eq!(
        found["profiles"][0]["profile"]["count_method"],
        json!("exact")
    );
    let id = found["profiles"][0]["profile"]["profile_id"].clone();
    let text = "Η μνήμη του test";
    let exact = call(
        &mut system,
        "tokenizer.count",
        json!({"profile_id": id, "text": text, "serialized": true}),
    );
    assert_eq!(
        (&exact["tokens"], &exact["upper_bound"], &exact["method"]),
        (&json!(4), &json!(4), &json!("exact"))
    );
    assert_eq!(exact["error_margin_pct"], Value::Null);
    let part = call(
        &mut system,
        "tokenizer.count",
        json!({"profile_id": id, "text": text}),
    );
    assert_eq!(part["method"], json!("estimated"));
    assert_eq!(part["error_margin_pct"], json!(10.0));

    let list = call(&mut system, "tokenizer.list_profiles", json!({}));
    assert_eq!(list["profiles"].as_array().map(Vec::len), Some(2), "{list}");
    // The next start knows nothing before it has looked: the file may be another one by then.
    let mut next = World::new().session("system.token");
    assert_eq!(
        code(
            &mut next,
            "tokenizer.count",
            json!({"profile_id": id, "text": text})
        ),
        "ERR_NOT_FOUND"
    );
}

#[test]
fn a_model_without_a_tokenizer_gets_an_estimate_that_says_so() {
    let world = World::new();
    let mut system = world.session("system.token");
    let count = call(
        &mut system,
        "tokenizer.count",
        json!({"text": "Δες γιατί σπάει το τεστ", "text_class": "greek"}),
    );
    assert_eq!(
        (&count["method"], &count["profile_id"]),
        (&json!("estimated"), &json!("estimate-without-tokenizer"))
    );
    assert!(count["upper_bound"].as_u64() > count["tokens"].as_u64());
    let list = call(
        &mut system,
        "tokenizer.list_profiles",
        json!({"model_id": "remote/model"}),
    );
    assert_eq!(
        list["profiles"][0]["profile"]["model_id"],
        json!("remote/model")
    );
    assert_eq!(
        list["profiles"][0]["profile"]["count_method"],
        json!("estimated")
    );
}

#[test]
fn what_cannot_be_done_is_refused_with_a_code() {
    let world = World::new();
    let mut system = world.session("system.token");
    let models = TempDir::new().expect("a folder");
    write_model(models.path(), "{{ messages }}");
    let found = call(
        &mut system,
        "tokenizer.discover_local",
        json!({"root": models.path()}),
    );
    let id = found["profiles"][0]["profile"]["profile_id"].clone();
    fs::write(models.path().join("maker/words/tokenizer.json"), "{}").expect("another file");
    let cases = [
        (
            "tokenizer.count",
            json!({"profile_id": id, "text": "x"}),
            "ERR_COUNT_UNAVAILABLE",
        ),
        (
            "tokenizer.count",
            json!({"profile_id": "tok-none", "text": "x"}),
            "ERR_NOT_FOUND",
        ),
        (
            "tokenizer.count",
            json!({"text": "x", "serialised": true}),
            "ERR_SCHEMA_UNKNOWN_FIELD",
        ),
        (
            "tokenizer.count",
            json!({"text": "x", "text_class": "latin"}),
            "ERR_SCHEMA_TYPE",
        ),
        ("tokenizer.count", json!({}), "ERR_SCHEMA_TYPE"),
        (
            "tokenizer.discover_local",
            json!({"root": "models"}),
            "ERR_SCHEMA_RANGE",
        ),
        (
            "tokenizer.discover_local",
            json!({"root": models.path(), "samples": samples(|n| n)}),
            "ERR_SCHEMA_RANGE",
        ),
        (
            "tokenizer.list_profiles",
            json!({"model_id": "line\nbreak"}),
            "ERR_SCHEMA_RANGE",
        ),
    ];
    for (method, params, expected) in cases {
        assert_eq!(
            code(&mut system, method, params.clone()),
            expected,
            "{method} {params}"
        );
    }
    // Whoever is not the runtime does not look through folders.
    let mut owner = world.session("owner.token");
    assert_eq!(
        code(
            &mut owner,
            "tokenizer.discover_local",
            json!({"root": models.path()})
        ),
        "ERR_DENIED"
    );
    assert_eq!(
        code(&mut world.worker(), "tokenizer.count", json!({"text": "x"})),
        "ERR_DENIED"
    );
}
