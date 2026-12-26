//! Places in which a command may run beside the sandbox: a container, or a folder on another computer (D71). The owner writes them, and a
//! model names one of them. What a place may be is decided here, before it is stored and again whenever it is used.

mod command;
pub mod key;
pub mod remote;
mod stored;

pub use command::{check_argv, check_folder};
pub use stored::{name_of, parse, parse_list};

use crate::error::{Code, TrustError};
use thiserror::Error;

/// Why a place, or a command for it, is refused. The organs of the backends have the same codes.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("{why} ({code})")]
pub struct Refusal {
    code: &'static str,
    why: String,
}

impl Refusal {
    pub(crate) fn new(code: &'static str, why: impl Into<String>) -> Self {
        let why = why.into();
        Self { code, why }
    }

    #[must_use]
    pub const fn code(&self) -> &'static str {
        self.code
    }
}

impl From<Refusal> for TrustError {
    fn from(refusal: Refusal) -> Self {
        Self::new(Code::InvalidInput, refusal.to_string())
    }
}
