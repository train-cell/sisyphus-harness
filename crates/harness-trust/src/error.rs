//! One error type with a stable code. A message is for people: it names no secret and no place that the
//! caller did not name itself.

use thiserror::Error;

/// The stable codes of this crate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Code {
    PathInvalid,
    PathOutside,
    PathProtected,
    PathHardLink,
    PathKind,
    PathChanged,
    Ring0,
    NotFound,
    RulesInvalid,
    RulesExample,
    SandboxUnavailable,
    SandboxSpec,
    SandboxTeardown,
    SecretInvalid,
    SecretMissing,
    SecretStore,
    VaultLocked,
    Denied,
    InvalidInput,
    ApprovalRequired,
    ApprovalExpired,
    ApprovalTampered,
    ApprovalDrift,
    StaleBase,
    CommandConflict,
    TooManyTries,
    Internal,
}

impl Code {
    /// The code as every client sees it.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::PathInvalid => "ERR_PATH_INVALID",
            Self::PathOutside => "ERR_PATH_OUTSIDE",
            Self::PathProtected => "ERR_PATH_PROTECTED",
            Self::PathHardLink => "ERR_PATH_HARD_LINK",
            Self::PathKind => "ERR_PATH_KIND",
            Self::PathChanged => "ERR_PATH_CHANGED",
            Self::Ring0 => "ERR_RING0",
            Self::NotFound => "ERR_NOT_FOUND",
            Self::RulesInvalid => "ERR_RULES_INVALID",
            Self::RulesExample => "ERR_RULES_EXAMPLE",
            Self::SandboxUnavailable => "ERR_SANDBOX_UNAVAILABLE",
            Self::SandboxSpec => "ERR_SANDBOX_SPEC",
            Self::SandboxTeardown => "ERR_SANDBOX_TEARDOWN",
            Self::SecretInvalid => "ERR_SECRET_INVALID",
            Self::SecretMissing => "ERR_SECRET_MISSING",
            Self::SecretStore => "ERR_SECRET_STORE",
            Self::VaultLocked => "ERR_VAULT_LOCKED",
            Self::Denied => "ERR_DENIED",
            Self::InvalidInput => "ERR_INVALID_INPUT",
            Self::ApprovalRequired => "ERR_APPROVAL_REQUIRED",
            Self::ApprovalExpired => "ERR_APPROVAL_EXPIRED",
            Self::ApprovalTampered => "ERR_APPROVAL_TAMPERED",
            Self::ApprovalDrift => "ERR_APPROVAL_DRIFT",
            Self::StaleBase => "ERR_STALE_BASE",
            Self::CommandConflict => "ERR_COMMAND_CONFLICT",
            Self::TooManyTries => "ERR_TOO_MANY_TRIES",
            Self::Internal => "ERR_INTERNAL",
        }
    }
}

/// A refusal or a failure of this crate.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("{}: {message}", code.as_str())]
pub struct TrustError {
    code: Code,
    message: String,
}

impl TrustError {
    #[must_use]
    pub fn new(code: Code, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    #[must_use]
    pub const fn code(&self) -> Code {
        self.code
    }

    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

pub type Result<T> = std::result::Result<T, TrustError>;

/// A system error as a refusal. The kind of the error is enough to act on it; its path stays out.
pub(crate) fn io_error(code: Code, what: &str, error: &std::io::Error) -> TrustError {
    TrustError::new(code, format!("{what}: {}", error.kind()))
}
