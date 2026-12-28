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
    SecretCommand,
    SignInNeeded,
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
            Self::SecretCommand => "ERR_SECRET_COMMAND",
            Self::SignInNeeded => "ERR_SIGN_IN_NEEDED",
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

    /// The number with which a command line program ends (H12). Every code is named here, so a new one has to choose.
    #[must_use]
    pub const fn exit_code(self) -> u8 {
        match self {
            // There is no number for a mistake of the program itself. It is a check that failed.
            Self::Internal => 1,
            // The request is wrong or does not fit what is there.
            Self::PathInvalid
            | Self::PathKind
            | Self::NotFound
            | Self::RulesInvalid
            | Self::RulesExample
            | Self::SandboxSpec
            | Self::SecretInvalid
            | Self::InvalidInput
            | Self::CommandConflict => 2,
            // A person has to say yes, for the first time or again.
            Self::ApprovalRequired
            | Self::ApprovalExpired
            | Self::ApprovalDrift
            | Self::StaleBase => 3,
            // It is refused, and asking again changes nothing.
            Self::PathOutside
            | Self::PathProtected
            | Self::PathHardLink
            | Self::PathChanged
            | Self::Ring0
            | Self::Denied
            | Self::ApprovalTampered
            | Self::TooManyTries => 4,
            // Something on this computer is missing or closed.
            Self::SandboxUnavailable
            | Self::SecretMissing
            | Self::SecretStore
            | Self::SecretCommand
            | Self::SignInNeeded
            | Self::VaultLocked => 6,
            // A program of the run may still be there. Somebody has to look before anything goes on.
            Self::SandboxTeardown => 7,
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
