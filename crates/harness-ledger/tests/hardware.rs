//! What a computer can do, as it was measured (plan Appendix J1): the newest profile and a bounded number of the ones before.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Home, START_MS, fresh, fresh_clocked, open_at};
use harness_ledger::hardware::{self, KEPT};
use harness_ledger::{Ledger, LedgerError};
use serde_json::{Value, json};

fn example(name: &str) -> Value {
    let path = format!(
        "{}/../../schemas/examples/ability/good/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let file: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut profile = file["value"].clone();
    profile["measured_utc"] = json!("2026-12-23T17:59:00.000Z");
    profile
}

fn refused(ledger: &Ledger, profile: &Value) -> (String, String) {
    let error = hardware::record(ledger, profile).unwrap_err();
    let path = match &error {
        LedgerError::ContractRule { path, .. } | LedgerError::Schema { path, .. } => path.clone(),
        other => panic!("{other:?}"),
    };
    assert!(
        hardware::newest(ledger).unwrap().is_none(),
        "nothing is kept"
    );
    (error.code().to_owned(), path)
}

#[test]
fn nothing_was_measured_until_somebody_measures() {
    let (_home, ledger) = fresh();
    assert_eq!(hardware::newest(&ledger).unwrap(), None);
}

#[test]
fn the_newest_profile_comes_back_as_it_was_given_with_its_greek_reasons() {
    let (home, ledger) = fresh();
    let small = example("profile-small-linux-greek");
    hardware::record(&ledger, &small).unwrap();
    let newest = hardware::newest(&ledger).unwrap().unwrap();
    assert_eq!(newest.profile, small);
    assert_eq!(newest.recorded_at, "2026-12-23T18:00:00.000Z");
    assert_eq!(newest.age_seconds(START_MS), Some(60));
    hardware::record(&ledger, &example("profile-large-mac")).unwrap();
    drop(ledger);
    let again = open_at(&home.ledger_path());
    let newest = hardware::newest(&again).unwrap().unwrap();
    assert_eq!(newest.profile, example("profile-large-mac"));
}

#[test]
fn only_a_bounded_number_is_kept_and_the_oldest_go_first() {
    let (home, ledger, clock) = fresh_clocked();
    let mut profile = example("profile-large-mac");
    let all = KEPT + 3;
    for number in 1..=all {
        clock.advance(1_000);
        profile["limits"]["runs"] = json!(number);
        let kept = hardware::record(&ledger, &profile).unwrap().kept;
        assert_eq!(kept, number.min(KEPT));
    }
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let mut rows = raw
        .prepare("SELECT json_extract(profile_json, '$.limits.runs') FROM hardware_profiles ORDER BY profile_number")
        .unwrap();
    let runs: Vec<u32> = rows
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(runs, (4..=all).collect::<Vec<u32>>());
}

#[test]
fn a_profile_that_does_not_explain_itself_is_refused() {
    let (_home, ledger) = fresh();
    type Change = fn(&mut Value);
    let cases: [(&str, Change, &str, &str); 8] = [
        (
            "a name of the computer",
            |p| p["machine"]["host_name"] = json!("studio"),
            "ERR_SCHEMA_UNKNOWN_FIELD",
            "/machine/host_name",
        ),
        (
            "zero runs",
            |p| p["limits"]["runs"] = json!(0),
            "ERR_SCHEMA_RANGE",
            "/limits/runs",
        ),
        (
            "the same reading twice",
            |p| p["readings"][1]["reading_id"] = json!("cpu_one_core"),
            "ERR_CONTRACT_RULE",
            "/readings/1/reading_id",
        ),
        (
            "null without a reason",
            |p| {
                p["readings"][1]["value"] = Value::Null;
                p["readings"][1]["spread"] = Value::Null;
            },
            "ERR_CONTRACT_RULE",
            "/readings/1",
        ),
        (
            "a spread of nothing",
            |p| p["readings"][1]["value"] = Value::Null,
            "ERR_CONTRACT_RULE",
            "/readings/1/spread",
        ),
        (
            "a limit without a reason",
            |p| {
                p["reasons"].as_array_mut().unwrap().remove(0);
            },
            "ERR_CONTRACT_RULE",
            "/limits/sandboxes",
        ),
        (
            "a reason from nowhere",
            |p| p["reasons"][0]["reading_id"] = json!("moon_phase"),
            "ERR_CONTRACT_RULE",
            "/reasons/0/reading_id",
        ),
        (
            "measured tomorrow",
            |p| p["measured_utc"] = json!("2026-12-24T18:00:00Z"),
            "ERR_CONTRACT_RULE",
            "/measured_utc",
        ),
    ];
    for (name, change, code, path) in cases {
        let mut profile = example("profile-large-mac");
        change(&mut profile);
        assert_eq!(
            refused(&ledger, &profile),
            (code.to_owned(), path.to_owned()),
            "{name}"
        );
    }
}

/// A clock that is a little ahead is no reason to lose a measurement, and its age is never below zero. But when the clock was wrong and
/// went back, nobody knows the age, and "new" would be wrong for as long as it was ahead.
#[test]
fn a_measurement_of_a_minute_from_now_is_new_and_one_of_next_year_has_no_age() {
    let (_home, ledger) = fresh();
    let mut profile = example("profile-large-mac");
    profile["measured_utc"] = json!("2026-12-23T18:01:00Z");
    hardware::record(&ledger, &profile).unwrap();
    let newest = hardware::newest(&ledger).unwrap().unwrap();
    assert_eq!(newest.age_seconds(START_MS), Some(0));
    let earliest = START_MS - 4 * 60 * 1000;
    assert_eq!(newest.age_seconds(earliest), Some(0));
    assert_eq!(newest.age_seconds(earliest - 1), None);
}

/// One bit of a text is enough: it is no JSON then, no text at all, or no time.
#[test]
fn a_damaged_row_is_an_error_and_not_a_missing_measurement() {
    for damage in [
        "profile_json = '{\"format\":1}'",
        "profile_json = substr(profile_json, 2)",
        "profile_json = CAST(X'7BFF7D' AS TEXT)",
        "profile_json = X'7B7D'",
        "measured_utc = '2026-12-23 yesterday'",
    ] {
        let (home, ledger) = fresh();
        hardware::record(&ledger, &example("profile-large-mac")).unwrap();
        let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
        raw.execute(&format!("UPDATE hardware_profiles SET {damage}"), [])
            .unwrap();
        let error = hardware::newest(&ledger).unwrap_err();
        assert_eq!(error.code(), "ERR_LEDGER_CORRUPT", "{damage}: {error}");
    }
}

/// A home from before this migration keeps what it has, and nothing was measured there.
#[test]
fn an_older_home_opens_and_has_no_measurement() {
    let home = Home::new();
    std::fs::create_dir_all(home.state_dir()).unwrap();
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    raw.execute_batch(
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY CHECK (version >= 1), name TEXT NOT NULL,
             sha256 TEXT NOT NULL CHECK (length(sha256) = 64), applied_utc TEXT NOT NULL);",
    )
    .unwrap();
    let before = harness_ledger::MIGRATIONS
        .iter()
        .take_while(|step| step.name != "hardware");
    for step in before {
        raw.execute_batch(step.sql).unwrap();
        raw.execute(
            "INSERT INTO schema_migrations VALUES (?1, ?2, ?3, '2026-12-23T18:00:00.000Z')",
            rusqlite::params![step.version, step.name, common::hash_of(step.sql)],
        )
        .unwrap();
    }
    drop(raw);
    let ledger = open_at(&home.ledger_path());
    assert_eq!(hardware::newest(&ledger).unwrap(), None);
    hardware::record(&ledger, &example("profile-large-mac")).unwrap();
}
