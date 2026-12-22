//! The line protocol of `contract-check`: one JSON envelope per line, one result line out (ADR 0001).
//!
//! The envelope is `{"type": "Name", "value": ...}` or `{"type": "Name", "text": "<JSON text>"}`.
//! A result is `{"canonical_sha256": "...", "ok": true}` or `{"code": "...", "ok": false, "path": "..."}`.
//! Blank lines (only space, tab and carriage return) are skipped. Invalid UTF-8 is ERR_JSON_UNICODE.

use crate::canonical::{canonical_json, canonical_sha256};
use crate::error::{Code, ContractError};
use crate::reader::{DEFAULT_MAX_BYTES, parse_strict};
use crate::schema::definitions;
use crate::validate::validate;
use serde_json::{Value, json};

/// The result line of one input line.
#[must_use]
pub fn check_line(line: &[u8]) -> String {
    let outcome = match std::str::from_utf8(line) {
        Ok(text) => check(text),
        Err(_) => Err(ContractError::new(
            Code::JsonUnicode,
            "",
            "the line is not UTF-8",
        )),
    };
    match outcome {
        Ok(digest) => canonical_json(&json!({"ok": true, "canonical_sha256": digest})),
        Err(error) => {
            canonical_json(&json!({"ok": false, "code": error.code.as_str(), "path": error.path}))
        }
    }
}

/// The result lines of all input lines, in order. Blank lines are skipped.
#[must_use]
pub fn run(input: &[u8]) -> Vec<String> {
    input
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.iter().all(|byte| matches!(byte, b' ' | b'\t' | b'\r')))
        .map(check_line)
        .collect()
}

fn check(line: &str) -> Result<String, ContractError> {
    let envelope = parse_strict(line, DEFAULT_MAX_BYTES)?;
    let Value::Object(map) = &envelope else {
        return Err(ContractError::new(
            Code::SchemaType,
            "",
            "the line must be an object",
        ));
    };
    let name = map
        .get("type")
        .ok_or_else(|| ContractError::new(Code::SchemaRequired, "", "type is missing"))?;
    let Value::String(name) = name else {
        return Err(ContractError::new(
            Code::SchemaType,
            "/type",
            "a text is expected",
        ));
    };
    if map.contains_key("value") == map.contains_key("text") {
        return Err(ContractError::new(
            Code::SchemaRequired,
            "",
            "give exactly one of value and text",
        ));
    }
    if !definitions()?.contains_key(name) {
        return Err(ContractError::new(
            Code::UnknownType,
            "",
            format!("there is no type {name}"),
        ));
    }
    let value = match map.get("text") {
        Some(Value::String(text)) => parse_strict(text, DEFAULT_MAX_BYTES)?,
        Some(_) => {
            return Err(ContractError::new(
                Code::SchemaType,
                "/text",
                "a text is expected",
            ));
        }
        None => map.get("value").cloned().unwrap_or(Value::Null),
    };
    validate(name, &value)?;
    Ok(canonical_sha256(&value))
}
