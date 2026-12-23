//! Opening the ledger: a fresh home, a missing or damaged file, an older version, a newer version, a
//! changed migration record and restore from a backup.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Home, fresh, open_at};
use rusqlite::Connection;
use std::path::{Path, PathBuf};

/// Makes a file that is a valid SQLite database with no tables: the version-0 fixture.
/// The newest schema version of this build.
fn newest() -> i64 {
    harness_ledger::MIGRATIONS
        .last()
        .map_or(1, |migration| migration.version)
}

fn version_zero_fixture(path: &Path) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let connection = Connection::open(path).unwrap();
    connection
        .execute("CREATE TABLE scratch (x INTEGER)", [])
        .unwrap();
    connection.execute("DROP TABLE scratch", []).unwrap();
}

/// Removes the ledger file and its WAL files, as a copy of the folder would not have them.
fn remove_ledger_files(path: &Path) {
    for suffix in ["", "-wal", "-shm"] {
        let name = format!("{}{suffix}", path.display());
        let _ = std::fs::remove_file(name);
    }
}

fn backups(home: &Home) -> Vec<PathBuf> {
    let folder = home.state_dir().join("backups");
    let mut found: Vec<PathBuf> = std::fs::read_dir(folder)
        .map(|entries| entries.map(|entry| entry.unwrap().path()).collect())
        .unwrap_or_default();
    found.sort();
    found
}

#[test]
fn a_fresh_home_gets_the_file_the_marker_and_the_pragmas() {
    let (home, ledger) = fresh();
    assert!(home.ledger_path().is_file());
    assert!(home.state_dir().join("created").is_file());
    let settings = ledger.settings().unwrap();
    assert_eq!(settings.journal_mode, "wal");
    assert!(settings.foreign_keys);
    assert_eq!(settings.busy_timeout_ms, 5000);
    assert!(settings.synchronous_full);
    assert_eq!(ledger.schema_version().unwrap(), newest());
    assert!(backups(&home).is_empty(), "a new file has nothing to copy");
}

#[test]
fn reopening_a_new_home_takes_no_copy() {
    let home = Home::new();
    drop(open_at(&home.ledger_path()));
    drop(open_at(&home.ledger_path()));
    assert_eq!(backups(&home).len(), 0);
    assert!(home.state_dir().join("created").is_file());
}

#[test]
fn a_missing_file_is_not_replaced_when_the_marker_exists() {
    let (home, ledger) = fresh();
    drop(ledger);
    remove_ledger_files(&home.ledger_path());
    let error = harness_ledger::Ledger::open(
        &home.ledger_path(),
        std::sync::Arc::new(harness_ledger::FixedClock::new(common::START_MS)),
        std::sync::Arc::new(harness_ledger::FixedIds::new()),
    )
    .err()
    .expect("a missing ledger must be refused");
    assert_eq!(error.code(), "ERR_LEDGER_CORRUPT");
    assert!(
        !home.ledger_path().exists(),
        "no empty replacement was created"
    );
}

#[test]
fn an_empty_file_with_the_marker_is_damage_not_a_new_ledger() {
    let (home, ledger) = fresh();
    drop(ledger);
    remove_ledger_files(&home.ledger_path());
    std::fs::write(home.ledger_path(), b"").unwrap();
    let error = harness_ledger::Ledger::open(
        &home.ledger_path(),
        std::sync::Arc::new(harness_ledger::FixedClock::new(common::START_MS)),
        std::sync::Arc::new(harness_ledger::FixedIds::new()),
    )
    .err()
    .expect("an empty ledger with a marker must be refused");
    assert_eq!(error.code(), "ERR_LEDGER_CORRUPT");
    assert_eq!(std::fs::metadata(home.ledger_path()).unwrap().len(), 0);
}

#[test]
fn a_damaged_file_is_refused_and_its_bytes_are_kept() {
    let home = Home::new();
    std::fs::create_dir_all(home.state_dir()).unwrap();
    std::fs::write(home.state_dir().join("created"), b"created\n").unwrap();
    let garbage: Vec<u8> = (0..8192u32).map(|n| (n * 31 % 251) as u8).collect();
    std::fs::write(home.ledger_path(), &garbage).unwrap();
    let error = harness_ledger::Ledger::open(
        &home.ledger_path(),
        std::sync::Arc::new(harness_ledger::FixedClock::new(common::START_MS)),
        std::sync::Arc::new(harness_ledger::FixedIds::new()),
    )
    .err()
    .expect("a damaged file must be refused");
    assert_eq!(error.code(), "ERR_LEDGER_CORRUPT");
    assert_eq!(std::fs::read(home.ledger_path()).unwrap(), garbage);
}

#[test]
fn a_version_zero_file_is_copied_first_and_then_brought_to_the_newest_version() {
    let home = Home::new();
    version_zero_fixture(&home.ledger_path());
    let ledger = open_at(&home.ledger_path());
    assert_eq!(ledger.schema_version().unwrap(), newest());
    let copies = backups(&home);
    assert_eq!(copies.len(), 1, "one copy before the change");
    let copy = Connection::open(&copies[0]).unwrap();
    let tables: i64 = copy
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(tables, 0, "the copy is still version 0");
}

#[test]
fn reopening_an_upgraded_file_changes_nothing_and_takes_no_copy() {
    let home = Home::new();
    version_zero_fixture(&home.ledger_path());
    drop(open_at(&home.ledger_path()));
    assert_eq!(backups(&home).len(), 1);
    let again = open_at(&home.ledger_path());
    assert_eq!(again.schema_version().unwrap(), newest());
    assert_eq!(backups(&home).len(), 1);
}

#[test]
fn a_newer_schema_is_refused_and_the_file_is_not_changed() {
    let (home, ledger) = fresh();
    drop(ledger);
    let raw = Connection::open(home.ledger_path()).unwrap();
    raw.execute(
        "INSERT INTO schema_migrations (version, name, sha256, applied_utc)
         VALUES (?1, 'from_the_future', ?2, 'now')",
        rusqlite::params![newest() + 1, "a".repeat(64)],
    )
    .unwrap();
    drop(raw);
    let error = harness_ledger::Ledger::open(
        &home.ledger_path(),
        std::sync::Arc::new(harness_ledger::FixedClock::new(common::START_MS)),
        std::sync::Arc::new(harness_ledger::FixedIds::new()),
    )
    .err()
    .expect("a newer schema must be refused");
    assert_eq!(error.code(), "ERR_SCHEMA_TOO_NEW");
    assert_eq!(
        error,
        harness_ledger::LedgerError::SchemaTooNew {
            found: newest() + 1,
            known: newest(),
        }
    );
}

#[test]
fn a_changed_migration_record_is_damage() {
    let (home, ledger) = fresh();
    drop(ledger);
    let raw = Connection::open(home.ledger_path()).unwrap();
    raw.execute(
        "UPDATE schema_migrations SET sha256 = ?1",
        [&"b".repeat(64)],
    )
    .unwrap();
    drop(raw);
    let error = harness_ledger::Ledger::open(
        &home.ledger_path(),
        std::sync::Arc::new(harness_ledger::FixedClock::new(common::START_MS)),
        std::sync::Arc::new(harness_ledger::FixedIds::new()),
    )
    .err()
    .expect("a changed migration must be refused");
    assert_eq!(error.code(), "ERR_LEDGER_CORRUPT");
}

#[test]
fn restore_from_a_copy_brings_the_ledger_back_with_its_data() {
    let (home, ledger) = fresh();
    drop(ledger);
    // A copy taken the way the runner takes one before a change: VACUUM INTO, in state/backups.
    let raw = Connection::open(home.ledger_path()).unwrap();
    raw.execute(
        "INSERT INTO sessions (session_id, surface, mode, model_profile, status, created_at, updated_at)
         VALUES ('keep-me', 'tui', 'ask', 'profile', 'active', 'now', 'now')",
        [],
    )
    .unwrap();
    std::fs::create_dir_all(home.state_dir().join("backups")).unwrap();
    let copy = home
        .state_dir()
        .join("backups")
        .join("ledger-v1-copy.sqlite");
    raw.execute("VACUUM INTO ?1", [copy.to_str().unwrap()])
        .unwrap();
    drop(raw);
    // The ledger is damaged. The marker stays, so the damaged file is refused and never replaced.
    remove_ledger_files(&home.ledger_path());
    std::fs::write(home.ledger_path(), b"damaged").unwrap();
    let refused = harness_ledger::Ledger::open(
        &home.ledger_path(),
        std::sync::Arc::new(harness_ledger::FixedClock::new(common::START_MS)),
        std::sync::Arc::new(harness_ledger::FixedIds::new()),
    );
    assert_eq!(
        refused.err().map(|error| error.code()),
        Some("ERR_LEDGER_CORRUPT")
    );
    // Restore: the copy takes the place of the damaged file, and the ledger opens with its data.
    std::fs::copy(&copy, home.ledger_path()).unwrap();
    let restored = open_at(&home.ledger_path());
    assert_eq!(restored.schema_version().unwrap(), newest());
    let session: String = Connection::open(home.ledger_path())
        .unwrap()
        .query_row("SELECT session_id FROM sessions", [], |row| row.get(0))
        .unwrap();
    assert_eq!(session, "keep-me");
}
