//! The answer to one line, and what happens to an answer that no line can hold (decision 0002, "Socket protocol"): it is
//! kept as a blob of the caller's project, and the caller is told its digest and size.

use crate::app::App;
use crate::envelope::failure;
use crate::errors::KernelError;
use crate::session::MAX_LINE;
use harness_store::PutOptions;
use harness_store::ports::RetentionClass;
use serde_json::{Value, json};
use std::io::Cursor;

/// The largest answer that is kept as a blob when it is too large to send (64 MiB).
const MAX_KEPT: u64 = 64 << 20;

/// The answer to one line, and whether the connection ends after it is written.
#[derive(Debug)]
pub struct Reply {
    pub message: Value,
    pub close: bool,
}

/// The reply itself when it fits a line, else the refusal that names its blob.
pub fn bounded(app: &App, id: &str, reply: Reply, project: &str) -> Reply {
    match too_large(app, &reply.message, project) {
        None => reply,
        Some(error) => Reply {
            message: failure(Some(id), &error),
            close: reply.close,
        },
    }
}

/// `None` when a message fits a line. A larger one is kept as a blob of `project`, and the error names it.
pub fn too_large(app: &App, message: &Value, project: &str) -> Option<KernelError> {
    match serde_json::to_vec(message) {
        Ok(bytes) if bytes.len() <= MAX_LINE => None,
        Ok(_) => Some(keep(app, message, project).unwrap_or_else(|error| error)),
        Err(_) => Some(KernelError::internal()),
    }
}

/// Keeps a message as a blob. The answer is the refusal that names it, or the reason why it could not be kept.
fn keep(app: &App, message: &Value, project: &str) -> Result<KernelError, KernelError> {
    let bytes = to_keep(message)?;
    let options = PutOptions {
        project,
        retention: RetentionClass::Session,
        limit: MAX_KEPT,
    };
    let digest = app.store.blobs.put(Cursor::new(&bytes), &options)?;
    Ok(KernelError::new(
        -32004,
        "ERR_REPLY_TOO_LARGE",
        "the answer is larger than 4 MiB and is kept as a blob",
    )
    .with_details(json!({"sha256": digest, "size": bytes.len()})))
}

/// The bytes of a message to keep. A run token is a secret, so it is never among them: `run.submit` refuses a contract
/// that leaves no room for its answer, and an answer that is too large all the same is kept without its token.
fn to_keep(message: &Value) -> Result<Vec<u8>, KernelError> {
    let mut kept = message.clone();
    if let Some(result) = kept.get_mut("result").and_then(Value::as_object_mut) {
        result.remove("run_token");
    }
    serde_json::to_vec(&kept).map_err(|_| KernelError::internal())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_token_is_never_among_the_bytes_that_are_kept() {
        let message =
            json!({"id": "req-1", "result": {"run": {"goal": "έργο"}, "run_token": "v1.aa.bb"}});
        let kept: Value = serde_json::from_slice(&to_keep(&message).unwrap()).unwrap();
        assert_eq!(
            kept,
            json!({"id": "req-1", "result": {"run": {"goal": "έργο"}}})
        );
    }
}
