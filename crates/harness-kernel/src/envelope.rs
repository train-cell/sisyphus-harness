//! The envelopes of the wire (decision 0002, "Socket protocol"): `RpcSuccess`, `RpcFailure`, `RpcNotification`.
//! Every line the kernel writes is one of these, serialized on one line.

use crate::errors::KernelError;
use serde_json::{Value, json};

/// A successful answer to request `id`.
pub fn success(id: &str, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": result})
}

/// A failed answer. `id` is `None` when the request could not be read; the answer then has `id: null`.
pub fn failure(id: Option<&str>, error: &KernelError) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id.map_or(Value::Null, |text| json!(text)),
        "error": error.to_json(),
    })
}

/// A message from the kernel without an answer, such as `run.event`.
pub fn notification(method: &str, params: Value) -> Value {
    json!({"jsonrpc": "2.0", "method": method, "params": params})
}

/// The id of a request if it is a valid id, so that its failure can name it.
pub fn id_of(request: &Value) -> Option<&str> {
    request
        .get("id")
        .and_then(Value::as_str)
        .filter(|text| is_id(text))
}

/// The protocol's `Id` pattern: letters, digits and `_ . : -`, starting with a letter or digit, 1 to 128 long.
pub fn is_id(text: &str) -> bool {
    let bytes = text.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 128
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b':' | b'-'))
}
