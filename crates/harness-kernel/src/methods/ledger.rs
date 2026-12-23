//! `ledger.*` handlers: thin functions over the ledger's sessions (plan Appendix B). Only the system
//! principal may call them (table), so a caller of another kind never reaches this code.

use super::{Context, id_param, only_keys};
use crate::errors::KernelError;
use harness_ledger::sessions::{self, NewSession};
use harness_protocol::error::{Code, ContractError};
use serde_json::{Value, json};

/// The largest page of `ledger.session_list`.
const MAX_PAGE: u64 = 500;
/// The page of `ledger.session_list` without a limit.
const DEFAULT_PAGE: u32 = 50;

const SESSION_FIELDS: &[&str] = &[
    "session_id",
    "surface",
    "mode",
    "model_profile",
    "project_id",
    "repo_root",
    "worktree_path",
    "git_branch",
];

/// `ledger.session_create`: the parameters are a new session, as the ledger takes it.
pub fn session_create(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, SESSION_FIELDS)?;
    if let Some(id) = params.get("session_id") {
        harness_protocol::validate("Id", id).map_err(|error| KernelError::params(&error))?;
    }
    let request: NewSession = serde_json::from_value(params.clone()).map_err(|_| {
        KernelError::params(&ContractError::new(
            Code::SchemaType,
            "",
            "the session does not have the shape of a session",
        ))
    })?;
    if let Some(project) = request.project_id.as_deref() {
        context.check_project_claim(project)?;
    }
    let record = sessions::create(&context.app.ledger, &request).map_err(KernelError::from)?;
    to_value(&record)
}

/// `ledger.session_get`: one session.
pub fn session_get(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["session_id"])?;
    let session_id = id_param(params, "session_id")?;
    let record = sessions::get(&context.app.ledger, session_id).map_err(KernelError::from)?;
    to_value(&record)
}

/// `ledger.session_list`: sessions, newest first, optionally of one project.
pub fn session_list(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["project_id", "limit"])?;
    let project = match params.get("project_id") {
        Some(_) => Some(id_param(params, "project_id")?),
        None => None,
    };
    if let Some(project) = project {
        context.check_project_claim(project)?;
    }
    let limit = match params.get("limit") {
        None => DEFAULT_PAGE,
        Some(value) => match value.as_u64() {
            Some(limit) if (1..=MAX_PAGE).contains(&limit) => {
                u32::try_from(limit).unwrap_or(DEFAULT_PAGE)
            }
            _ => {
                return Err(KernelError::params(&ContractError::new(
                    Code::SchemaRange,
                    "/limit",
                    "limit must be between 1 and 500",
                )));
            }
        },
    };
    let records = sessions::list(&context.app.ledger, project, limit).map_err(KernelError::from)?;
    Ok(json!({"sessions": to_value(&records)?}))
}

fn to_value<T: serde::Serialize>(value: &T) -> Result<Value, KernelError> {
    serde_json::to_value(value).map_err(|_| KernelError::internal())
}
