//! `tokenizer.count`, `tokenizer.discover_local` and `tokenizer.list_profiles` (plan H6, "Model accounting"). The profiles
//! are known from the search to the end of this start. Nothing of them is written down.
//!
//! `tokenizer.compress_tool_output` (plan 8.4) shortens a stored output of a run. It only reads: the whole output stays behind its
//! digest, and whoever asks shows both.

use super::store::sha256_param;
use super::{Context, decode};
use crate::errors::KernelError;
use crate::rules;
use crate::session::HOME_PROJECT;
use harness_ledger::runs;
use harness_protocol::error::{Code, ContractError};
use harness_tokenizer::count::{CountError, CountRequest, Sample};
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

pub fn count(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: CountRequest = decode(params)?;
    let counted = json!(context.app.tokenizers.count(&request).map_err(refusal)?);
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
