//! `store.*` handlers over the store folder (plan H2, decision 0002). The first handler writes a blob;
//! the others wait for the ledger's lookup by digest (see `store_ports.rs`).

use super::{Context, id_param, only_keys};
use crate::errors::KernelError;
use harness_protocol::error::{Code, ContractError};
use harness_store::PutOptions;
use harness_store::ports::RetentionClass;
use serde_json::{Value, json};
use std::io::Cursor;

/// The largest content of one `store.put_blob` call: 1 MiB, so that its hex form fits one line of 4 MiB.
pub const MAX_INLINE_BLOB: usize = 1 << 20;

/// `store.put_blob`: parameters `{project_id, retention_class, data_hex}`. The content is stored once per
/// digest; the project may read it. Answers the digest and the size.
pub fn put_blob(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["project_id", "retention_class", "data_hex"])?;
    let project = id_param(params, "project_id")?;
    context.check_project_claim(project)?;
    let retention = retention_of(params)?;
    let bytes = decode_hex(params)?;
    if bytes.len() > MAX_INLINE_BLOB {
        return Err(KernelError::new(
            -32004,
            "ERR_BLOB_TOO_LARGE",
            "the content is larger than the inline limit of one mebibyte",
        ));
    }
    let digest = context.app.store.blobs.put(
        Cursor::new(&bytes),
        &PutOptions {
            project,
            retention,
            limit: u64::try_from(MAX_INLINE_BLOB).unwrap_or(u64::MAX),
        },
    )?;
    Ok(json!({
        "sha256": digest,
        "bytes": bytes.len(),
        "project_id": project,
        "retention_class": retention.as_str(),
    }))
}

fn retention_of(params: &Value) -> Result<RetentionClass, KernelError> {
    let text = params
        .get("retention_class")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            KernelError::params(&ContractError::new(
                Code::SchemaRequired,
                "/retention_class",
                "retention_class is missing",
            ))
        })?;
    match text {
        "temporary" => Ok(RetentionClass::Temporary),
        "session" => Ok(RetentionClass::Session),
        "evidence" => Ok(RetentionClass::Evidence),
        "permanent" => Ok(RetentionClass::Permanent),
        _ => Err(KernelError::params(&ContractError::new(
            Code::SchemaEnum,
            "/retention_class",
            "retention_class is one of temporary, session, evidence, permanent",
        ))),
    }
}

fn decode_hex(params: &Value) -> Result<Vec<u8>, KernelError> {
    let text = params
        .get("data_hex")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            KernelError::params(&ContractError::new(
                Code::SchemaRequired,
                "/data_hex",
                "data_hex is missing",
            ))
        })?;
    let bad = || {
        KernelError::params(&ContractError::new(
            Code::SchemaPattern,
            "/data_hex",
            "data_hex is an even number of hexadecimal digits",
        ))
    };
    if !text.len().is_multiple_of(2) || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(bad());
    }
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).map_err(|_| bad()))
        .collect()
}
