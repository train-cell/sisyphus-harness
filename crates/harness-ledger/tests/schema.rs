//! The schema of Appendix A: every table, column and index of the plan exists, and the CHECK constraints
//! refuse values that the plan does not list.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Home, fresh};
use rusqlite::Connection;
use std::collections::BTreeMap;

/// A second connection to the ledger file, set up the way the ledger sets its own.
fn raw(home: &Home) -> Connection {
    let connection = Connection::open(home.ledger_path()).unwrap();
    connection
        .pragma_update(None, "foreign_keys", "ON")
        .unwrap();
    connection
}

/// The SQL block of Appendix A in docs/PLAN.md.
fn plan_sql() -> String {
    let plan = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../docs/PLAN.md"))
        .expect("docs/PLAN.md is in the repository");
    let start = plan.find("## Appendix A").expect("Appendix A heading");
    let rest = &plan[start..];
    let end = rest.find("### Retention").expect("end of Appendix A");
    let section = &rest[..end];
    let open = section.find("```sql\n").expect("SQL block") + "```sql\n".len();
    let close = section[open..].find("\n```").expect("end of SQL block");
    section[open..open + close].to_owned()
}

/// Tables with their columns, and the index names, read from the SQL text of the plan.
fn plan_shape(sql: &str) -> (BTreeMap<String, Vec<String>>, Vec<String>) {
    let mut tables = BTreeMap::new();
    let mut indexes = Vec::new();
    let mut lines = sql.lines();
    while let Some(line) = lines.next() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("CREATE INDEX ") {
            indexes.push(rest.split_whitespace().next().unwrap().to_owned());
        }
        let name = trimmed
            .strip_prefix("CREATE TABLE ")
            .map(|rest| rest.split_whitespace().next().unwrap().to_owned())
            .or_else(|| {
                trimmed
                    .strip_prefix("CREATE VIRTUAL TABLE ")
                    .map(|rest| rest.split_whitespace().next().unwrap().to_owned())
            });
        let Some(name) = name else { continue };
        let mut columns = Vec::new();
        for body in lines.by_ref() {
            let body = body.trim();
            if body.starts_with(");") {
                break;
            }
            let first = body.split_whitespace().next().unwrap_or("");
            let constraint = ["PRIMARY", "UNIQUE", "FOREIGN", "CHECK", "--", ""]
                .iter()
                .any(|word| first.starts_with(word));
            if !constraint
                && first
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c == '_' || c.is_ascii_digit())
            {
                columns.push(first.to_owned());
            }
        }
        tables.insert(name, columns);
    }
    (tables, indexes)
}

#[test]
fn every_table_column_and_index_of_the_plan_exists() {
    let sql = plan_sql();
    let (tables, indexes) = plan_shape(&sql);
    // Appendix A declares 35 tables and 4 indexes; the parser must see all of them.
    assert_eq!(tables.len(), 35);
    assert_eq!(indexes.len(), 4);
    assert!(indexes.contains(&"idx_otel_trace".to_owned()));
    let (home, _ledger) = fresh();
    let connection = raw(&home);
    {
        {
            for (table, columns) in tables
                .iter()
                .filter(|(table, _)| !REPLACED_TABLES.contains(&table.as_str()))
            {
                let mut statement = connection
                    .prepare(&format!("PRAGMA table_info({table})"))
                    .unwrap();
                let found: Vec<String> = statement
                    .query_map([], |row| row.get::<_, String>(1))
                    .unwrap()
                    .collect::<rusqlite::Result<_>>()
                    .unwrap();
                assert!(!found.is_empty(), "table {table} does not exist");
                for column in columns {
                    assert!(found.contains(column), "{table}.{column} is missing");
                }
            }
            for index in &indexes {
                let count: i64 = connection
                    .query_row(
                        "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                        [index],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(count, 1, "index {index} is missing");
            }
        }
    }
}

#[test]
fn the_schema_loads_with_foreign_keys_on_and_refuses_an_orphan() {
    let (home, ledger) = fresh();
    assert!(ledger.settings().unwrap().foreign_keys);
    let orphan = raw(&home).execute(
        "INSERT INTO stream_events (session_id, run_id, run_seq, ts_utc, event_type, payload_json)
         VALUES ('s', 'no-such-run', 1, 'now', 'status', '{}')",
        [],
    );
    assert!(orphan.is_err(), "a stream event must name an existing run");
}

#[test]
fn check_constraints_refuse_values_the_plan_does_not_list() {
    let (home, _ledger) = fresh();
    let result = raw(&home).execute(
        "INSERT INTO sessions (session_id, surface, mode, model_profile, status, created_at, updated_at)
         VALUES ('s1', 'carrier-pigeon', 'ask', 'p', 'active', 'now', 'now')",
        [],
    );
    assert!(result.is_err());
}

#[test]
fn greek_text_is_stored_as_written() {
    let (home, _ledger) = fresh();
    let text = "Γειά σου κόσμε — ελληνικά";
    let connection = raw(&home);
    connection
        .execute(
            "INSERT INTO sessions (session_id, surface, mode, model_profile, status, created_at, updated_at)
             VALUES ('s1', 'tui', 'ask', ?1, 'active', 'now', 'now')",
            [text],
        )
        .unwrap();
    let stored: String = connection
        .query_row("SELECT model_profile FROM sessions", [], |row| row.get(0))
        .unwrap();
    assert_eq!(stored, text);
}

/// The tables that the ledger adds beyond Appendix A, each with its decision. Decision 0002 ("Blobs and projects")
/// adds `blob_access`, because one content can be stored by several projects and Appendix A has one row per content.
/// Decision D12 adds `otel_span_days`, the daily totals of old spans, which Appendix A would put in `telemetry_events`.
/// The tables beyond Appendix A: `blob_access` and `otel_span_days` (decision 0002), and `commands`, the command log of
/// every write with a command ID (decision 0002, "Repeats"). M1.2 adds the four tables of `docs/decisions/guards.md`.
const EXTRA_TABLES: [&str; 33] = [
    "ability_exams",
    "ability_lowered",
    "ability_receipts",
    "ability_runs",
    "ability_seeds",
    "approval_mark",
    "approval_tries",
    "blob_access",
    "brake_releases",
    "change_ends",
    "commands",
    "conformance_receipts",
    "critic_questions",
    "drift_checks",
    "economy_pauses",
    "flag_uses",
    "gate_decisions",
    "good_states",
    "hardware_profiles",
    "jobs",
    "memory_decisions",
    "observed_runs",
    "otel_span_days",
    "restores",
    "rollouts",
    "run_origins",
    "sealed_approvals",
    "session_versions",
    "shadow_choices",
    "token_pairs",
    "trials",
    "undos",
    "wished_trials",
];

/// The Appendix A table that the ledger does not create: `run_commands` is run-only, and the command log replaces it
/// for every write, runs included (decision 0002, "Repeats").
const REPLACED_TABLES: [&str; 1] = ["run_commands"];

#[test]
fn the_only_tables_beyond_appendix_a_are_decided_ones() {
    let sql = plan_sql();
    let (tables, _) = plan_shape(&sql);
    let (home, _ledger) = fresh();
    let connection = raw(&home);
    let mut statement = connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .unwrap();
    let names: Vec<String> = statement
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    // FTS5 keeps its own shadow tables; they belong to the virtual tables of the plan.
    let shadow = |name: &str| {
        (name.starts_with("memory_fts_") || name.starts_with("session_fts_"))
            && !tables.contains_key(name)
    };
    let mut extra: Vec<String> = names
        .iter()
        .filter(|name| {
            !tables.contains_key(name.as_str())
                && !shadow(name)
                && name.as_str() != "schema_migrations"
        })
        .cloned()
        .collect();
    extra.sort();
    assert_eq!(
        extra,
        EXTRA_TABLES.map(str::to_owned).to_vec(),
        "decision 0002 is the only reason for an extra table"
    );
}

#[test]
fn the_daily_span_totals_have_the_columns_and_key_of_decision_d12() {
    let (home, _ledger) = fresh();
    let connection = raw(&home);
    let columns: Vec<String> = connection
        .prepare("SELECT name FROM pragma_table_info('otel_span_days') ORDER BY cid")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(
        columns,
        ["day", "name", "status_code", "spans", "total_ms", "max_ms"]
    );
    let key: Vec<String> = connection
        .prepare("SELECT name FROM pragma_table_info('otel_span_days') WHERE pk > 0 ORDER BY pk")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(key, ["day", "name", "status_code"]);
}
