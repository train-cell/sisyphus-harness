//! The handlers of the registered methods. A method runs only after the table has checked the caller
//! (`session.rs`): a handler never decides who may call it. A handler checks the claims that concern its
//! own content, such as the project of a submitted contract.

pub mod kernel;
pub mod ledger;
pub mod run;
pub mod store;

use crate::app::App;
use crate::errors::KernelError;
use crate::session::{Claims, Principal};
use harness_protocol::error::{Code, ContractError};
use harness_protocol::validate;
use serde_json::Value;

/// What a handler may use: the app, the caller that the token named, and the claims that it made.
pub struct Context<'a> {
    pub app: &'a App,
    pub principal: &'a Principal,
    pub caller: &'a Claims,
}

impl Context<'_> {
    /// A claimed project that differs from `project` is `ERR_DENIED`, with no hint about the other project.
    pub fn check_project_claim(&self, project: &str) -> Result<(), KernelError> {
        match self.caller.project_id.as_deref() {
            Some(claimed) if claimed != project => Err(KernelError::denied()),
            _ => Ok(()),
        }
    }
}

/// One handler: parameters in, result out.
pub type Handler = fn(&Context<'_>, &Value) -> Result<Value, KernelError>;

/// The handler of a registered method. `None` for a method that this build does not register.
pub fn handler(name: &str) -> Option<Handler> {
    match name {
        "kernel.ping" => Some(kernel::ping),
        "kernel.version" => Some(kernel::version),
        "kernel.health" => Some(kernel::health),
        "kernel.shutdown" => Some(kernel::shutdown),
        "kernel.resource_status" => Some(kernel::resource_status),
        "run.submit" => Some(run::submit),
        "run.get" => Some(run::get),
        "run.cancel" => Some(run::cancel),
        "run.resume" => Some(run::resume),
        "run.receipt" => Some(run::receipt),
        "run.review" => Some(run::review),
        "run.reconcile" => Some(run::reconcile),
        "run.events" => Some(run::events),
        "store.put_blob" => Some(store::put_blob),
        "ledger.session_create" => Some(ledger::session_create),
        "ledger.session_get" => Some(ledger::session_get),
        "ledger.session_list" => Some(ledger::session_list),
        _ => None,
    }
}

/// The value of a required string parameter that is an ID (the schema `Id`). Any other value is a
/// parameter error with the path of the field.
pub fn id_param<'a>(params: &'a Value, key: &str) -> Result<&'a str, KernelError> {
    let value = params.get(key).ok_or_else(|| {
        KernelError::params(&ContractError::new(
            Code::SchemaRequired,
            format!("/{key}"),
            format!("{key} is missing"),
        ))
    })?;
    validate("Id", value).map_err(|error| KernelError::params(&error))?;
    value.as_str().ok_or_else(KernelError::internal)
}

/// Refuses a parameter that the method does not have, so that a typo never does nothing silently.
pub fn only_keys(params: &Value, allowed: &[&str]) -> Result<(), KernelError> {
    let Some(object) = params.as_object() else {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaType,
            "",
            "the parameters must be an object",
        )));
    };
    for key in object.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(KernelError::params(&ContractError::new(
                Code::SchemaUnknownField,
                format!("/{key}"),
                format!("{key} is not a parameter of this method"),
            )));
        }
    }
    Ok(())
}
