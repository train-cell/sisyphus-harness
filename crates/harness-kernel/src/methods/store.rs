//! The blob methods of `store.*` over the store folder (plan H2, decision 0002). `artifacts.rs` has the others.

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

/// The largest range that `store.get_blob` returns in one answer.
pub const MAX_RANGE: u64 = 1 << 20;

/// So far around a range a secret is looked for that lies over its edge: the longest one that can be stored, with each letter written as an
/// escape of six.
const REACH: u64 = 6 * 64 * 1024;

/// `store.get_blob`: a range of content that the caller's project may read. The content is checked against its
/// digest and size before any byte is returned. Content of an earlier start is read like any other. With `redacted` each byte of a stored
/// secret is a `*`, also of one that lies over the edge of the range. Every other byte stays at its place, so the ranges still fit together.
pub fn get_blob(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(
        params,
        &["sha256", "project_id", "offset", "length", "redacted"],
    )?;
    let digest = sha256_param(params)?;
    let project = id_param(params, "project_id")?;
    context.check_project_claim(project)?;
    let offset = unsigned_param(params, "offset", 0)?;
    let length = unsigned_param(params, "length", MAX_RANGE)?;
    if length > MAX_RANGE {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaRange,
            "/length",
            "a range is at most one mebibyte",
        )));
    }
    let is_redacted = match params.get("redacted") {
        None => false,
        Some(value) => value.as_bool().ok_or_else(|| {
            KernelError::params(&ContractError::new(
                Code::SchemaType,
                "/redacted",
                "redacted is true or false",
            ))
        })?,
    };
    let read = |offset, length| {
        let blobs = &context.app.store.blobs;
        blobs.read_range(&digest, project, offset, length)
    };
    let range = read(offset, length)?;
    let mut answer = json!({
        "sha256": digest,
        "project_id": project,
        "total": range.total,
        "offset": offset,
        "length": range.bytes.len(),
    });
    let bytes = if is_redacted {
        let redactor = context.app.trust.redactor()?;
        let mut stream = redactor.stream_of_same_length();
        let before = offset.min(REACH);
        let mut shown = stream.push(&read(offset - before, before)?.bytes);
        shown.extend(stream.push(&range.bytes));
        let after = (offset + length).min(range.total);
        shown.extend(stream.push(&read(after, REACH)?.bytes));
        shown.extend(stream.finish());
        let from = usize::try_from(before).unwrap_or(usize::MAX);
        let shown = shown.split_off(from.min(shown.len()));
        let shown = shown[..range.bytes.len()].to_vec();
        answer["redacted"] = json!(shown != range.bytes);
        shown
    } else {
        range.bytes
    };
    let data: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    answer["data_hex"] = Value::String(data);
    Ok(answer)
}

/// The digest named by a parameter: 64 lower-case hexadecimal characters.
pub(super) fn sha256_param(params: &Value) -> Result<String, KernelError> {
    let text = params
        .get("sha256")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            KernelError::params(&ContractError::new(
                Code::SchemaRequired,
                "/sha256",
                "sha256 is missing or is not text",
            ))
        })?;
    if text.len() == 64
        && text
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        Ok(text.to_owned())
    } else {
        Err(KernelError::params(&ContractError::new(
            Code::SchemaPattern,
            "/sha256",
            "a digest is 64 lower-case hexadecimal characters",
        )))
    }
}

/// A non-negative whole number parameter, `default` when it is absent.
pub(super) fn unsigned_param(params: &Value, key: &str, default: u64) -> Result<u64, KernelError> {
    match params.get(key) {
        None => Ok(default),
        Some(value) => value.as_u64().ok_or_else(|| {
            KernelError::params(&ContractError::new(
                Code::SchemaType,
                format!("/{key}"),
                format!("{key} is a whole number of bytes"),
            ))
        }),
    }
}
