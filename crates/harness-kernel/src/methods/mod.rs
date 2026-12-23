//! The handlers of the registered methods. A method runs only after the table has checked the caller
//! (`session.rs`): a handler never decides who may call it.

pub mod kernel;

use crate::app::App;
use crate::errors::KernelError;
use crate::session::Principal;
use serde_json::Value;

/// What a handler may use: the app and the caller that the token named.
pub struct Context<'a> {
    pub app: &'a App,
    pub principal: Principal,
}

/// One handler: parameters in, result out.
pub type Handler = fn(&Context<'_>, &Value) -> Result<Value, KernelError>;

/// The handler of a registered method. `None` for a method that this build does not register.
pub fn handler(name: &str) -> Option<Handler> {
    match name {
        "kernel.ping" => Some(kernel::ping),
        "kernel.version" => Some(kernel::version),
        _ => None,
    }
}
