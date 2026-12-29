//! Numbered migrations (decision 0002, "Durable changes", and Appendix A "Migration contract").
//!
//! A migration runs in one transaction. Before it runs on a file that holds data, the file is copied
//! to `state/backups/` with `VACUUM INTO`, after a free-space check. A file with a migration that this
//! build does not know is refused, and a file whose recorded migrations differ from this build is
//! damaged.

use crate::clock::utc_text;
use crate::disk;
use crate::error::{LedgerError, Result};
use crate::fault;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};

/// One numbered change of the schema.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Migration {
    /// Position, starting at 1. A later one is larger, and a number that was passed over is never used: a file that has a larger one already
    /// would be refused by the build that uses it.
    pub version: i64,
    /// Short name, stored with the version.
    pub name: &'static str,
    /// The SQL that the migration runs, as embedded in the build.
    pub sql: &'static str,
}

/// The migrations of this build, in order.
pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "initial",
        sql: include_str!("../schema/0001_initial.sql"),
    },
    Migration {
        version: 2,
        name: "guards",
        sql: include_str!("../schema/0002_guards.sql"),
    },
    Migration {
        version: 3,
        name: "owner_devices",
        sql: include_str!("../schema/0003_owner_devices.sql"),
    },
    Migration {
        version: 4,
        name: "memory",
        sql: include_str!("../schema/0004_memory.sql"),
    },
    Migration {
        version: 5,
        name: "organs",
        sql: include_str!("../schema/0005_organs.sql"),
    },
    Migration {
        version: 6,
        name: "cron",
        sql: include_str!("../schema/0006_cron.sql"),
    },
    Migration {
        version: 7,
        name: "interaction",
        sql: include_str!("../schema/0007_interaction.sql"),
    },
    Migration {
        version: 8,
        name: "hardware",
        sql: include_str!("../schema/0008_hardware.sql"),
    },
    Migration {
        version: 9,
        name: "ability",
        sql: include_str!("../schema/0009_ability.sql"),
    },
    Migration {
        version: 10,
        name: "routes",
        sql: include_str!("../schema/0010_routes.sql"),
    },
    Migration {
        version: 11,
        name: "takeovers",
        sql: include_str!("../schema/0011_takeovers.sql"),
    },
    Migration {
        version: 12,
        name: "observed",
        sql: include_str!("../schema/0012_observed.sql"),
    },
    Migration {
        version: 13,
        name: "proposals",
        sql: include_str!("../schema/0013_proposals.sql"),
    },
    Migration {
        version: 14,
        name: "exams",
        sql: include_str!("../schema/0014_exams.sql"),
    },
    Migration {
        version: 15,
        name: "gate",
        sql: include_str!("../schema/0015_gate.sql"),
    },
    Migration {
        version: 16,
        name: "rollout",
        sql: include_str!("../schema/0016_rollout.sql"),
    },
    Migration {
        version: 17,
        name: "economy",
        sql: include_str!("../schema/0017_economy.sql"),
    },
    Migration {
        version: 18,
        name: "uses",
        sql: include_str!("../schema/0018_uses.sql"),
    },
    Migration {
        version: 19,
        name: "conformance",
        sql: include_str!("../schema/0019_conformance.sql"),
    },
    Migration {
        version: 20,
        name: "jobs",
        sql: include_str!("../schema/0020_jobs.sql"),
    },
    Migration {
        version: 23,
        name: "cron_pause",
        sql: include_str!("../schema/0023_cron_pause.sql"),
    },
    Migration {
        version: 24,
        name: "token_pairs",
        sql: include_str!("../schema/0024_token_pairs.sql"),
    },
    Migration {
        version: 25,
        name: "state_before",
        sql: include_str!("../schema/0025_state_before.sql"),
    },
    Migration {
        version: 26,
        name: "key_names",
        sql: include_str!("../schema/0026_key_names.sql"),
    },
];

/// The record of the applied migrations. The runner creates it before any migration, in the same transaction.
const RECORD_TABLE: &str = "CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY CHECK (version >= 1),
  name TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  applied_utc TEXT NOT NULL
);";

/// Free space that a backup needs on top of the size of the database.
const BACKUP_RESERVE: u64 = 4 * 1024 * 1024;

/// What one run of the migrations did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    /// Version the file had before the run.
    pub from: i64,
    /// Version the file has now.
    pub to: i64,
    /// The copy taken before the change, when there was one.
    pub backup: Option<PathBuf>,
}

/// Everything the runner needs to know about the file and the folder around it.
pub struct Request<'a> {
    /// The `state/` folder: the backups go into `backups/` below it.
    pub state_dir: &'a Path,
    /// True when `state/created` exists, so the file was created by an earlier run.
    pub marker_present: bool,
    /// True when the file already held bytes before this run. A new, empty file has nothing to copy.
    pub had_bytes: bool,
    /// The time of the run, for the record and the backup name.
    pub now_ms: i64,
    /// The migrations of this build.
    pub list: &'a [Migration],
}

/// Brings the file up to the newest migration of `request.list`.
pub(crate) fn run(connection: &mut Connection, request: &Request<'_>) -> Result<Outcome> {
    let applied = applied_rows(connection)?;
    check_applied(&applied, request.list)?;
    let user_tables = user_table_count(connection)?;
    if applied.is_empty() && (user_tables > 0 || request.marker_present) {
        return Err(LedgerError::Corrupt(
            "the file has tables but no migration record, or state/created exists without a schema"
                .into(),
        ));
    }
    // The version and never the count: a number can be kept free for work that is not there yet.
    let from = applied.last().map_or(0, |(version, ..)| *version);
    let pending = &request.list[applied.len()..];
    if pending.is_empty() {
        return Ok(Outcome {
            from,
            to: from,
            backup: None,
        });
    }
    let backup = if request.had_bytes || user_tables > 0 {
        Some(take_backup(connection, request, from)?)
    } else {
        None
    };
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    transaction.execute_batch(RECORD_TABLE)?;
    for migration in pending {
        transaction.execute_batch(migration.sql)?;
        transaction.execute(
            "INSERT INTO schema_migrations (version, name, sha256, applied_utc) VALUES (?1, ?2, ?3, ?4)",
            params![
                migration.version,
                migration.name,
                sha256_hex(migration.sql),
                utc_text(request.now_ms)
            ],
        )?;
    }
    fault::point("ledger.migrate.before_commit");
    transaction.commit()?;
    let to = request
        .list
        .last()
        .map_or(from, |migration| migration.version);
    Ok(Outcome { from, to, backup })
}

/// The recorded migrations: version, name and digest. Empty when the file has no record table yet.
fn applied_rows(connection: &Connection) -> Result<Vec<(i64, String, String)>> {
    let has_table: i64 = connection.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
        [],
        |row| row.get(0),
    )?;
    if has_table == 0 {
        return Ok(Vec::new());
    }
    let mut statement = connection
        .prepare("SELECT version, name, sha256 FROM schema_migrations ORDER BY version")?;
    let rows = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Checks the recorded migrations against this build: each one must be known, in order and unchanged. The first difference says what the file is:
/// made by a build that knows more, or without something that this build puts before its newest.
fn check_applied(applied: &[(i64, String, String)], list: &[Migration]) -> Result<()> {
    let newest = list.last().map_or(0, |newest| newest.version);
    for (index, (version, name, digest)) in applied.iter().enumerate() {
        let known = list
            .get(index)
            .filter(|known| (known.version..=newest).contains(version));
        let Some(known) = known else {
            return Err(LedgerError::SchemaTooNew {
                found: *version,
                known: newest,
            });
        };
        if *version > known.version {
            // One of the two builds has a number that was kept free for the other.
            return Err(LedgerError::Corrupt(format!(
                "migration {version} is recorded out of order: the file lacks migration {}, which belongs before it in this build. Go on with \
                 the build that wrote it, or with a copy from state/backups",
                known.version
            )));
        }
        if name != known.name || *digest != sha256_hex(known.sql) {
            return Err(LedgerError::Corrupt(format!(
                "migration {version} differs from the one this build knows"
            )));
        }
    }
    Ok(())
}

/// Tables that hold data, not counting the migration record and SQLite's own tables.
fn user_table_count(connection: &Connection) -> Result<i64> {
    let count = connection
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table'
             AND name <> 'schema_migrations' AND name NOT LIKE 'sqlite_%'",
            [],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(0);
    Ok(count)
}

/// Copies the database to `backups/` with `VACUUM INTO`, after checking that the disk has room.
fn take_backup(connection: &Connection, request: &Request<'_>, from: i64) -> Result<PathBuf> {
    let folder = request.state_dir.join("backups");
    create_private_dir(&folder)?;
    let pages: i64 = connection.query_row("PRAGMA page_count", [], |row| row.get(0))?;
    let page_size: i64 = connection.query_row("PRAGMA page_size", [], |row| row.get(0))?;
    let needed = u64::try_from(pages.saturating_mul(page_size)).unwrap_or(0) + BACKUP_RESERVE;
    let free = disk::available_bytes(&folder)?;
    if free < needed {
        return Err(LedgerError::LowDisk(format!(
            "a backup needs {needed} bytes and {free} are free"
        )));
    }
    let suffix = rand::random::<u32>();
    let target = folder.join(format!(
        "ledger-v{from}-{}-{suffix:08x}.sqlite",
        request.now_ms
    ));
    let text = target
        .to_str()
        .ok_or_else(|| LedgerError::Internal("the backup path is not UTF-8".into()))?;
    connection.execute("VACUUM INTO ?1", [text])?;
    fault::point("ledger.migrate.after_backup");
    Ok(target)
}

/// Creates a folder that only its owner can enter.
pub(crate) fn create_private_dir(path: &Path) -> Result<()> {
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
        .map_err(|error| LedgerError::Internal(format!("cannot create a folder: {error}")))
}

/// SHA-256 of a text, in lower-case hexadecimal.
pub(crate) fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .fold(String::with_capacity(64), |mut out, byte| {
            let _ = write!(out, "{byte:02x}");
            out
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIRST: Migration = Migration {
        version: 1,
        name: "first",
        sql: "CREATE TABLE a (x INTEGER);",
    };
    const SECOND: Migration = Migration {
        version: 2,
        name: "second",
        sql: "CREATE TABLE b (y INTEGER);",
    };

    fn request<'a>(state: &'a Path, list: &'a [Migration], marker: bool) -> Request<'a> {
        Request {
            state_dir: state,
            marker_present: marker,
            had_bytes: marker,
            now_ms: 1_798_048_800_000,
            list,
        }
    }

    #[test]
    fn a_missing_record_table_is_version_zero_and_a_fresh_file_runs_all() {
        let state = tempfile::tempdir().unwrap();
        let mut connection = Connection::open_in_memory().unwrap();
        let list = [FIRST, SECOND];
        let outcome = run(&mut connection, &request(state.path(), &list, false)).unwrap();
        assert_eq!((outcome.from, outcome.to), (0, 2));
        assert_eq!(outcome.backup, None);
        assert_eq!(applied_rows(&connection).unwrap().len(), 2);
    }

    #[test]
    fn an_older_file_is_brought_up_and_a_copy_is_taken_first() {
        let state = tempfile::tempdir().unwrap();
        let folder = state.path().join("ledger.sqlite");
        let mut connection = Connection::open(&folder).unwrap();
        run(&mut connection, &request(state.path(), &[FIRST], false)).unwrap();
        connection
            .execute("INSERT INTO a (x) VALUES (7)", [])
            .unwrap();
        let outcome = run(
            &mut connection,
            &request(state.path(), &[FIRST, SECOND], true),
        )
        .unwrap();
        assert_eq!((outcome.from, outcome.to), (1, 2));
        let backup = outcome
            .backup
            .expect("a backup before a change of an existing file");
        let copy = Connection::open(&backup).unwrap();
        let count: i64 = copy
            .query_row("SELECT count(*) FROM a", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1, "the copy keeps the data from before the change");
    }

    #[test]
    fn a_file_with_tables_but_no_record_is_damaged() {
        let state = tempfile::tempdir().unwrap();
        let mut connection = Connection::open_in_memory().unwrap();
        connection
            .execute("CREATE TABLE stray (z INTEGER)", [])
            .unwrap();
        let error = run(&mut connection, &request(state.path(), &[FIRST], false)).unwrap_err();
        assert_eq!(error.code(), "ERR_LEDGER_CORRUPT");
    }

    #[test]
    fn a_marker_without_any_schema_is_damaged_not_empty() {
        let state = tempfile::tempdir().unwrap();
        let mut connection = Connection::open_in_memory().unwrap();
        let error = run(&mut connection, &request(state.path(), &[FIRST], true)).unwrap_err();
        assert_eq!(error.code(), "ERR_LEDGER_CORRUPT");
    }

    #[test]
    fn a_newer_schema_is_refused_with_its_version() {
        let state = tempfile::tempdir().unwrap();
        let mut connection = Connection::open_in_memory().unwrap();
        run(
            &mut connection,
            &request(state.path(), &[FIRST, SECOND], false),
        )
        .unwrap();
        let error = run(&mut connection, &request(state.path(), &[FIRST], true)).unwrap_err();
        assert_eq!(error.code(), "ERR_SCHEMA_TOO_NEW");
        assert_eq!(error, LedgerError::SchemaTooNew { found: 2, known: 1 });
    }

    #[test]
    fn a_number_that_is_not_used_yet_is_never_filled_by_counting() {
        let state = tempfile::tempdir().unwrap();
        let mut connection = Connection::open_in_memory().unwrap();
        let later = Migration {
            version: 4,
            ..SECOND
        };
        let list = [FIRST, later];
        run(&mut connection, &request(state.path(), &list, false)).unwrap();
        let again = run(&mut connection, &request(state.path(), &list, true)).unwrap();
        assert_eq!((again.from, again.to), (4, 4));
        connection
            .execute(
                "INSERT INTO schema_migrations (version, name, sha256, applied_utc) VALUES (5, 'later', ?1, 'now')",
                ["a".repeat(64)],
            )
            .unwrap();
        let error = run(&mut connection, &request(state.path(), &list, true)).unwrap_err();
        assert_eq!(error, LedgerError::SchemaTooNew { found: 5, known: 4 });
    }

    /// Two builds may leave different numbers free. A file of the one is refused by the other with a sentence that names the number, and it stays
    /// as it was, byte for byte and without a copy beside it.
    #[test]
    fn a_file_of_a_build_with_other_numbers_is_refused_by_name_and_stays_as_it_was() {
        let at = |version: i64| Migration { version, ..SECOND };
        let third = Migration {
            version: 3,
            name: "third",
            sql: "CREATE TABLE c (z INTEGER);",
        };
        let lacks = |known: i64| {
            LedgerError::Corrupt(format!(
                "migration 4 is recorded out of order: the file lacks migration {known}, which belongs before it in this build. Go on with \
                 the build that wrote it, or with a copy from state/backups"
            ))
        };
        let newer = |found: i64, known: i64| LedgerError::SchemaTooNew { found, known };
        for (file, build, said) in [
            // A number that was free is taken by a later program, before the newest of the file, and also when a newer one comes with it.
            (vec![FIRST, at(4)], vec![FIRST, third, at(4)], lacks(3)),
            (
                vec![FIRST, at(4)],
                vec![FIRST, third, at(4), at(5)],
                lacks(3),
            ),
            // The file has what this build does not know, although this build has a number that is as high or higher.
            (vec![FIRST, at(4)], vec![FIRST, at(5)], newer(4, 5)),
            (vec![FIRST, third, at(4)], vec![FIRST, at(4)], newer(3, 4)),
            (vec![FIRST, third], vec![FIRST, at(4)], newer(3, 4)),
            // An earlier build does not know the number at all, whatever else the file lacks: a newer ledger and no damage.
            (vec![FIRST, at(4)], vec![FIRST, third], newer(4, 3)),
            // The newest number of the build is told, and not the one that stands at this place.
            (vec![FIRST, at(4)], vec![FIRST, at(5), at(6)], newer(4, 6)),
        ] {
            let state = tempfile::tempdir().unwrap();
            let path = state.path().join("ledger.sqlite");
            let mut connection = Connection::open(&path).unwrap();
            run(&mut connection, &request(state.path(), &file, false)).unwrap();
            let before = std::fs::read(&path).unwrap();
            let refused = run(&mut connection, &request(state.path(), &build, true));
            assert_eq!(refused.unwrap_err(), said);
            assert_eq!(std::fs::read(&path).unwrap(), before);
            assert!(!state.path().join("backups").exists());
        }
    }

    #[test]
    fn a_changed_migration_text_is_damage() {
        let state = tempfile::tempdir().unwrap();
        let mut connection = Connection::open_in_memory().unwrap();
        run(&mut connection, &request(state.path(), &[FIRST], false)).unwrap();
        let changed = Migration {
            sql: "CREATE TABLE a (x TEXT);",
            ..FIRST
        };
        let error = run(&mut connection, &request(state.path(), &[changed], true)).unwrap_err();
        assert_eq!(error.code(), "ERR_LEDGER_CORRUPT");
    }

    #[test]
    fn a_failed_migration_changes_nothing_and_the_version_stays() {
        let state = tempfile::tempdir().unwrap();
        let mut connection = Connection::open_in_memory().unwrap();
        run(&mut connection, &request(state.path(), &[FIRST], false)).unwrap();
        let broken = Migration {
            version: 2,
            name: "broken",
            sql: "CREATE TABLE b (y INTEGER); THIS IS NOT SQL;",
        };
        let result = run(
            &mut connection,
            &request(state.path(), &[FIRST, broken], true),
        );
        assert!(result.is_err());
        let tables: i64 = connection
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE name = 'b'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(tables, 0, "the partial change was rolled back");
        assert_eq!(applied_rows(&connection).unwrap().len(), 1);
    }

    #[test]
    fn a_store_of_an_earlier_build_keeps_its_runs_and_their_charges() {
        for before in [7, 8, 9] {
            let state = tempfile::tempdir().unwrap();
            let mut connection = Connection::open(state.path().join("ledger.sqlite")).unwrap();
            connection
                .pragma_update(None, "foreign_keys", true)
                .unwrap();
            let old = &MIGRATIONS[..before];
            run(&mut connection, &request(state.path(), old, false)).unwrap();
            connection
                .execute_batch(
                    "INSERT INTO sessions (session_id, surface, mode, model_profile, status, created_at, updated_at)
                     VALUES ('s', 'tui', 'plan', 'm', 'active', 't', 't');
                     INSERT INTO runs (run_id, session_id, contract_json, state, created_at, updated_at)
                     VALUES ('r', 's', '{}', 'succeeded', 't', 't');
                     INSERT INTO budget_entries (entry_id, run_id, attempt, provider_id, day_utc, kind, tokens, cost_usd, created_at)
                     VALUES ('e1', 'r', 1, 'p', '2026-12-01', 'settled', 40, 0.5, 't'),
                            ('e2', 'r', 2, 'p', '2026-12-01', 'uncertain', 2, NULL, 't');",
                )
                .unwrap();
            let charges = |connection: &Connection| -> (i64, i64, i64, f64) {
                connection
                    .query_row(
                        "SELECT count(*), sum(tokens), count(cost_usd), sum(cost_usd) FROM budget_entries b
                         JOIN runs r ON r.run_id = b.run_id JOIN sessions s ON s.session_id = r.session_id",
                        [],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                    )
                    .unwrap()
            };
            let kept = (2, 42, 1, 0.5);

            // The newest step breaks off at its end, when it has already taken a table away and made it again.
            let mut broken = MIGRATIONS.to_vec();
            let text = format!("{} THIS IS NOT SQL;", broken[9].sql);
            broken[9].sql = Box::leak(text.into_boxed_str());
            assert!(run(&mut connection, &request(state.path(), &broken, true)).is_err());
            assert_eq!(applied_rows(&connection).unwrap().len(), before);
            assert!(
                connection
                    .prepare("SELECT turn FROM budget_entries")
                    .is_err()
            );
            assert_eq!(charges(&connection), kept);

            let list = &MIGRATIONS[..10];
            let outcome = run(&mut connection, &request(state.path(), list, true)).unwrap();
            assert_eq!(outcome.to, 10);
            assert_eq!(charges(&connection), kept);
            // Nobody has said to which turn an old attempt belongs, and it is not said to be the first one.
            let without: i64 = connection
                .query_row(
                    "SELECT count(*) FROM budget_entries WHERE turn IS NULL",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(without, 2);
        }
    }

    #[test]
    fn a_full_disk_during_a_migration_keeps_the_old_version() {
        let state = tempfile::tempdir().unwrap();
        let mut connection = Connection::open_in_memory().unwrap();
        run(&mut connection, &request(state.path(), &[FIRST], false)).unwrap();
        let pages: i64 = connection
            .query_row("PRAGMA page_count", [], |row| row.get(0))
            .unwrap();
        connection
            .pragma_update(None, "max_page_count", pages)
            .unwrap();
        let big = Migration {
            version: 2,
            name: "big",
            sql: "CREATE TABLE b (y INTEGER); CREATE TABLE c (z BLOB);
                  WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000)
                  INSERT INTO b SELECT randomblob(4000) FROM n;",
        };
        let error = run(&mut connection, &request(state.path(), &[FIRST, big], true)).unwrap_err();
        assert_eq!(error.code(), "ERR_LOW_DISK");
        assert_eq!(applied_rows(&connection).unwrap().len(), 1);
    }

    #[test]
    fn sha256_of_a_known_text_matches_the_standard_value() {
        assert_eq!(
            sha256_hex("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
