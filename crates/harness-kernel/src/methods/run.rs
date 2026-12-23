//! `run.*` handlers over the ledger's runs (plan H1, decision 0002).
//!
//! `run.submit` creates a run and answers with the run and its worker token. The token is a function of the
//! run's own record (its ID, project, lease epoch and deadline), so a repeated submit answers with the same
//! bytes, not only the same run.

use super::{Context, id_param, only_keys};
use crate::errors::KernelError;
use crate::tokens::RunClaims;
use harness_ledger::runs::RunRecord;
use harness_ledger::runs::{self, CommandKey, SubmitRun};
use harness_protocol::contracts_generated::run_generated::TaskContract;
use harness_protocol::decode::decode;
use harness_protocol::error::ContractError;
use harness_protocol::validate;
use serde_json::{Value, json};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

/// A worker token without a deadline lasts one day from the submit.
const DEFAULT_TOKEN_LIFETIME: i64 = 24 * 60 * 60;

/// `run.submit`: parameters `{command_id, contract}`. Creates the run once for the key; a repeat with the
/// same content answers the same; other content is `ERR_COMMAND_CONFLICT`.
pub fn submit(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["command_id", "contract"])?;
    let command_id = id_param(params, "command_id")?.to_owned();
    let contract_value = params.get("contract").ok_or_else(|| {
        KernelError::params(&ContractError::new(
            harness_protocol::error::Code::SchemaRequired,
            "/contract",
            "contract is missing",
        ))
    })?;
    validate("TaskContract", contract_value).map_err(|error| KernelError::params(&error))?;
    let contract: TaskContract =
        decode(contract_value).map_err(|error| KernelError::params(&error))?;
    context.check_project_claim(&contract.project.project_id.0)?;
    let answer = runs::submit(
        &context.app.ledger,
        SubmitRun {
            key: CommandKey {
                principal: context.principal.ledger_name(),
                command_id,
            },
            contract,
            parent_run_id: None,
        },
    )
    .map_err(KernelError::from)?;
    let record = answer.value;
    let token = context.app.runs.mint(&claims_of(&record)?);
    Ok(json!({"run": to_value(&record)?, "run_token": token}))
}

/// `run.get`: the run. The caller's claims were checked before this runs.
pub fn get(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id"])?;
    let run_id = id_param(params, "run_id")?;
    let record = runs::get(&context.app.ledger, run_id).map_err(KernelError::from)?;
    to_value(&record)
}

/// The claims of the token of a run: its ID, its project, its lease epoch and when it stops being valid.
fn claims_of(record: &RunRecord) -> Result<RunClaims, KernelError> {
    let base = match record.deadline_utc.as_deref() {
        Some(deadline) => unix_of(deadline)?,
        None => unix_of(&record.created_at)?.saturating_add(DEFAULT_TOKEN_LIFETIME),
    };
    Ok(RunClaims {
        run_id: record.run_id.clone(),
        project_id: record
            .project_id
            .clone()
            .unwrap_or_else(|| crate::session::HOME_PROJECT.to_owned()),
        lease_epoch: record.lease_epoch,
        expires_at: base,
    })
}

fn unix_of(text: &str) -> Result<i64, KernelError> {
    OffsetDateTime::parse(text, &Rfc3339)
        .map(|at| at.unix_timestamp())
        .map_err(|_| KernelError::internal())
}

fn to_value(record: &RunRecord) -> Result<Value, KernelError> {
    serde_json::to_value(record).map_err(|_| KernelError::internal())
}
