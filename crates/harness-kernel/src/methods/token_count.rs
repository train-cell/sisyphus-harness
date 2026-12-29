//! `tokenizer.count`, `tokenizer.discover_local` and `tokenizer.list_profiles` (plan H6, "Model accounting"). The profiles
//! are known from the search to the end of this start. Nothing of them is written down.
//!
//! `tokenizer.calibrate_drift` says what was learned about a model without a tokenizer file (`growth.rs`). It switches nothing on.
//!
//! `tokenizer.compress_tool_output` (plan 8.4) shortens a stored output of a run. It only reads: the whole output stays behind its
//! digest, and whoever asks shows both.

use super::provider::lease;
use super::store::sha256_param;
use super::{Context, decode};
use crate::errors::KernelError;
use crate::growth::{Answer, CALIBRATED, Call, Growth};
use crate::provider::says_too_long;
use crate::rules;
use crate::session::HOME_PROJECT;
use harness_ledger::budget::{Sending, is_unsent};
use harness_ledger::token_pairs::{self, ModelOf};
use harness_ledger::{flags, runs};
use harness_protocol::error::{Code, ContractError};
use harness_tokenizer::count::{self, CountError, CountRequest, NO_TOKENIZER, Sample};
use harness_tokenizer::filters::LEAST_ROOM;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;

#[derive(Serialize, Deserialize)]
struct DiscoverRequest {
    /// The folder with the models of a local server.
    root: String,
    model_id: Option<String>,
    /// Prompts of this model with the token numbers that its server reported.
    #[serde(default)]
    samples: Vec<Sample>,
}

#[derive(Serialize, Deserialize)]
struct ProfilesOfModel {
    model_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct CountAsk {
    #[serde(flatten)]
    request: CountRequest,
    /// The exact model, when the switch `tokenizer.calibrated` is on in the run that asks. A run keeps the switches that it began with, and
    /// only it knows which version its server has, so the kernel does not guess either.
    #[serde(default)]
    calibrated: Option<ModelOf>,
}

pub fn count(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let CountAsk {
        request,
        calibrated,
    } = decode(params)?;
    let app = context.app;
    // A tokenizer file is better than what was learned.
    let has_file = (request.profile_id.as_deref()).is_some_and(|id| id != NO_TOKENIZER);
    let correction = match calibrated.filter(|_| !has_file) {
        Some(model) => app.growth.learned(&app.ledger, &model)?.correction,
        None => None,
    };
    let counted = match correction {
        Some(correction) => count::corrected(&correction, &request),
        None => app.tokenizers.count(&request),
    };
    let counted = json!(counted.map_err(refusal)?);
    checked("TokenCount", &counted)?;
    Ok(counted)
}

pub fn discover_local(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: DiscoverRequest = decode(params)?;
    let found = context
        .app
        .tokenizers
        .discover(
            Path::new(&request.root),
            request.model_id.as_deref(),
            &request.samples,
        )
        .map_err(refusal)?;
    for report in &found.profiles {
        checked("TokenizerProfile", &json!(report.profile))?;
    }
    Ok(json!(found))
}

pub fn list_profiles(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: ProfilesOfModel = decode(params)?;
    let profiles = context
        .app
        .tokenizers
        .list(request.model_id.as_deref())
        .map_err(refusal)?;
    Ok(json!({ "profiles": profiles }))
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ModelName {
    provider_id: String,
    model_id: String,
}

/// What was learned about a model, and whether anybody counts with it.
#[derive(Serialize)]
struct Drift<'a> {
    provider_id: &'a str,
    model_id: &'a str,
    /// The newest ones that a pair was made with. `None` without any pair.
    model_version: Option<&'a str>,
    quantization: Option<&'a str>,
    pairs: usize,
    /// The mean error of the plain guess and of the correction, on the pairs that judge.
    error_before_pct: Option<f64>,
    error_after_pct: Option<f64>,
    /// How far the bound lies above the count.
    margin_pct: Option<f64>,
    is_ready: bool,
    is_switched_on: bool,
    in_use: bool,
    why: Option<&'static str>,
    /// How often in the last 30 days a better count would have helped, and with what. It switches nothing on.
    worth_it: u64,
    worth: Value,
}

pub fn calibrate_drift(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ModelName {
        provider_id,
        model_id,
    } = decode(params)?;
    let (ledger, growth) = (&context.app.ledger, &context.app.growth);
    let newest = token_pairs::newest(ledger, &provider_id, &model_id)?.map(|(_, model)| model);
    let learned = growth.learned_of(ledger, newest.as_ref())?;
    let is_switched_on = flags::enabled(ledger, CALIBRATED, &model_id)?;
    // A tokenizer file that was compared with its server is better than everything that can be learned.
    let is_exact = context.app.tokenizers.is_exact(&model_id);
    let is_ready = learned.correction.is_some() && !is_exact;
    let why = match learned.why {
        _ if is_exact => Some("exact"),
        Some(why) => Some(why.name()),
        None if !is_switched_on => Some("switched_off"),
        None => None,
    };
    let worth = Growth::worth(ledger, &provider_id, &model_id)?;
    let percent = |part: f64| part * 100.0;
    Ok(json!(Drift {
        provider_id: &provider_id,
        model_id: &model_id,
        model_version: newest.as_ref().map(|model| model.model_version.as_str()),
        quantization: newest
            .as_ref()
            .and_then(|model| model.quantization.as_deref()),
        pairs: learned.pairs,
        error_before_pct: learned.error_before.map(percent),
        error_after_pct: learned.error_after.map(percent),
        margin_pct: learned.correction.map(|one| percent(one.margin)),
        is_ready,
        is_switched_on,
        in_use: is_ready && is_switched_on,
        why,
        worth_it: worth.times(),
        worth: json!({"near_full": worth.near_full, "refused": worth.refused, "too_early": worth.too_early}),
    }))
}

#[derive(Serialize, Deserialize)]
struct WeighAsk {
    /// The dispatch has compared it with the lease.
    run_id: String,
    entry_id: String,
    provider: String,
    model_id: String,
    /// The request as the server has got it. It is weighed, and nothing of it is kept.
    body: String,
    /// The beginning of an answer that refused the request.
    #[serde(default)]
    refusal: Option<String>,
}

/// `tokenizer.weigh_request`: a run asks a server on this computer that wants no key without the kernel. With this it says what it has sent,
/// so that the harness learns about such a model too.
pub fn weigh_request(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let lease = lease(context)?;
    let ask: WeighAsk = decode(params)?;
    // The budget says that there is a request. For a name that nobody has reserved the weight would wait for ever, and it would take the
    // place of a real one.
    let sending = Sending {
        entry_id: &ask.entry_id,
        run_id: &lease.run_id,
        lease_epoch: lease.lease_epoch,
        provider_id: &ask.provider,
        model_id: Some(&ask.model_id),
        // Which key it takes has no part in whether it is still unsent.
        key: None,
    };
    let whose = (lease.run_id.as_str(), lease.lease_epoch);
    let flights = &context.app.flights;
    let is_open = || Ok(is_unsent(&context.app.ledger, &sending)?);
    if !flights.sent_by_run(whose, &ask.entry_id, &ask.provider, is_open)? {
        return Ok(json!({ "is_weighed": false }));
    }
    if ask.refusal.is_some() {
        flights.begun_by_run(whose, &ask.entry_id);
    }
    // A settlement that came after the first question has found nothing to take out.
    if !is_unsent(&context.app.ledger, &sending)? {
        flights.settled(&ask.entry_id);
        return Ok(json!({ "is_weighed": false }));
    }
    let call = Call {
        run_id: &lease.run_id,
        entry_id: &ask.entry_id,
        provider_id: &ask.provider,
        model_id: &ask.model_id,
        body: &ask.body,
    };
    let was_too_long = ask.refusal.as_deref().is_some_and(says_too_long);
    let answer = Answer::Told { was_too_long };
    let is_weighed = context.app.growth.has_left(context.app, &call, answer);
    Ok(json!({ "is_weighed": is_weighed }))
}

/// The largest output that is shortened. A command may write less than this.
const MOST_OUTPUT: usize = 64 << 20;
/// A longer answer would not be a short one.
const MOST_ROOM: usize = 1 << 20;

#[derive(Serialize, Deserialize)]
struct OutputRequest {
    run_id: String,
    /// The digest of the stored output.
    sha256: String,
    /// The bytes that the short one may have.
    room: usize,
}

pub fn compress_tool_output(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let digest = sha256_param(params)?;
    let request: OutputRequest = decode(params)?;
    if !(LEAST_ROOM..=MOST_ROOM).contains(&request.room) {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaRange,
            "/room",
            format!("room is {LEAST_ROOM} to {MOST_ROOM} bytes"),
        )));
    }
    let run = runs::get(&context.app.ledger, &request.run_id)?;
    let project = run.project_id.as_deref().unwrap_or(HOME_PROJECT);
    context.check_project_claim(project)?;
    let output = context.app.store.blobs.get(&digest, project)?;
    if output.len() > MOST_OUTPUT {
        return Err(KernelError::new(
            -32004,
            "ERR_BLOB_TOO_LARGE",
            "the output is too large to be shortened",
        ));
    }
    let filtered = context
        .app
        .tokenizers
        .filter(&digest, &String::from_utf8_lossy(&output), request.room)
        .map_err(refusal)?;
    Ok(json!(filtered))
}

/// The rules between the fields, which the schema cannot say. One that does not hold is a fault of the counting.
fn checked(contract: &str, value: &Value) -> Result<(), KernelError> {
    rules::check(contract, value).map_err(|_| KernelError::internal())
}

fn refusal(error: CountError) -> KernelError {
    let message = error.to_string();
    let params = |path: &str| {
        KernelError::params(&ContractError::new(
            Code::SchemaRange,
            path,
            message.clone(),
        ))
    };
    match error {
        CountError::UnknownProfile => KernelError::new(-32003, "ERR_NOT_FOUND", message),
        CountError::Unavailable(_) => KernelError::new(-32004, "ERR_COUNT_UNAVAILABLE", message),
        CountError::Search(_) => params("/root"),
        CountError::Samples(_) => params("/samples"),
        // A model ID that is no `ModelId` is the only value of a caller that reaches a contract.
        CountError::Contract(_) => params("/model_id"),
    }
}
