//! One error type with a stable code. A message is for people. It names no secret and no path.

use thiserror::Error;

/// The stable codes of this crate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Code {
    /// The caller has no right to do this.
    Denied,
    /// A value that cannot be used.
    InvalidInput,
    /// The switch for changes of existing parts is off.
    EvolutionOff,
    /// The switch for new parts is off.
    GrowthOff,
    /// The owner has not switched automatic promotion on.
    AutopromoteOff,
    /// Ring 0 has no seal, or a file differs from it.
    Ring0Unsealed,
    /// Somebody else holds the lock.
    Locked,
    /// Taking this lock now could make two holders wait for each other.
    LockOrder,
    /// A limit of tokens, money or time is used up.
    BudgetExhausted,
    /// The price is unknown, and no limit of tokens or time stands in for it.
    PriceUnknown,
    /// A settings file is there and cannot be trusted or read.
    SettingsInvalid,
    /// Work of this origin never starts work that improves the harness.
    OriginIgnored,
    /// This case had all its trials.
    TrialLimit,
    /// The last trial of this artifact is too recent.
    Cooldown,
    /// The machine or the person needs the room now.
    Paused,
    /// Away mode cannot begin or go on.
    AwayRefused,
    /// The system does not give what is needed.
    Unavailable,
    /// A fault of this program or of the disk.
    Internal,
}

impl Code {
    /// The code as every client sees it.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Denied => "ERR_DENIED",
            Self::InvalidInput => "ERR_INVALID_INPUT",
            Self::EvolutionOff => "ERR_EVOLUTION_OFF",
            Self::GrowthOff => "ERR_GROWTH_OFF",
            Self::AutopromoteOff => "ERR_AUTOPROMOTE_OFF",
            Self::Ring0Unsealed => "ERR_RING0_UNSEALED",
            Self::Locked => "ERR_LOCKED",
            Self::LockOrder => "ERR_LOCK_ORDER",
            Self::BudgetExhausted => "ERR_BUDGET_EXHAUSTED",
            Self::PriceUnknown => "ERR_PRICE_UNKNOWN",
            Self::SettingsInvalid => "ERR_SETTINGS_INVALID",
            Self::OriginIgnored => "ERR_ORIGIN_IGNORED",
            Self::TrialLimit => "ERR_TRIAL_LIMIT",
            Self::Cooldown => "ERR_COOLDOWN",
            Self::Paused => "ERR_PAUSED",
            Self::AwayRefused => "ERR_AWAY_REFUSED",
            Self::Unavailable => "ERR_UNAVAILABLE",
            Self::Internal => "ERR_INTERNAL",
        }
    }
}

/// A refusal or a fault.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("{message}")]
pub struct GuardError {
    code: Code,
    message: String,
}

impl GuardError {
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

pub type Result<T> = std::result::Result<T, GuardError>;
