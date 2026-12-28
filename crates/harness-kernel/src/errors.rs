//! Kernel errors and their wire form (decision 0002, "Socket protocol"). Every error has a JSON-RPC number,
//! a stable `data.code`, a retry class and a short message without secrets.

use harness_ledger::LedgerError;
use harness_ledger::evolution::candidates::SWITCH_UNDER_WAY;
use harness_protocol::error::{Code, ContractError};
use serde_json::{Value, json};
use std::fmt;

/// Whether a client may send the same request again (`RetryClass` of the protocol schema).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Retry {
    Never,
    Safe,
    AfterReconcile,
}

impl Retry {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Never => "never",
            Self::Safe => "safe",
            Self::AfterReconcile => "after_reconcile",
        }
    }
}

/// One failed call, ready to be written as an `RpcFailure`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KernelError {
    pub rpc: i32,
    pub code: &'static str,
    pub message: String,
    pub retry: Retry,
    /// Facts about the failure that the caller may use, such as the digest of a blob that holds an answer.
    pub details: Option<serde_json::Value>,
}

impl fmt::Display for KernelError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for KernelError {}

impl KernelError {
    pub fn new(rpc: i32, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            rpc,
            code,
            message: message.into(),
            retry: Retry::Never,
            details: None,
        }
    }

    /// The same failure with facts that the caller may use (see `details`).
    pub fn with_details(mut self, details: serde_json::Value) -> Self {
        self.details = Some(details);
        self
    }

    /// The `data` member of the error: the kernel code, the retry advice, and the details when there are any.
    fn data(&self) -> serde_json::Value {
        let mut data = json!({"code": self.code, "retry": self.retry.as_str()});
        if let (Some(object), Some(details)) = (data.as_object_mut(), &self.details) {
            object.insert("details".to_owned(), details.clone());
        }
        data
    }

    /// The request is not valid JSON, or its JSON is not allowed: -32700.
    pub fn parse(error: &ContractError) -> Self {
        Self::new(-32700, error.code.as_str(), short(&error.message))
    }

    /// The request breaks the envelope or the protocol: -32600.
    pub fn envelope(error: &ContractError) -> Self {
        Self::new(-32600, error.code.as_str(), short(&error.message))
    }

    /// The parameters of a method break their contract: -32602, with the contract code and the path of the field.
    pub fn params(error: &ContractError) -> Self {
        let message = if error.path.is_empty() {
            short(&error.message)
        } else {
            format!("{} at {}", short(&error.message), error.path)
        };
        Self::new(-32602, error.code.as_str(), short(&message))
    }

    /// The line is larger than the limit: -32600.
    pub fn too_long() -> Self {
        Self::new(
            -32600,
            Code::JsonSize.as_str(),
            "the line is larger than 4 MiB",
        )
    }

    /// The caller is not allowed to use the method: -32001.
    pub fn denied() -> Self {
        Self::new(-32001, "ERR_DENIED", "this caller may not use this method")
    }

    /// The kernel cannot take this now, and later it may.
    pub fn paused(message: &str) -> Self {
        Self {
            retry: Retry::Safe,
            ..Self::new(-32004, "ERR_PAUSED", message)
        }
    }

    /// The caller has no valid token for this method, or no handshake: -32001.
    pub fn unauthenticated(message: &str) -> Self {
        Self::new(-32001, "ERR_UNAUTHENTICATED", message)
    }

    /// No method of this name exists in this build: -32601.
    pub fn unknown_method() -> Self {
        Self::new(
            -32601,
            "ERR_UNKNOWN_METHOD",
            "no method of this name is registered",
        )
    }

    /// The kernel cannot take more clients now: -32004.
    pub fn too_many_clients() -> Self {
        Self::new(
            -32004,
            "ERR_TOO_MANY_CLIENTS",
            "the kernel has as many clients as it allows",
        )
    }

    /// A failure inside the kernel that the caller cannot fix: -32603. The message never shows internals.
    /// The run has a newer lease than the token: -32002.
    pub fn stale_lease() -> Self {
        Self::new(
            -32002,
            "ERR_STALE_LEASE",
            "the run has a newer lease; this token belongs to an older one",
        )
    }

    /// A cross-field rule of the schemas does not hold: -32602, with the path of the field.
    pub fn contract_rule(path: &str, message: &str) -> Self {
        Self::new(-32602, "ERR_CONTRACT_RULE", format!("{message} at {path}"))
    }

    pub fn internal() -> Self {
        Self::new(
            -32603,
            "ERR_INTERNAL",
            "the kernel could not finish the call",
        )
    }

    /// The JSON of the error object of an `RpcFailure`.
    pub fn to_json(&self) -> Value {
        json!({
            "code": self.rpc,
            "message": self.message,
            "data": self.data(),
        })
    }
}

impl From<LedgerError> for KernelError {
    fn from(error: LedgerError) -> Self {
        let retry = match error {
            LedgerError::Locked | LedgerError::LowDisk(_) => Retry::Safe,
            LedgerError::Refused { code, .. } if code == SWITCH_UNDER_WAY => Retry::Safe,
            LedgerError::ReconcileRequired(_) => Retry::AfterReconcile,
            _ => Retry::Never,
        };
        let message = match error {
            LedgerError::Internal(_) | LedgerError::Corrupt(_) => {
                "the kernel could not finish the call".to_owned()
            }
            // The field is named, and the code is in `data` (decision 0002, "Values that the ledger refuses").
            LedgerError::Schema {
                ref path,
                ref message,
                ..
            } if !path.is_empty() => short(&format!("{message} at {path}")),
            LedgerError::Schema { ref message, .. } => short(message),
            ref other => short(&other.to_string()),
        };
        Self {
            rpc: error.rpc_code(),
            code: error.code(),
            message,
            retry,
            details: None,
        }
    }
}

/// A message for people is short and has no line break. The limit of the protocol is 512 characters.
pub fn short(text: &str) -> String {
    let mut out: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(200)
        .collect();
    if out.trim().is_empty() {
        out = "the call was refused".to_owned();
    }
    out
}

/// The family of a code of `harness-trust` (decision 0002). Every code is named, so a new one has to choose.
#[must_use]
pub const fn trust_family(code: harness_trust::Code) -> i32 {
    use harness_trust::Code as T;
    match code {
        T::PathOutside
        | T::PathProtected
        | T::PathHardLink
        | T::Ring0
        | T::Denied
        | T::ApprovalTampered => -32001,
        T::PathChanged | T::ApprovalDrift | T::StaleBase | T::CommandConflict => -32002,
        T::NotFound | T::SecretMissing => -32003,
        T::TooManyTries => -32004,
        T::RulesInvalid
        | T::RulesExample
        | T::SandboxUnavailable
        | T::SandboxTeardown
        | T::SecretStore
        | T::SecretCommand
        | T::SignInNeeded
        | T::VaultLocked
        | T::ApprovalRequired
        | T::ApprovalExpired => -32005,
        T::PathInvalid | T::PathKind | T::SandboxSpec | T::SecretInvalid | T::InvalidInput => {
            -32602
        }
        T::Internal => -32603,
    }
}

impl From<harness_trust::TrustError> for KernelError {
    fn from(error: harness_trust::TrustError) -> Self {
        match error.code() {
            harness_trust::Code::Internal => Self::internal(),
            code => Self::new(trust_family(code), code.as_str(), short(error.message())),
        }
    }
}

impl From<harness_guards::GuardError> for KernelError {
    fn from(error: harness_guards::GuardError) -> Self {
        use harness_guards::Code as G;
        let code = error.code();
        let retry = match code {
            G::Internal => return Self::internal(),
            // Nothing was done, and later it may be possible.
            G::Locked | G::Paused | G::Cooldown => Retry::Safe,
            _ => Retry::Never,
        };
        Self {
            retry,
            ..Self::new(code.rpc_code(), code.as_str(), short(error.message()))
        }
    }
}

impl From<harness_store::StoreError> for KernelError {
    /// A store error with the family of decision 0002. A code that the table does not name is internal.
    fn from(error: harness_store::StoreError) -> Self {
        let code = error.code().as_str();
        let rpc = match code {
            "ERR_NOT_FOUND" => -32003,
            "ERR_BLOB_TOO_LARGE" | "ERR_LOW_DISK" | "ERR_LOCKED" => -32004,
            "ERR_RING_TOO_LOW" => -32001,
            "ERR_HUMAN_DRIFT_DETECTED" | "ERR_MANIFEST_MISMATCH" | "ERR_INVALID_TRANSITION" => {
                -32002
            }
            "ERR_BLOB_CORRUPT"
            | "ERR_ARTIFACT_CORRUPT"
            | "ERR_RECONCILE_REQUIRED"
            | "ERR_FILE_CLOSED" => -32005,
            "ERR_ARTIFACT_PATH" | "ERR_INVALID_INPUT" => -32602,
            _ => -32603,
        };
        if rpc == -32603 {
            return Self::internal();
        }
        let retry = match code {
            "ERR_LOW_DISK" | "ERR_LOCKED" => Retry::Safe,
            "ERR_RECONCILE_REQUIRED" => Retry::AfterReconcile,
            _ => Retry::Never,
        };
        Self {
            retry,
            ..Self::new(rpc, code, short(error.message()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{KernelError, Retry};
    use harness_ledger::LedgerError;
    use harness_store::StoreError;
    use harness_store::error::ErrorCode;

    /// The first cell of the row of decision 0002 that names this code.
    fn family_in_the_decision(code: &str) -> String {
        let text = include_str!("../../../docs/decisions/0002-kernel.md");
        let rows: Vec<&str> = text
            .lines()
            .filter(|line| line.starts_with("| -32") && line.contains(&format!("`{code}`")))
            .collect();
        assert_eq!(rows.len(), 1, "{code} stands in one row");
        rows[0].split('|').nth(1).unwrap().trim().to_owned()
    }

    #[test]
    fn every_code_of_trust_and_guards_has_the_family_of_the_decision() {
        use harness_trust::Code as T;
        let trust = [
            T::PathInvalid,
            T::PathOutside,
            T::PathProtected,
            T::PathHardLink,
            T::PathKind,
            T::PathChanged,
            T::Ring0,
            T::NotFound,
            T::RulesInvalid,
            T::RulesExample,
            T::SandboxUnavailable,
            T::SandboxSpec,
            T::SandboxTeardown,
            T::SecretInvalid,
            T::SecretMissing,
            T::SecretStore,
            T::SecretCommand,
            T::SignInNeeded,
            T::VaultLocked,
            T::Denied,
            T::InvalidInput,
            T::ApprovalRequired,
            T::ApprovalExpired,
            T::ApprovalTampered,
            T::ApprovalDrift,
            T::StaleBase,
            T::CommandConflict,
            T::TooManyTries,
            T::Internal,
        ];
        let trust = trust.map(|code| KernelError::from(harness_trust::TrustError::new(code, "a")));
        let guards = harness_guards::Code::ALL
            .map(|code| KernelError::from(harness_guards::GuardError::new(code, "a")));
        for error in trust.iter().chain(&guards) {
            let family = family_in_the_decision(error.code);
            assert!(
                family
                    .split(", ")
                    .any(|number| number == error.rpc.to_string()),
                "{} is {} and the decision says {family}",
                error.code,
                error.rpc
            );
        }
    }

    #[test]
    fn the_store_and_the_ledger_give_the_same_retry_advice_for_the_same_code() {
        let pairs = [
            (
                KernelError::from(StoreError::new(ErrorCode::LowDisk, "low")),
                KernelError::from(LedgerError::LowDisk("low".into())),
                Retry::Safe,
            ),
            (
                KernelError::from(StoreError::new(ErrorCode::Locked, "locked")),
                KernelError::from(LedgerError::Locked),
                Retry::Safe,
            ),
            (
                KernelError::from(StoreError::new(ErrorCode::ReconcileRequired, "open")),
                KernelError::from(LedgerError::ReconcileRequired("open".into())),
                Retry::AfterReconcile,
            ),
            (
                KernelError::from(StoreError::new(ErrorCode::NotFound, "none")),
                KernelError::from(LedgerError::NotFound("none".into())),
                Retry::Never,
            ),
            (
                KernelError::from(StoreError::new(ErrorCode::FileClosed, "closed")),
                KernelError::from(LedgerError::FileClosed("closed")),
                Retry::Never,
            ),
        ];
        for (store, ledger, retry) in pairs {
            assert_eq!(store.code, ledger.code);
            assert_eq!(store.rpc, ledger.rpc, "{}", store.code);
            assert_eq!(
                (store.retry, ledger.retry),
                (retry, retry),
                "{}",
                store.code
            );
        }
    }
}
