//! Small conversions between Rust values and the text that the tables store.

use crate::error::{LedgerError, Result};
use harness_protocol::canonical::{canonical_json, canonical_sha256};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

/// The stored text of a protocol enum, for example `running`.
pub fn text_of<T: Serialize>(value: &T) -> Result<String> {
    match serde_json::to_value(value) {
        Ok(Value::String(text)) => Ok(text),
        Ok(other) => Err(LedgerError::Internal(format!("not a text value: {other}"))),
        Err(error) => Err(LedgerError::Internal(error.to_string())),
    }
}

/// Reads a protocol enum back from its stored text. A text that the build does not know is a
/// damaged or newer record, never a default.
pub fn enum_of<T: DeserializeOwned>(text: &str) -> Result<T> {
    serde_json::from_value(Value::String(text.to_owned()))
        .map_err(|_| LedgerError::Corrupt(format!("stored value {text:?} is not known")))
}

/// The canonical text of a JSON value: the bytes that digests are taken over.
#[must_use]
pub fn canonical(value: &Value) -> String {
    canonical_json(value)
}

/// The SHA-256 of the canonical text of a JSON value.
#[must_use]
pub fn digest(value: &Value) -> String {
    canonical_sha256(value)
}

/// Serializes a typed value to JSON, mapping a failure to an internal error.
pub fn to_json<T: Serialize>(value: &T) -> Result<Value> {
    serde_json::to_value(value).map_err(|error| LedgerError::Internal(error.to_string()))
}

/// Reads stored JSON text. Text that is not JSON means the file is damaged.
pub fn parse_stored(text: &str) -> Result<Value> {
    serde_json::from_str(text)
        .map_err(|error| LedgerError::Corrupt(format!("stored JSON does not parse: {error}")))
}

/// Parses a stored JSON object into a typed value.
pub fn from_stored<T: DeserializeOwned>(text: &str) -> Result<T> {
    serde_json::from_str(text)
        .map_err(|error| LedgerError::Corrupt(format!("stored record does not parse: {error}")))
}

/// The number of Unicode code points in a text. Limits count code points, never bytes.
#[must_use]
pub fn code_points(text: &str) -> usize {
    text.chars().count()
}

#[cfg(test)]
mod tests {
    use super::*;
    use harness_protocol::contracts_generated::run_generated::RunState;

    #[test]
    fn enum_text_round_trips_and_unknown_text_is_corruption() {
        let text = text_of(&RunState::WaitingApproval).unwrap();
        assert_eq!(text, "waiting_approval");
        assert_eq!(enum_of::<RunState>(&text).unwrap(), RunState::WaitingApproval);
        let unknown = enum_of::<RunState>("sleeping").unwrap_err();
        assert_eq!(unknown.code(), "ERR_LEDGER_CORRUPT");
    }

    #[test]
    fn code_points_count_greek_letters_as_one() {
        assert_eq!(code_points("Καλημέρα"), 8);
        assert_eq!(code_points("abc"), 3);
    }
}

/// True for a SHA-256 digest written as 64 lowercase hexadecimal characters.
#[must_use]
pub fn is_sha256_hex(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}
