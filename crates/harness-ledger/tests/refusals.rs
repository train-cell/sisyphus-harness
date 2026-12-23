//! A value that a ledger table refuses is `ERR_CONTRACT_RULE` with the field's name. It is never an internal
//! error, and no SQL text reaches the caller (decision 0002). The errors here come from real SQLite tables.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use harness_ledger::LedgerError;
use rusqlite::Connection;

fn refused(connection: &Connection, sql: &str) -> LedgerError {
    LedgerError::from(connection.execute(sql, []).unwrap_err())
}

fn assert_contract_rule(error: &LedgerError, field: &str) {
    assert_eq!(error.code(), "ERR_CONTRACT_RULE", "{error:?}");
    match error {
        LedgerError::ContractRule { path, message } => {
            assert_eq!(path, &format!("/{field}"), "the field is named");
            for word in [
                "CHECK",
                "UNIQUE",
                "NOT NULL",
                "constraint",
                "INSERT",
                "SELECT",
                "(",
            ] {
                assert!(!message.contains(word), "no SQL text in {message:?}");
            }
        }
        other => panic!("not a contract rule: {other:?}"),
    }
}

#[test]
fn a_check_not_null_or_unique_violation_names_its_field_and_says_no_sql() {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .execute_batch(
            "CREATE TABLE arena (purpose TEXT NOT NULL CHECK (purpose IN ('baseline', 'candidate')),
                                 label TEXT NOT NULL UNIQUE);
             INSERT INTO arena (purpose, label) VALUES ('candidate', 'one');",
        )
        .unwrap();
    let check = refused(
        &connection,
        "INSERT INTO arena (purpose, label) VALUES ('validation', 'two')",
    );
    assert_contract_rule(&check, "purpose");
    let null = refused(
        &connection,
        "INSERT INTO arena (purpose, label) VALUES ('baseline', NULL)",
    );
    assert_contract_rule(&null, "label");
    let unique = refused(
        &connection,
        "INSERT INTO arena (purpose, label) VALUES ('baseline', 'one')",
    );
    assert_contract_rule(&unique, "label");
}

#[test]
fn a_foreign_key_violation_is_a_contract_rule_without_a_field() {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .pragma_update(None, "foreign_keys", true)
        .unwrap();
    connection
        .execute_batch(
            "CREATE TABLE parent (id TEXT PRIMARY KEY);
             CREATE TABLE child (parent_id TEXT NOT NULL REFERENCES parent(id));",
        )
        .unwrap();
    let error = refused(
        &connection,
        "INSERT INTO child (parent_id) VALUES ('missing')",
    );
    assert_eq!(error.code(), "ERR_CONTRACT_RULE", "{error:?}");
    assert!(
        matches!(error, LedgerError::ContractRule { ref path, .. } if path == "/"),
        "{error:?}"
    );
}
