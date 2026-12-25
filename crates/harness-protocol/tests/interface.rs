//! The four functions of the decision record, called as it writes them (ADR 0001, "Interfaces").

use harness_protocol::contracts_generated::artifact_generated::ArtifactFile;
use harness_protocol::error::Code;
use harness_protocol::{canonical_json, decode, parse_strict, validate};
use serde_json::Value;

const FILE: &str = r#"{"path":"σημειώσεις/a b.md","sha256":"00000000000000000000000000000000000000000000000000000000000000ff","bytes":12.0,"executable":false}"#;

#[test]
fn read_check_decode_and_write() {
    let value = parse_strict(FILE, 1 << 20).expect("the text is JSON");
    assert_eq!(validate("ArtifactFile", &value), Ok(()));
    let file: ArtifactFile = decode::<ArtifactFile>(&value).expect("the value is valid");
    assert_eq!(
        (file.path.0.as_str(), file.bytes),
        ("σημειώσεις/a b.md", 12)
    );
    let again = serde_json::to_value(&file).expect("a typed value is JSON");
    assert_eq!(canonical_json(&again), canonical_json(&value));
}

/// `serde_json` keeps `12.0` as a double. The validator accepts it as a whole number, so decode does too.
#[test]
fn decode_accepts_every_value_that_validate_accepts() {
    let value: Value = serde_json::from_str(FILE).expect("the text is JSON");
    assert_eq!(validate("ArtifactFile", &value), Ok(()));
    let file = decode::<ArtifactFile>(&value).expect("a whole number written 12.0 is an integer");
    assert_eq!(file.bytes, 12);
}

#[test]
fn decode_refuses_with_the_error_of_validate() {
    let mut value = parse_strict(FILE, 1 << 20).expect("the text is JSON");
    value["bytes"] = Value::from(1.5);
    let error = decode::<ArtifactFile>(&value).expect_err("a fraction is not an integer");
    assert_eq!(
        (error.code, error.path.as_str()),
        (Code::SchemaType, "/bytes")
    );
    assert_eq!(validate("ArtifactFile", &value), Err(error));
}
