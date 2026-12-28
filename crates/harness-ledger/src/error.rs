//! One error type with a stable code for each case (decision 0002, "Socket protocol").
//!
//! The codes are the `data.code` values of the kernel answers, and each code's JSON-RPC family is the row
//! of the error table in decision 0002 ("Error codes") that lists it. A test reads that table
//! (`tests/error_codes.rs`), so a code or a family cannot drift from the decision unnoticed.

use harness_protocol::error::ContractError;
use thiserror::Error;

/// Every failure that the ledger returns.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum LedgerError {
    /// The same command key came with other content.
    #[error("the command key was used with other content")]
    CommandConflict,
    /// An attempt of this command was stopped where no known state explains it. A person reviews it first.
    #[error("the command needs a review before it can be repeated")]
    NeedsReview,
    /// A worker with an older lease epoch tried to write.
    #[error("the lease of this run has moved on")]
    StaleLease,
    /// The worker that holds the lease of the run still lives, so nobody else may take or close the run.
    #[error("the worker of this run is alive")]
    WorkerAlive,
    /// The state table does not allow this change.
    #[error("nothing goes from {from} to {to}")]
    InvalidTransition { from: String, to: String },
    /// The base revision of an approval changed after it was given.
    #[error("the base of the approval changed; a new review is needed")]
    StaleBase,
    /// The approval passed its expiry time.
    #[error("the approval has expired")]
    ApprovalExpired,
    /// A record that a caller named does not exist, or it belongs to another project.
    #[error("{0} was not found")]
    NotFound(String),
    /// A reservation would pass a limit of the run or of one of its parents.
    #[error("the budget limit would be passed: {0}")]
    BudgetExhausted(String),
    /// Free space is below the reserve, or the disk is full.
    #[error("free disk space is too low: {0}")]
    LowDisk(String),
    /// Another writer held the database for longer than the busy timeout.
    #[error("the ledger is locked by another writer")]
    Locked,
    /// A person has to decide first.
    #[error("a person must approve first: {0}")]
    ApprovalRequired(String),
    /// Effects of the run are not yet confirmed or reconciled.
    #[error("effects must be reconciled first: {0}")]
    ReconcileRequired(String),
    /// A rule between fields of one record does not hold.
    #[error("{path}: {message}")]
    ContractRule { path: String, message: String },
    /// The file has a migration that this build does not know.
    #[error(
        "the ledger has migration {found}, which this build does not know (its newest is {known})"
    )]
    SchemaTooNew { found: i64, known: i64 },
    /// The file is damaged or has been changed outside the ledger.
    #[error("the ledger is damaged: {0}")]
    Corrupt(String),
    /// A value does not match its contract.
    #[error("{code}: {message}")]
    Schema {
        code: &'static str,
        path: String,
        message: String,
    },
    /// A rule of the caller, asked inside the transaction, refused the write. The caller names the code and its family.
    #[error("{message}")]
    Refused {
        code: &'static str,
        rpc: i32,
        message: String,
    },
    /// The system does not let this program write or open the file. Nothing was written, and a person can open it again.
    #[error("{0}")]
    FileClosed(&'static str),
    /// Something unexpected in the database or the process.
    #[error("internal ledger error: {0}")]
    Internal(String),
}

const NOT_WRITTEN: &str = "the ledger cannot be written: state/ledger.sqlite or its folder is closed for this program, or the disk only reads";
/// The library gives this answer also for other reasons, such as too many open files, so the words say where to look.
pub(crate) const NOT_OPENED: &str = "the ledger cannot be opened: look whether state/ledger.sqlite and its folder are open for this program";

/// Result of every ledger function.
pub type Result<T> = std::result::Result<T, LedgerError>;

impl LedgerError {
    /// The stable code, for example `ERR_COMMAND_CONFLICT`.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self {
            Self::CommandConflict => "ERR_COMMAND_CONFLICT",
            Self::NeedsReview => "ERR_NEEDS_REVIEW",
            Self::StaleLease => "ERR_STALE_LEASE",
            Self::WorkerAlive => "ERR_WORKER_ALIVE",
            Self::InvalidTransition { .. } => "ERR_INVALID_TRANSITION",
            Self::StaleBase => "ERR_STALE_BASE",
            Self::ApprovalExpired => "ERR_APPROVAL_EXPIRED",
            Self::NotFound(_) => "ERR_NOT_FOUND",
            Self::BudgetExhausted(_) => "ERR_BUDGET_EXHAUSTED",
            Self::LowDisk(_) => "ERR_LOW_DISK",
            Self::Locked => "ERR_LOCKED",
            Self::ApprovalRequired(_) => "ERR_APPROVAL_REQUIRED",
            Self::ReconcileRequired(_) => "ERR_RECONCILE_REQUIRED",
            Self::ContractRule { .. } => "ERR_CONTRACT_RULE",
            Self::SchemaTooNew { .. } => "ERR_SCHEMA_TOO_NEW",
            Self::Corrupt(_) => "ERR_LEDGER_CORRUPT",
            Self::FileClosed(_) => "ERR_FILE_CLOSED",
            Self::Schema { code, .. } | Self::Refused { code, .. } => code,
            Self::Internal(_) => "ERR_INTERNAL",
        }
    }

    /// The JSON-RPC number of the family that the code belongs to (decision 0002).
    #[must_use]
    pub const fn rpc_code(&self) -> i32 {
        match self {
            Self::CommandConflict
            | Self::StaleLease
            | Self::WorkerAlive
            | Self::InvalidTransition { .. }
            | Self::StaleBase => -32002,
            Self::NotFound(_) => -32003,
            Self::BudgetExhausted(_) | Self::LowDisk(_) | Self::Locked => -32004,
            Self::ApprovalRequired(_)
            | Self::ApprovalExpired
            | Self::ReconcileRequired(_)
            | Self::NeedsReview
            | Self::SchemaTooNew { .. }
            | Self::Corrupt(_)
            | Self::FileClosed(_) => -32005,
            Self::ContractRule { .. } | Self::Schema { .. } => -32602,
            Self::Refused { rpc, .. } => *rpc,
            Self::Internal(_) => -32603,
        }
    }
}

/// True when a stored record does not read, or a record that belongs to it is not there. Nothing is wrong with the ledger as a whole then,
/// so whoever takes something back goes on with the columns that do read.
#[must_use]
pub const fn is_unreadable(error: &LedgerError) -> bool {
    matches!(
        error,
        LedgerError::Corrupt(_)
            | LedgerError::NotFound(_)
            | LedgerError::Schema { .. }
            | LedgerError::ContractRule { .. }
    )
}

impl From<ContractError> for LedgerError {
    fn from(error: ContractError) -> Self {
        Self::Schema {
            code: error.code.as_str(),
            path: error.path,
            message: error.message,
        }
    }
}

impl From<rusqlite::Error> for LedgerError {
    fn from(error: rusqlite::Error) -> Self {
        match &error {
            rusqlite::Error::SqliteFailure(failure, message) => match failure.code {
                rusqlite::ErrorCode::DiskFull => Self::LowDisk(error.to_string()),
                rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked => {
                    Self::Locked
                }
                rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase => {
                    Self::Corrupt(error.to_string())
                }
                rusqlite::ErrorCode::ReadOnly => Self::FileClosed(NOT_WRITTEN),
                rusqlite::ErrorCode::PermissionDenied | rusqlite::ErrorCode::CannotOpen => {
                    Self::FileClosed(NOT_OPENED)
                }
                rusqlite::ErrorCode::ConstraintViolation => {
                    constraint_refusal(message.as_deref().unwrap_or_default())
                }
                _ => Self::Internal(error.to_string()),
            },
            // The table takes a value of any kind into a column, so only a change from outside of the ledger leaves a wrong one there.
            rusqlite::Error::InvalidColumnType(..)
            | rusqlite::Error::FromSqlConversionFailure(..)
            | rusqlite::Error::IntegralValueOutOfRange(..)
            | rusqlite::Error::Utf8Error(..) => Self::Corrupt(error.to_string()),
            _ => Self::Internal(error.to_string()),
        }
    }
}

/// The refusal of a value by a constraint of a ledger table. The caller gets the field's name and a plain reason.
/// The SQL text of the constraint is dropped, because it names the table and its values (decision 0002). A
/// foreign key names no column, so its path is the root.
fn constraint_refusal(message: &str) -> LedgerError {
    let (field, reason) = if let Some(rest) = message.strip_prefix("NOT NULL constraint failed: ") {
        (column_of(rest), "a required value is missing")
    } else if let Some(rest) = message.strip_prefix("UNIQUE constraint failed: ") {
        (column_of(rest), "a record with this value already exists")
    } else if let Some(rest) = message.strip_prefix("CHECK constraint failed: ") {
        (
            first_column_in(rest),
            "the value is not one the ledger accepts",
        )
    } else if message.starts_with("FOREIGN KEY") {
        (None, "a record that this one refers to does not exist")
    } else {
        (None, "the ledger refuses this value")
    };
    LedgerError::ContractRule {
        path: format!("/{}", field.unwrap_or_default()),
        message: reason.into(),
    }
}

/// The column of the first `table.column` named in a UNIQUE or NOT NULL message.
fn column_of(named: &str) -> Option<String> {
    let first = named.split(',').next()?.trim();
    let column = first.rsplit('.').next()?;
    is_identifier(column).then(|| column.to_owned())
}

/// The first column that a CHECK expression names. Keywords and function names are skipped, so that
/// `length(summary) <= 500` names `summary`.
fn first_column_in(expression: &str) -> Option<String> {
    const WORDS: [&str; 12] = [
        "NOT", "AND", "OR", "IS", "NULL", "IN", "LIKE", "GLOB", "BETWEEN", "CASE", "TRUE", "FALSE",
    ];
    let mut rest = expression;
    while let Some(start) = rest.find(|c: char| c.is_ascii_alphabetic() || c == '_') {
        let tail = &rest[start..];
        let end = tail
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .unwrap_or(tail.len());
        let word = &tail[..end];
        let after = tail[end..].trim_start();
        if !WORDS.contains(&word.to_ascii_uppercase().as_str()) && !after.starts_with('(') {
            return Some(word.to_owned());
        }
        rest = &tail[end..];
    }
    None
}

fn is_identifier(text: &str) -> bool {
    !text.is_empty() && text.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The refusal of a table names the member and a plain reason, never the text of the constraint.
    #[test]
    fn a_constraint_of_a_table_is_refused_by_the_name_of_its_column() {
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON; CREATE TABLE a (id TEXT PRIMARY KEY);
                 CREATE TABLE b (name TEXT NOT NULL UNIQUE CHECK (length(name) <= 3),
                                 state TEXT CHECK (NOT state LIKE '%x'), a_id TEXT REFERENCES a(id));
                 INSERT INTO b (name) VALUES ('one');",
            )
            .unwrap();
        for (sql, at, reason) in [
            ("INSERT INTO b (name) VALUES ('long')", "/name", "accepts"),
            ("INSERT INTO b (name) VALUES ('one')", "/name", "exists"),
            ("INSERT INTO b (state) VALUES ('ok')", "/name", "missing"),
            (
                "INSERT INTO b (name, state) VALUES ('a', 'x')",
                "/state",
                "accepts",
            ),
            (
                "INSERT INTO b (name, a_id) VALUES ('a', 'no')",
                "/",
                "refers",
            ),
        ] {
            match LedgerError::from(connection.execute(sql, []).unwrap_err()) {
                LedgerError::ContractRule { path, message } => {
                    assert_eq!(path, at, "{sql}");
                    assert!(message.contains(reason), "{message}");
                    assert!(!message.contains("constraint"), "{message}");
                }
                other => panic!("{sql}: {other}"),
            }
        }
    }

    #[test]
    fn every_case_has_a_stable_code_and_a_rpc_family() {
        let cases = [
            (LedgerError::CommandConflict, "ERR_COMMAND_CONFLICT", -32002),
            (LedgerError::NeedsReview, "ERR_NEEDS_REVIEW", -32005),
            (LedgerError::StaleLease, "ERR_STALE_LEASE", -32002),
            (LedgerError::WorkerAlive, "ERR_WORKER_ALIVE", -32002),
            (
                LedgerError::InvalidTransition {
                    from: "running".into(),
                    to: "accepted".into(),
                },
                "ERR_INVALID_TRANSITION",
                -32002,
            ),
            (LedgerError::StaleBase, "ERR_STALE_BASE", -32002),
            (LedgerError::ApprovalExpired, "ERR_APPROVAL_EXPIRED", -32005),
            (LedgerError::NotFound("run".into()), "ERR_NOT_FOUND", -32003),
            (LedgerError::LowDisk("full".into()), "ERR_LOW_DISK", -32004),
            (LedgerError::Locked, "ERR_LOCKED", -32004),
            (
                LedgerError::ApprovalRequired("a".into()),
                "ERR_APPROVAL_REQUIRED",
                -32005,
            ),
            (
                LedgerError::Corrupt("x".into()),
                "ERR_LEDGER_CORRUPT",
                -32005,
            ),
            (
                LedgerError::SchemaTooNew { found: 3, known: 1 },
                "ERR_SCHEMA_TOO_NEW",
                -32005,
            ),
        ];
        for (error, code, rpc) in cases {
            assert_eq!(error.code(), code);
            assert_eq!(error.rpc_code(), rpc);
        }
    }

    #[test]
    fn a_contract_error_keeps_its_protocol_code() {
        let error = ContractError::new(
            harness_protocol::error::Code::SchemaRange,
            "/limit",
            "too large",
        );
        let mapped = LedgerError::from(error);
        assert_eq!(mapped.code(), "ERR_SCHEMA_RANGE");
        assert_eq!(mapped.rpc_code(), -32602);
    }

    #[test]
    fn sqlite_full_disk_and_busy_map_to_their_codes() {
        let full = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_FULL),
            None,
        );
        assert_eq!(LedgerError::from(full).code(), "ERR_LOW_DISK");
        let busy = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY),
            None,
        );
        assert_eq!(LedgerError::from(busy).code(), "ERR_LOCKED");
    }
}
