//! Contract round trip (decision 0002, "Contracts"; round-3 point 4). Every contract type that a method names, in
//! its parameters or its answer (directly, or through a shape's field), has an example in `schemas/examples`. Each
//! example is checked as written and with only its required members: it validates, decodes into the generated type,
//! encodes again, and validates again; every member that is not null comes back unchanged, in the canonical form in which contracts
//! are stored and compared: there 0 and 0.0 are the same number.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use harness_kernel::table::{Answer, METHODS, Params, SHAPES};
use harness_protocol::canonical::canonical_json;
use harness_protocol::contracts_generated::{SCHEMA_FILES, roundtrip_named};
use harness_protocol::validate::validate;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::Path;

/// The type names in one type string: `[T]`, `?T`, `T|null`, or `T`. Primitive names are returned as they are.
fn names_in(type_text: &str) -> Vec<&str> {
    type_text
        .split('|')
        .map(|part| {
            part.trim()
                .trim_start_matches('?')
                .trim_start_matches('[')
                .trim_end_matches(']')
        })
        .filter(|name| !name.is_empty())
        .collect()
}

/// The schema node that defines a contract type: a root titled by its name, or an entry of `$defs`.
fn schema_of(name: &str) -> Option<Value> {
    for (_, text) in SCHEMA_FILES {
        let root: Value = serde_json::from_str(text).expect("a schema file is JSON");
        if root.get("title") == Some(&json!(name)) {
            return Some(root);
        }
        if let Some(definition) = root.get("$defs").and_then(|defs| defs.get(name)) {
            return Some(definition.clone());
        }
    }
    None
}

/// The contract types that the methods of the table name, through their parameters, their answers and the fields of
/// the shapes they use.
fn named_contracts() -> BTreeSet<String> {
    let mut pending: Vec<&str> = Vec::new();
    for spec in METHODS {
        if let Params::Shape(text) = spec.params {
            pending.push(text);
        }
        if let Answer::Shape(text) = spec.answer {
            pending.push(text);
        }
    }
    let mut seen: BTreeSet<&str> = BTreeSet::new();
    let mut contracts = BTreeSet::new();
    while let Some(text) = pending.pop() {
        for name in names_in(text) {
            if !seen.insert(name) {
                continue;
            }
            if let Some(shape) = SHAPES.iter().find(|shape| shape.name == name) {
                pending.extend(shape.fields.iter().map(|(_, field_type)| *field_type));
            } else if schema_of(name).is_some() {
                contracts.insert(name.to_owned());
            }
        }
    }
    contracts
}

/// The examples in `schemas/examples/<area>/good`, as (contract type, value).
fn examples() -> Vec<(String, Value)> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../schemas/examples");
    let mut found = Vec::new();
    for area in std::fs::read_dir(&root).expect("the examples folder") {
        let good = area.expect("an area").path().join("good");
        let Ok(files) = std::fs::read_dir(&good) else {
            continue;
        };
        for file in files {
            let path = file.expect("an example").path();
            let text = std::fs::read_to_string(&path).expect("an example file");
            let example: Value = serde_json::from_str(&text).expect("an example is JSON");
            let name = example["type"]
                .as_str()
                .expect("an example names its type")
                .to_owned();
            found.push((name, example["value"].clone()));
        }
    }
    found
}

/// The value with only the members that its contract requires.
fn required_only(contract: &str, value: &Value) -> Value {
    let Some(object) = value.as_object() else {
        return value.clone();
    };
    let definition = schema_of(contract).expect("a named contract has a schema");
    // A union (for example FlagValue) states its required members per variant, so it has no list to keep to.
    let Some(list) = definition.get("required").and_then(Value::as_array) else {
        return value.clone();
    };
    let required: Vec<&str> = list.iter().filter_map(Value::as_str).collect();
    let mut kept = object.clone();
    kept.retain(|key, _| required.contains(&key.as_str()));
    Value::Object(kept)
}

fn round_trip(contract: &str, label: &str, value: &Value) {
    validate(contract, value)
        .unwrap_or_else(|error| panic!("{contract} ({label}) is refused: {error:?}"));
    let decoded = roundtrip_named(contract, value)
        .unwrap_or_else(|error| panic!("{contract} ({label}) does not decode: {error:?}"));
    validate(contract, &decoded).unwrap_or_else(|error| {
        panic!("{contract} ({label}) changed into an invalid value: {error:?}")
    });
    match (value.as_object(), decoded.as_object()) {
        (Some(given), Some(back)) => {
            for (key, member) in given {
                if !member.is_null() {
                    assert_eq!(
                        back.get(key).map(canonical_json),
                        Some(canonical_json(member)),
                        "{contract} ({label}): member {key} changed"
                    );
                }
            }
        }
        _ => assert_eq!(
            canonical_json(&decoded),
            canonical_json(value),
            "{contract} ({label}) changed"
        ),
    }
}

#[test]
fn every_contract_a_method_names_has_examples_that_round_trip_in_full_and_with_only_their_required_members()
 {
    let names = named_contracts();
    assert!(!names.is_empty(), "the table names contract types");
    let examples = examples();
    let mut without_example = Vec::new();
    for name in &names {
        let own: Vec<&Value> = examples
            .iter()
            .filter(|(kind, _)| kind == name)
            .map(|(_, value)| value)
            .collect();
        if own.is_empty() {
            without_example.push(name.clone());
            continue;
        }
        for value in own {
            round_trip(name, "as written", value);
            round_trip(name, "only required", &required_only(name, value));
        }
    }
    assert!(
        without_example.is_empty(),
        "contract types that methods name, without an example: {without_example:?}"
    );
}
