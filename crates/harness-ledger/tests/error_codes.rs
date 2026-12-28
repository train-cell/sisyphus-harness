//! Every error code of the ledger is a row of the decision table of the kernel (decision 0002, "Error codes"),
//! in the JSON-RPC family that `LedgerError::rpc_code` gives it. The test reads the table from the document.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

use harness_ledger::LedgerError;
use std::path::Path;

/// One representative of every variant. The match below has no wildcard, so a new variant fails to compile
/// until it is listed here and in the table.
fn every_variant() -> Vec<LedgerError> {
    vec![
        LedgerError::CommandConflict,
        LedgerError::StaleLease,
        LedgerError::WorkerAlive,
        LedgerError::InvalidTransition {
            from: "queued".into(),
            to: "accepted".into(),
        },
        LedgerError::StaleBase,
        LedgerError::ApprovalExpired,
        LedgerError::NotFound("run".into()),
        LedgerError::BudgetExhausted("tokens".into()),
        LedgerError::LowDisk("free bytes".into()),
        LedgerError::Locked,
        LedgerError::ApprovalRequired("approval".into()),
        LedgerError::ReconcileRequired("effect".into()),
        LedgerError::ContractRule {
            path: "/goal".into(),
            message: "empty".into(),
        },
        LedgerError::SchemaTooNew { found: 3, known: 1 },
        LedgerError::Corrupt("index".into()),
        LedgerError::Schema {
            code: "ERR_SCHEMA_RANGE",
            path: "/caps".into(),
            message: "too big".into(),
        },
        LedgerError::Refused {
            code: "ERR_PRICE_UNKNOWN",
            rpc: -32004,
            message: "no limit stands in for the price".into(),
        },
        LedgerError::FileClosed("closed"),
        LedgerError::Internal("a bug".into()),
    ]
}

#[allow(dead_code)]
fn listed(error: &LedgerError) -> bool {
    match error {
        LedgerError::CommandConflict
        | LedgerError::StaleLease
        | LedgerError::WorkerAlive
        | LedgerError::InvalidTransition { .. }
        | LedgerError::StaleBase
        | LedgerError::ApprovalExpired
        | LedgerError::NotFound(_)
        | LedgerError::BudgetExhausted(_)
        | LedgerError::LowDisk(_)
        | LedgerError::Locked
        | LedgerError::ApprovalRequired(_)
        | LedgerError::ReconcileRequired(_)
        | LedgerError::NeedsReview
        | LedgerError::ContractRule { .. }
        | LedgerError::SchemaTooNew { .. }
        | LedgerError::Corrupt(_)
        | LedgerError::Schema { .. }
        | LedgerError::Refused { .. }
        | LedgerError::FileClosed(_)
        | LedgerError::Internal(_) => true,
    }
}

struct Row {
    families: Vec<i32>,
    codes: Vec<String>,
}

/// The rows of the table whose first column is a JSON-RPC code. A code written with `…` stands for a family.
fn table_rows(markdown: &str) -> Vec<Row> {
    markdown
        .lines()
        .filter(|line| line.starts_with("| -32"))
        .map(|line| {
            let cells: Vec<&str> = line.split('|').collect();
            let families = cells[1]
                .split(',')
                .map(|number| number.trim().parse().unwrap())
                .collect();
            let codes = cells[3]
                .split('`')
                .skip(1)
                .step_by(2)
                .map(str::to_owned)
                .collect();
            Row { families, codes }
        })
        .collect()
}

fn names(code: &str, listed: &str) -> bool {
    listed == code || (listed.ends_with('…') && code.starts_with(listed.trim_end_matches('…')))
}

#[test]
fn every_error_code_of_the_enum_is_a_row_of_the_decision_table_in_its_family() {
    let document =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/decisions/0002-kernel.md");
    let rows = table_rows(&std::fs::read_to_string(&document).unwrap());
    assert!(rows.len() >= 5, "the table of decision 0002 was read");
    for error in every_variant() {
        let code = error.code();
        let family = error.rpc_code();
        let found = rows.iter().any(|row| {
            row.families.contains(&family) && row.codes.iter().any(|listed| names(code, listed))
        });
        assert!(
            found,
            "{code} is not in the table of decision 0002 with family {family}"
        );
    }
}
