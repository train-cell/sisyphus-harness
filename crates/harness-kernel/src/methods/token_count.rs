//! `tokenizer.count`, `tokenizer.discover_local` and `tokenizer.list_profiles` (plan H6, "Model accounting"). The profiles
//! are known from the search to the end of this start. Nothing of them is written down.

use super::{Context, decode};
use crate::errors::KernelError;
use crate::rules;
use harness_protocol::error::{Code, ContractError};
use harness_tokenizer::count::{CountError, CountRequest, Sample};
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
