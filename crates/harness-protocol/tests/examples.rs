//! Every example in the schemas folder, checked by the Rust validator (ADR 0001).
//!
//! A good example validates and survives decode and encode unchanged. A bad example is refused with the
//! exact code and JSON pointer it names. The folder comes from `HARNESS_CONTRACTS_ROOT` or `schemas/`.

use harness_protocol::canonical::canonical_json;
use harness_protocol::contracts_generated::roundtrip_named;
use harness_protocol::error::ContractError;
use harness_protocol::reader::{DEFAULT_MAX_BYTES, parse_strict};
use harness_protocol::validate::validate;
use serde_json::Value;
use std::path::{Path, PathBuf};

fn examples_root() -> PathBuf {
    let base = std::env::var_os("HARNESS_CONTRACTS_ROOT").map_or_else(
        || Path::new(env!("CARGO_MANIFEST_DIR")).join("../../schemas"),
        PathBuf::from,
    );
    base.join("examples")
}

fn collect(dir: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect(&path, found);
        } else if path
            .extension()
            .is_some_and(|extension| extension == "json")
        {
            found.push(path);
        }
    }
}

fn example_files() -> Vec<PathBuf> {
    let root = examples_root();
    let mut files = Vec::new();
    collect(&root, &mut files);
    files.sort();
    assert!(
        !files.is_empty(),
        "no example files under {}: schemas/ is empty or missing; add the schemas or set HARNESS_CONTRACTS_ROOT",
        root.display()
    );
    files
}

/// The value of an example: its `value`, or the text read with the strict reader and the caller's limit.
fn value_of(data: &Value) -> Result<Value, ContractError> {
    match data.get("text").and_then(Value::as_str) {
        Some(text) => {
            let limit = data
                .get("max_bytes")
                .and_then(Value::as_u64)
                .map_or(DEFAULT_MAX_BYTES, |bytes| {
                    usize::try_from(bytes).unwrap_or(usize::MAX)
                });
            parse_strict(text, limit)
        }
        None => Ok(data.get("value").cloned().unwrap_or(Value::Null)),
    }
}

#[test]
fn examples_exist() {
    assert!(!example_files().is_empty());
}

#[test]
fn every_example_has_the_expected_outcome() {
    let mut failures = Vec::new();
    for path in example_files() {
        let text = std::fs::read_to_string(&path).expect("an example can be read");
        let data: Value = serde_json::from_str(&text).expect("an example is JSON");
        let kind = path
            .parent()
            .and_then(Path::file_name)
            .and_then(|name| name.to_str())
            .unwrap_or_default();
        let name = data["type"].as_str().unwrap_or_default();
        let file = path.display();
        let outcome = value_of(&data).and_then(|value| validate(name, &value).map(|()| value));
        if kind == "good" {
            match outcome {
                Err(error) => failures.push(format!("{file}: refused: {error}")),
                Ok(value) => match roundtrip_named(name, &value) {
                    Err(error) => failures.push(format!("{file}: typed decode refused: {error}")),
                    Ok(again) if canonical_json(&again) != canonical_json(&value) => {
                        failures.push(format!("{file}: round trip changed the value"));
                    }
                    Ok(_) => {}
                },
            }
        } else {
            let expect = &data["expect"];
            let wanted = (
                expect["code"].as_str().unwrap_or_default(),
                expect["path"].as_str().unwrap_or_default(),
            );
            match outcome {
                Ok(_) => failures.push(format!("{file}: accepted, expected {wanted:?}")),
                Err(error) => {
                    if (error.code.as_str(), error.path.as_str()) != wanted {
                        failures.push(format!(
                            "{file}: got ({}, {:?}), expected {wanted:?}",
                            error.code, error.path
                        ));
                    }
                }
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Tests start real runs from the good examples. A deadline that comes one day would end them all from that day on.
#[test]
fn no_deadline_of_a_good_example_ever_comes() {
    fn deadlines(value: &Value, found: &mut Vec<String>) {
        match value {
            Value::Object(members) => {
                for (name, member) in members {
                    match member.as_str() {
                        Some(time) if name == "deadline_utc" => found.push(time.to_owned()),
                        _ => deadlines(member, found),
                    }
                }
            }
            Value::Array(items) => items.iter().for_each(|item| deadlines(item, found)),
            _ => {}
        }
    }
    let good = |path: &PathBuf| path.components().any(|part| part.as_os_str() == "good");
    let mut looked_at = 0;
    for path in example_files().into_iter().filter(good) {
        let text = std::fs::read_to_string(&path).expect("an example can be read");
        let data: Value = serde_json::from_str(&text).expect("an example is JSON");
        let mut found = Vec::new();
        deadlines(&data, &mut found);
        looked_at += found.len();
        for time in found {
            assert!(time.as_str() >= "2099", "{} ends at {time}", path.display());
        }
    }
    assert!(looked_at > 0, "no good example has a deadline");
}
