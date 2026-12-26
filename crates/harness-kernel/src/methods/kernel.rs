//! `kernel.*` handlers: liveness and version. They change nothing.

use super::accounts::damaged;
use super::{Context, only_keys};
use crate::errors::KernelError;
use crate::logs;
use harness_protocol::version::PROTOCOL_VERSION;
use nix::sys::statvfs::statvfs;
use serde_json::{Value, json};
use std::sync::atomic::Ordering;

/// The most connections at once (decision 0002: a thread per connection with a cap).
const MAX_CLIENTS: usize = crate::server::MAX_CLIENTS;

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

/// `kernel.health`: the kernel answers, with its instance, how many clients are connected, and what it could not do as it should.
pub fn health(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    let mut troubles = context.app.troubles.all();
    troubles.extend(damaged(&context.app.ledger));
    Ok(json!({
        "status": if context.app.stopping() { "stopping" } else { "ok" },
        "instance_id": context.app.instance_id,
        "server_version": env!("CARGO_PKG_VERSION"),
        "clients": context.app.clients.load(Ordering::SeqCst),
        "troubles": troubles,
    }))
}

/// `kernel.shutdown`: the kernel answers, then stops. The socket goes and the process exits cleanly.
pub fn shutdown(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    logs::line(&context.app.home, "shutdown requested");
    context.app.request_stop();
    Ok(json!({"stopping": true}))
}

/// `kernel.resource_status`: the connections in use against the cap, the free space of the app home, and what the machine says.
pub fn resource_status(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    let free_bytes = statvfs(context.app.home.root())
        .ok()
        .map(|stat| u64::from(stat.blocks_available()) * stat.fragment_size());
    Ok(json!({
        "clients": context.app.clients.load(Ordering::SeqCst),
        "max_clients": MAX_CLIENTS,
        "free_bytes": free_bytes,
        "machine": super::guards_machine::machine(context)?,
    }))
}
