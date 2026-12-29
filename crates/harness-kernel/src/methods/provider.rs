//! `provider.*`: a run asks a provider of the owner through the kernel, which keeps the key (plan §5.4, §B "Brokered use"). The worker
//! names the provider, never an address of its own and never a key.

use super::Context;
use crate::errors::KernelError;
use crate::growth::{Answer, Call};
use crate::project_folder;
use crate::provider::grants::{self, Granted};
use crate::provider::{Flights, Piece, company};
use crate::session::Principal;
use crate::tokens::RunClaims;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use harness_ledger::budget::{self, Sending};
use harness_ledger::{runs, sessions};
use harness_protocol::brand;
use harness_protocol::contracts_generated::run_generated::Surface;
use harness_protocol::error::{Code, ContractError};
use harness_trust::Code::Internal;
use harness_trust::TrustError;
use harness_trust::secrets::broker::{Broker, ProviderRequest};
use harness_trust::secrets::{SecretName, SecretStatus, SecretStore};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;

const LONGEST_WAIT_MS: u64 = 30_000;
/// Fits with its Base64 into one line.
const MOST_BYTES: usize = 1 << 20;

pub(super) fn lease<'a>(context: &'a Context<'_>) -> Result<&'a RunClaims, KernelError> {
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
    /// It is needed. Its absence has an answer of its own, which says what to do.
    #[serde(default)]
    entry_id: Option<String>,
    provider: String,
    path: String,
    #[serde(default)]
    body: Value,
    /// The name of one of the keys that the owner has given this provider. Nothing: the first one.
    #[serde(default)]
    key_name: Option<String>,
}

/// `provider.open_request`: sends a request to a provider of the owner, when the contract of the run allows it and budget was reserved for
/// it. The reservation is used up by the request, and its amounts are the most that the request may cost and have.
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
    let granted = granted
        .with_key(ask.key_name.as_deref())
        .ok_or_else(|| refused("your settings give this provider no key of this name"))?;
    has_price(&granted, &ask.body)?;
    let entry_id = ask.entry_id.ok_or_else(|| {
        KernelError::new(
            -32001,
            "ERR_NOT_RESERVED",
            "a request needs a reservation of guards.reserve, and its name in entry_id",
        )
    })?;
    let alias = SecretName::new(&ask.provider)?;
    let secrets = &context.app.trust.secrets;
    let store = match &granted.grant.secret {
        Some(name) => store_with(context, &run, name)?,
        None => secrets.open()?,
    };
    let broker = Broker::new(store, vec![granted.grant.clone()])?;
    // The name that every request gives itself, also in a list of the provider.
    let name = brand::COMMAND;
    let home = context.app.home.root();
    let http = company::way_to(name, &granted.grant.origin, home, secrets)?;
    let whose = (lease.run_id.as_str(), lease.lease_epoch);
    let model_id = ask
        .body
        .get("model")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let text = ask.body.to_string();
    let id = Flights::begin(context.app, whose, &ask.provider, http, || {
        let model = ask.body.get("model").and_then(Value::as_str);
        let entry = budget::use_once(
            &context.app.ledger,
            &Sending {
                entry_id: &entry_id,
                run_id: &lease.run_id,
                lease_epoch: lease.lease_epoch,
                provider_id: &ask.provider,
                model_id: model,
                key: granted.grant.secret.as_ref().map(SecretName::as_str),
            },
        )?;
        // From here on it is one of the kernel, also when the run has said that it sends it itself.
        context.app.flights.settled(&entry_id);
        let request = ProviderRequest {
            alias,
            url: granted.url(&ask.path),
            body: ask.body,
            // Without a price no money was reserved, and then none may be spent.
            ceiling_micro_usd: entry.cost_usd.map_or(0, micro),
            ceiling_tokens: u64::try_from(entry.tokens).unwrap_or(0),
        };
        Ok((broker, request))
    })?;
    // After the request has left, so it waits for nothing.
    let flight = context.app.flights.get(whose.0, whose.1, &id);
    if let (Some(model_id), Ok(flight)) = (&model_id, flight) {
        let call = Call {
            run_id: whose.0,
            entry_id: &entry_id,
            provider_id: &ask.provider,
            model_id,
            body: &text,
        };
        let answer = Answer::Carried(Arc::downgrade(&flight));
        context.app.growth.has_left(context.app, &call, answer);
    }
    Ok(json!({"request_id": id}))
}

/// Refuses a key that is neither stored nor printed by a program of the owner.
pub(super) fn must_be_stored(context: &Context<'_>, name: &SecretName) -> Result<(), KernelError> {
    let secrets = &context.app.trust.secrets;
    let is_there = secrets.open_for(name)?.status(name)? == SecretStatus::Present
        || secrets.has_command(name)?;
    if is_there {
        return Ok(());
    }
    let why = format!("the key {} is not stored", name.as_str());
    Err(TrustError::new(harness_trust::Code::SecretMissing, why).into())
}

/// The store for a request of this run, with the key of this name. A program that prints the key can ask a person, for example for a finger.
/// Nobody is there for a job or a trial.
pub(super) fn store_with(
    context: &Context<'_>,
    run: &runs::RunRecord,
    name: &SecretName,
) -> Result<Arc<dyn SecretStore>, KernelError> {
    let closed = || {
        project_folder::of_every_run(context.app)
            .map_err(|error| TrustError::new(Internal, error.message))
    };
    let secrets = &context.app.trust.secrets;
    Ok(secrets.open_for_request(name, has_person(context, run)?, &closed)?)
}

/// Whether the run belongs to a conversation of a person. The calendar and the trials have conversations of their own.
fn has_person(context: &Context<'_>, run: &runs::RunRecord) -> Result<bool, KernelError> {
    let session = sessions::get(&context.app.ledger, &run.session_id)?;
    Ok(!matches!(session.surface, Surface::Cron | Surface::Eval))
}

/// `provider.now`: how many requests each provider has now, and how many of them wait for the first piece of their answer. It names no run
/// and nothing of what was asked. A provider without a request is not in the list.
pub fn now(context: &Context<'_>, _params: &Value) -> Result<Value, KernelError> {
    let loads = context.app.flights.now().into_iter();
    let providers: Vec<Value> = loads
        .map(|(provider, load)| json!({"provider": provider, "open": load.open, "waiting": load.waiting}))
        .collect();
    Ok(json!({"providers": providers}))
}

#[derive(Debug, Serialize, Deserialize)]
struct Begun {
    run_id: String,
    /// The reservation of the request.
    entry_id: String,
}

/// `provider.has_begun`: a run that asks a server on this computer itself says that the first word of the answer is there.
pub fn has_begun(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let lease = lease(context)?;
    let begun: Begun = super::decode(params)?;
    let whose = (lease.run_id.as_str(), lease.lease_epoch);
    let is_known = context.app.flights.begun_by_run(whose, &begun.entry_id);
    Ok(json!({"is_known": is_known}))
}

/// A budget in whole millionths, rounded down. A whole number of them stays the same number, although a computer cannot write most
/// of them as a part of a dollar.
fn micro(usd: f64) -> u64 {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let whole = (usd.max(0.0) * 1_000_000.0 + 0.001) as u64;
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
    read_flight(context, &context.app.flights, params)
}

/// The next part of an answer out of one of the lists.
pub(super) fn read_flight(
    context: &Context<'_>,
    flights: &Flights,
    params: &Value,
) -> Result<Value, KernelError> {
    let lease = lease(context)?;
    let wish: Read = super::decode(params)?;
    if wish.wait_ms > LONGEST_WAIT_MS {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaRange,
            "/wait_ms",
            "one call waits at most half a minute",
        )));
    }
    let flight = flights.get(&lease.run_id, lease.lease_epoch, &wish.request_id)?;
    if wish.stop {
        flight.stop();
    }
    let wait = Duration::from_millis(wish.wait_ms);
    let Piece { head, data, end } = flight.take(MOST_BYTES, wait, context.is_gone);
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
        Some(Ok(ended)) => json!(ended.most_micro_usd),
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
