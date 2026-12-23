//! `kernel.*` handlers: liveness and version. They read nothing and change nothing.

use super::Context;
use crate::errors::KernelError;
use harness_protocol::version::PROTOCOL_VERSION;
use serde_json::{Value, json};

/// `kernel.ping`: the kernel is alive. The answer carries no state.
pub fn ping(_context: &Context<'_>, _params: &Value) -> Result<Value, KernelError> {
    Ok(json!({"pong": true}))
}

/// `kernel.version`: the server version and the protocol it speaks.
pub fn version(_context: &Context<'_>, _params: &Value) -> Result<Value, KernelError> {
    Ok(json!({
        "server_version": env!("CARGO_PKG_VERSION"),
        "protocol": {"major": PROTOCOL_VERSION.major, "minor": PROTOCOL_VERSION.minor},
    }))
}
