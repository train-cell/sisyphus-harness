//! `provider.*`: a run asks a provider of the owner through the kernel, which keeps the key (plan §5.4, §B "Brokered use"). The worker
//! names the provider, never an address of its own and never a key.

use super::Context;
use crate::errors::KernelError;
use crate::provider::grants::{self, Granted};
use crate::provider::transport::Http;
use crate::provider::{Flights, Piece};
use crate::session::Principal;
use crate::tokens::RunClaims;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use harness_ledger::runs;
use harness_protocol::brand;
use harness_protocol::error::{Code, ContractError};
use harness_trust::secrets::SecretName;
use harness_trust::secrets::broker::{Broker, ProviderRequest};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;

const LONGEST_WAIT_MS: u64 = 30_000;
/// Fits with its Base64 into one line.
const MOST_BYTES: usize = 1 << 20;

fn lease<'a>(context: &'a Context<'_>) -> Result<&'a RunClaims, KernelError> {
    match context.principal {
        Principal::Worker(claims) => Ok(claims),
        _ => Err(KernelError::denied()),
    }
}

fn refused(why: impl Into<String>) -> KernelError {
    KernelError::new(-32001, "ERR_DENIED", why)
}

#[derive(Debug, Serialize, Deserialize)]
struct Ask {
    run_id: String,
    provider: String,
    path: String,
    #[serde(default)]
    body: Value,
}

/// `provider.open_request`: sends a request to a provider of the owner, when the contract of the run allows it.
pub fn open_request(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let lease = lease(context)?;
    let ask: Ask = super::decode(params)?;
    let run = runs::get(&context.app.ledger, &lease.run_id).map_err(KernelError::from)?;
    if runs::is_terminal(run.state) {
        return Err(refused("this run is over"));
    }
    let privacy = &run.contract.privacy;
    // The same answer for a provider that is not there: a run learns nothing about the others.
    let not_allowed = || {
        refused(format!(
            "this run may not use the provider {}",
            ask.provider
        ))
    };
    if !privacy
        .allowed_providers
        .iter()
        .any(|one| one.0 == ask.provider)
    {
        return Err(not_allowed());
    }
    let granted = grants::find(context.app.home.root(), &ask.provider)?.ok_or_else(not_allowed)?;
    if privacy.local_only && !granted.is_local {
        return Err(refused("this run stays on this computer"));
    }
    has_price(&granted, &ask.body)?;
    let request = ProviderRequest {
        alias: SecretName::new(&ask.provider)?,
        url: granted.url(&ask.path),
        body: ask.body,
        ceiling_micro_usd: run.contract.caps.max_cost_usd.map_or(u64::MAX, micro),
    };
    let broker = Broker::new(
        context.app.trust.secrets.open()?,
        vec![granted.grant.clone()],
    )?;
    // The name that every request gives itself, also in a list of the provider.
    let name = brand::COMMAND;
    let http = if granted.is_encrypted() {
        Http::of_the_system(name)?
    } else {
        Http::with_roots(name, &[])
    };
    let id = Flights::begin(
        context.app,
        &lease.run_id,
        lease.lease_epoch,
        broker,
        request,
        http,
    )?;
    Ok(json!({"request_id": id}))
}

/// A budget in whole millionths, rounded down.
fn micro(usd: f64) -> u64 {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let whole = (usd.max(0.0) * 1_000_000.0) as u64;
    whole
}

/// Nobody can say what this request costs at most, so nobody can keep a limit.
fn has_price(granted: &Granted, body: &Value) -> Result<(), KernelError> {
    let model = body.get("model").and_then(Value::as_str);
    match model.filter(|model| granted.unpriced.iter().any(|one| one == model)) {
        None => Ok(()),
        Some(model) => Err(KernelError::new(
            -32004,
            "ERR_PRICE_UNKNOWN",
            format!("nobody has said what {model} costs. Write its price into config/models.json"),
        )),
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct Read {
    run_id: String,
    request_id: String,
    #[serde(default)]
    wait_ms: u64,
    #[serde(default)]
    stop: bool,
}

/// `provider.read_answer`: the next part of an answer. What was taken once is gone. With `stop` the request ends now, and the provider
/// may have counted what it did so far.
pub fn read_answer(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let lease = lease(context)?;
    let wish: Read = super::decode(params)?;
    if wish.wait_ms > LONGEST_WAIT_MS {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaRange,
            "/wait_ms",
            "one call waits at most half a minute",
        )));
    }
    let flight = context
        .app
        .flights
        .get(&lease.run_id, lease.lease_epoch, &wish.request_id)?;
    if wish.stop {
        flight.stop();
    }
    let Piece { head, data, end } = flight.take(MOST_BYTES, Duration::from_millis(wish.wait_ms));
    let (status, headers) = match head {
        Some((status, headers)) => (Some(status), headers),
        None => (None, Vec::new()),
    };
    let headers: Vec<Value> = headers
        .into_iter()
        .map(|(name, value)| json!({"name": name, "value": value}))
        .collect();
    let failed = match &end {
        Some(Err(error)) => json!({"code": error.code, "message": error.message}),
        _ => Value::Null,
    };
    let most = match &end {
        Some(Ok(receipt)) => json!(receipt.most_micro_usd),
        _ => Value::Null,
    };
    Ok(json!({
        "status": status,
        "headers": headers,
        "data_base64": STANDARD.encode(data),
        "has_ended": end.is_some(),
        "failed": failed,
        "most_micro_usd": most,
    }))
}
