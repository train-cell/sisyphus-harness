//! `route.record`, `route.list` and `route.outcomes` (plan §8.2 and H8, chunk M2.2): which model a task was given to, why, and what became
//! of it. The rules that choose are not here. The kernel keeps the choice within the contract of the run, and it alone says how the run ended.

use super::{Context, decode, only_keys, write};
use crate::errors::KernelError;
use crate::provider::grants;
use harness_ledger::routes::{self, Asked};
use harness_ledger::{LedgerError, runs};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// A model that the decision calls one of this computer, and that the list of the owner has somewhere else.
fn check_places(context: &Context<'_>, decision: &Value) -> Result<(), LedgerError> {
    let routes = decision["eligible"].as_array().into_iter().flatten();
    for (index, route) in routes.enumerate() {
        let (Some(true), Some(provider)) =
            (route["local"].as_bool(), route["provider_id"].as_str())
        else {
            continue;
        };
        let is_far = grants::is_far(context.app.home.root(), provider);
        if is_far.map_err(|error| LedgerError::Refused {
            code: error.code,
            rpc: error.rpc,
            message: error.message,
        })? {
            return Err(LedgerError::ContractRule {
                path: format!("/eligible/{index}/local"),
                message: "config/models.json has this provider on another computer".into(),
            });
        }
    }
    Ok(())
}

/// `route.record`: keeps a decision, once for each step of a run.
pub fn record(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    harness_protocol::validate("RouteDecision", params)
        .map_err(|error| KernelError::params(&error))?;
    write(
        context,
        "route.record",
        params,
        |ledger, tx, decision: Value| {
            check_places(context, &decision)?;
            let recorded = routes::record_in(ledger, tx, &decision)?;
            serde_json::to_value(recorded).map_err(|error| LedgerError::Internal(error.to_string()))
        },
    )
}

const fn default_limit() -> u32 {
    50
}

#[derive(Serialize, Deserialize)]
struct RouteQuery {
    #[serde(default)]
    run_id: Option<String>,
    #[serde(default = "default_limit")]
    limit: u32,
    #[serde(default)]
    cursor: Option<String>,
}

/// `route.list`: decisions with what became of them, the newest first, or those of one run.
pub fn list(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let query: RouteQuery = decode(params)?;
    let ledger = &context.app.ledger;
    if let Some(run_id) = &query.run_id {
        let run = runs::get(ledger, run_id)?;
        context.check_project_claim(&run.contract.project.project_id.0)?;
    }
    let asked = Asked {
        run_id: query.run_id.as_deref(),
        project_id: context.caller.project_id.as_deref(),
        limit: query.limit,
        before: query.cursor.as_deref(),
    };
    let page = routes::list(ledger, &asked)?;
    serde_json::to_value(page).map_err(|_| KernelError::internal())
}

/// `route.outcomes`: how many tasks of each kind each model has finished. It names no run and no project.
pub fn outcomes(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    let counted = routes::outcomes(&context.app.ledger)?;
    Ok(json!({"outcomes": counted, "looked_at_most": routes::LOOKED_AT}))
}
