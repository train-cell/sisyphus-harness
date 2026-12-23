//! Which names stand for a credential. Diagnostics (span attributes, span events, telemetry metadata) hold metrics,
//! identifiers and hashes, never a secret (plan §15, "Strict Privacy Sanitization"), so a member with such a name is
//! refused, in one place for all of them.

use crate::error::{LedgerError, Result};
use serde_json::Value;

/// Parts of a name that always mean a credential. A name is compared in small letters and without separators, so
/// `api_key`, `API-Key`, `apiKey` and `x-api-key` are one.
const ALWAYS: [&str; 11] = [
    "apikey",
    "secret",
    "password",
    "passwd",
    "passphrase",
    "authorization",
    "privatekey",
    "accesskey",
    "cookie",
    "credential",
    "bearer",
];

/// Refuses a value that has a member named like a credential, at any depth. `at` is the path of the value.
pub(crate) fn refuse(at: &str, value: &Value) -> Result<()> {
    match value {
        Value::Object(members) => members.iter().try_for_each(|(name, member)| {
            let path = format!("{at}/{name}");
            if names_a_credential(name, member) {
                return Err(LedgerError::ContractRule {
                    path,
                    message: "a member named like a credential is never stored in diagnostics"
                        .into(),
                });
            }
            refuse(&path, member)
        }),
        Value::Array(items) => items
            .iter()
            .enumerate()
            .try_for_each(|(index, item)| refuse(&format!("{at}/{index}"), item)),
        _ => Ok(()),
    }
}

/// A name with `token` in it is a credential when it could hold one: a count (`prompt_tokens`, plan §15), a yes or no,
/// an unknown value or the name of a tokenizer cannot.
fn names_a_credential(name: &str, value: &Value) -> bool {
    let plain: String = name
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    let token = plain.replace("tokenizer", "").contains("token");
    let harmless = value.is_number() || value.is_boolean() || value.is_null();
    ALWAYS.iter().any(|part| plain.contains(part)) || (token && !harmless)
}
