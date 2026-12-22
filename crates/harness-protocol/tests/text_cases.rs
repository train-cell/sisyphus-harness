//! The shared text cases of `schemas/text-cases.json`: the canonical text or the error code of one JSON text.
//! The TypeScript and Python tests read the same file.

use harness_protocol::reader::DEFAULT_MAX_BYTES;
use harness_protocol::{canonical_json, parse_strict};
use serde_json::Value;

const CASES: &str = include_str!("../../../schemas/text-cases.json");

fn outcome(text: &str) -> String {
    match parse_strict(text, DEFAULT_MAX_BYTES) {
        Ok(value) => canonical_json(&value),
        Err(error) => error.code.as_str().to_owned(),
    }
}

#[test]
fn every_text_case_has_its_canonical_text_or_code() {
    let cases: Vec<Value> = serde_json::from_str(CASES).expect("the case file is JSON");
    assert!(cases.len() >= 50);
    let mut failures = Vec::new();
    for case in &cases {
        let text = case["text"].as_str().expect("a case has a text");
        let wanted = case["canonical"].as_str().or(case["code"].as_str());
        let got = outcome(text);
        if Some(got.as_str()) != wanted {
            failures.push(format!("{}: {text:.60} gave {got:.60}", case["why"]));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
