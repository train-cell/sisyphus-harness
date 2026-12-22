//! Typed decoding: the value is validated first, then the typed model is built (ADR 0001).

use crate::canonical::canonical_json;
use crate::error::{Code, ContractError};
use crate::reader::{parse_strict, whole_number};
use crate::validate::validate;
use serde::de::{DeserializeOwned, Deserializer};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Largest line that the command line tool reads (1 MiB).
pub const MAX_BYTES: usize = 1 << 20;

/// A type of the protocol, known by its name in the schemas.
pub trait Contract {
    const NAME: &'static str;
}

/// The schema text of a file. It is embedded JSON, so it is read with the same strict reader.
pub fn parse_schema_text(text: &str) -> Result<Value, ContractError> {
    parse_strict(text, usize::MAX)
}

/// Validates a JSON value against the type, then builds the typed value.
pub fn decode<T: Contract + DeserializeOwned>(value: &Value) -> Result<T, ContractError> {
    validate(T::NAME, value)?;
    serde_json::from_value(with_whole_numbers(value))
        .map_err(|error| ContractError::new(Code::SchemaType, "", error.to_string()))
}

/// `serde_json` keeps `1.0` as a double and refuses it for an `i64`. For the dialect it is the integer 1,
/// so whole numbers in the safe range become integers, as the strict reader makes them.
fn with_whole_numbers(value: &Value) -> Value {
    match value {
        Value::Number(number) => whole_number(number).map_or_else(|| value.clone(), Value::from),
        Value::Array(items) => items.iter().map(with_whole_numbers).collect(),
        Value::Object(map) => map
            .iter()
            .map(|(key, item)| (key.clone(), with_whole_numbers(item)))
            .collect(),
        _ => value.clone(),
    }
}

/// Decodes, encodes again and returns the JSON. Used to check that a round trip keeps the canonical form.
pub fn roundtrip<T: Contract + DeserializeOwned + Serialize>(
    value: &Value,
) -> Result<Value, ContractError> {
    let typed: T = decode(value)?;
    serde_json::to_value(&typed)
        .map_err(|error| ContractError::new(Code::SchemaType, "", error.to_string()))
}

/// The canonical text of a typed value, for comparisons in tests and in the command line tool.
pub fn canonical_of<T: Serialize>(typed: &T) -> Result<String, ContractError> {
    let value = serde_json::to_value(typed)
        .map_err(|error| ContractError::new(Code::SchemaType, "", error.to_string()))?;
    Ok(canonical_json(&value))
}

/// Reads a field that may be missing or null: a null is `Some(None)`, a missing field is `None`.
pub fn present<'de, U, D>(deserializer: D) -> Result<Option<U>, D::Error>
where
    U: Deserialize<'de>,
    D: Deserializer<'de>,
{
    U::deserialize(deserializer).map(Some)
}

/// Reads one variant of a tagged union from its JSON object.
pub fn from_variant<T: DeserializeOwned, E: serde::de::Error>(value: Value) -> Result<T, E> {
    serde_json::from_value(value).map_err(E::custom)
}
