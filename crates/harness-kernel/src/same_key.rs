//! Same-key replay (point 15; decision 0002, "Repeats"). A write whose table row names a same key answers a repeat
//! with the same key and the same request as its first call did, and changes nothing. The same key with other
//! content is `ERR_COMMAND_CONFLICT`. The first answer is kept in the ledger (`request_keys`), so a replay does not
//! depend on the state that later calls left behind.
//!
//! Only writes that happen once for a key have a same-key rule: a write that moves a state again on a repeat is
//! `not_safe` in the table instead. The first call's write and its stored answer are two transactions: a crash
//! between them lets the next call run the write again, and the write's own rules then refuse a duplicate where
//! it has them.

use crate::errors::KernelError;
use crate::methods::{Context, Handler};
use harness_ledger::{LedgerError, request_keys};
use harness_protocol::error::{Code, ContractError};
use serde_json::Value;
use sha2::{Digest, Sha256};

/// Runs a write with a same-key rule. `keys` names the members of the request that make its key; a dotted name is a
/// member of a member.
pub fn run(
    context: &Context<'_>,
    handler: Handler,
    method: &str,
    keys: &[&str],
    params: &Value,
) -> Result<Value, KernelError> {
    let key = key_of(keys, params)?;
    let digest = digest_of(params)?;
    let ledger = context.app.ledger.as_ref();
    if let Some(stored) = request_keys::lookup(ledger, method, &key).map_err(KernelError::from)? {
        if stored.request_sha256 == digest {
            return serde_json::from_str(&stored.answer_json).map_err(|_| KernelError::internal());
        }
        return Err(KernelError::from(LedgerError::CommandConflict));
    }
    let value = handler(context, params)?;
    let text = serde_json::to_string(&value).map_err(|_| KernelError::internal())?;
    request_keys::store(ledger, method, &key, &digest, &text).map_err(KernelError::from)?;
    Ok(value)
}

/// The key of a request: the named members, as a JSON array. A missing member is a contract error at its path.
fn key_of(keys: &[&str], params: &Value) -> Result<String, KernelError> {
    let mut parts = Vec::with_capacity(keys.len());
    for path in keys {
        let mut node = params;
        for step in path.split('.') {
            node = node.get(step).ok_or_else(|| {
                KernelError::params(&ContractError::new(
                    Code::SchemaRequired,
                    format!("/{}", path.replace('.', "/")),
                    "a member of the key is missing",
                ))
            })?;
        }
        parts.push(node.clone());
    }
    serde_json::to_string(&Value::Array(parts)).map_err(|_| KernelError::internal())
}

/// The digest of a request. The parameters are a JSON object, whose members are kept in sorted order.
fn digest_of(params: &Value) -> Result<String, KernelError> {
    let bytes = serde_json::to_vec(params).map_err(|_| KernelError::internal())?;
    Ok(Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}
