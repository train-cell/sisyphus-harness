//! Opening the ledger: the marker, the pragmas, the integrity check, the migrations and the recovery
//! after a crash (decision 0002, "Durable changes" and "Fault points").

use crate::clock::Clock;
use crate::error::{LedgerError, NOT_OPENED, Result};
use crate::ids::IdSource;
use crate::ledger::{Ledger, Space};
use crate::migrate::{self, Migration};
use rusqlite::Connection;
use std::io::Write as _;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// The file that says the ledger was created here. Its presence means a missing ledger file is damage.
pub const MARKER: &str = "created";

/// How long a writer waits for another one before it reports `ERR_LOCKED`.
pub(crate) const BUSY_TIMEOUT: Duration = Duration::from_millis(5000);

impl Ledger {
    /// Opens or creates the ledger file at `path` (`state/ledger.sqlite`).
    ///
    /// A missing file is created only when `state/created` does not exist yet. A file that cannot be read
    /// or fails the integrity check is refused, and is never replaced by an empty one. Open effects of an
    /// earlier process become `unknown`, and their runs go to `reconciling`.
    pub fn open(path: &Path, clock: Arc<dyn Clock>, ids: Arc<dyn IdSource>) -> Result<Self> {
        open_with(path, clock, ids, migrate::MIGRATIONS)
    }
}

/// `open` with a given list of migrations. Tests use it to check the runner with more than one version.
pub(crate) fn open_with(
    path: &Path,
    clock: Arc<dyn Clock>,
    ids: Arc<dyn IdSource>,
    list: &[Migration],
) -> Result<Ledger> {
    let state_dir = path
        .parent()
        .ok_or_else(|| LedgerError::Internal("the ledger path has no folder".into()))?;
    migrate::create_private_dir(state_dir)?;
    let marker = state_dir.join(MARKER);
    let marker_present = marker.try_exists().map_err(|error| match error.kind() {
        std::io::ErrorKind::PermissionDenied => LedgerError::FileClosed(NOT_OPENED),
        _ => LedgerError::Internal(format!("cannot read the marker: {error}")),
    })?;
    let had_bytes = match std::fs::metadata(path) {
        Ok(metadata) if metadata.len() == 0 && marker_present => {
            return Err(LedgerError::Corrupt(
                "the ledger file is empty, but state/created exists".into(),
            ));
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && marker_present => {
            return Err(LedgerError::Corrupt(
                "the ledger file is missing, but state/created exists; it is not replaced".into(),
            ));
        }
        Ok(metadata) => metadata.len() > 0,
        Err(_) => false,
    };
    let mut connection = Connection::open(path)?;
    let asked = std::env::var(FULL_FLUSH).ok();
    let full_flush = waits_for_the_drive(cfg!(debug_assertions), asked.as_deref());
    configure(&connection, full_flush)?;
    integrity_check(&connection)?;
    migrate::run(
        &mut connection,
        &migrate::Request {
            state_dir,
            marker_present,
            had_bytes,
            now_ms: clock.now_ms(),
            list,
        },
    )?;
    if !marker_present {
        write_marker(&marker, clock.now_ms())?;
    }
    let ledger = Ledger::from_parts(connection, path.to_path_buf(), clock, ids, full_flush)?;
    recover(&ledger)?;
    Ok(ledger)
}

/// Asks a debug build for the full flush of a release build (decision 0002, "Loss of power").
const FULL_FLUSH: &str = "HARNESS_FULL_FLUSH";

/// Whether the commits of this process wait until the drive has written them. A release build always waits, whatever the
/// environment says. A debug build waits only when it is asked to: the tests kill programs and never cut the power, and
/// their thousands of commits would hold the drive for everything else on the machine.
fn waits_for_the_drive(debug_build: bool, asked: Option<&str>) -> bool {
    !debug_build || asked == Some("1")
}

/// The pragmas of decision 0002: WAL, foreign keys, a busy timeout and full synchronous writes. On macOS `fsync` does
/// not wait for the drive, so the full flush is on as well; `Ledger::write_with` turns it off for what may be lost (`Space`).
pub(crate) fn configure(connection: &Connection, full_flush: bool) -> Result<()> {
    connection.busy_timeout(BUSY_TIMEOUT)?;
    let mode: String =
        connection.pragma_update_and_check(None, "journal_mode", "WAL", |row| row.get(0))?;
    if !mode.eq_ignore_ascii_case("wal") {
        return Err(LedgerError::Internal(format!("journal mode is {mode}")));
    }
    connection.pragma_update(None, "foreign_keys", "ON")?;
    connection.pragma_update(None, "synchronous", "FULL")?;
    connection.pragma_update(None, "fullfsync", full_flush)?;
    connection.pragma_update(None, "checkpoint_fullfsync", full_flush)?;
    // What is deleted is written over, so a forgotten note is not left behind in a page that nobody uses.
    connection.pragma_update_and_check(None, "secure_delete", "ON", |_| Ok(()))?;
    let foreign_keys: i64 =
        connection.pragma_query_value(None, "foreign_keys", |row| row.get(0))?;
    if foreign_keys != 1 {
        return Err(LedgerError::Internal("foreign keys are not on".into()));
    }
    Ok(())
}

/// The database must pass SQLite's own full check before anything else touches it.
fn integrity_check(connection: &Connection) -> Result<()> {
    let mut statement = connection.prepare("PRAGMA integrity_check")?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if rows.len() == 1 && rows[0] == "ok" {
        return Ok(());
    }
    let first: Vec<&str> = rows.iter().take(3).map(String::as_str).collect();
    Err(LedgerError::Corrupt(format!(
        "integrity check failed: {}",
        first.join("; ")
    )))
}

/// Writes `state/created` through a temporary file, so the marker is never half written.
fn write_marker(marker: &Path, now_ms: i64) -> Result<()> {
    let temporary = marker.with_extension("tmp");
    let text = format!("created {}\n", crate::clock::utc_text(now_ms));
    let mut file = std::fs::File::create(&temporary)
        .map_err(|error| LedgerError::Internal(format!("cannot write the marker: {error}")))?;
    file.write_all(text.as_bytes())
        .and_then(|()| file.sync_all())
        .map_err(|error| LedgerError::Internal(format!("cannot write the marker: {error}")))?;
    std::fs::rename(&temporary, marker)
        .map_err(|error| LedgerError::Internal(format!("cannot place the marker: {error}")))
}

/// What a process that has died left open. Its open effects become `unknown`, and their runs wait for reconciliation: a
/// crash never repeats an effect that may have happened. Its reservations become `uncertain`: nobody knows whether the
/// call was made, so the charge stays counted. This works on low disk too, because it uses the reserve.
///
/// Every run with such an effect gets a new lease epoch. A repeated submit gives the old worker a token of the epoch that it had,
/// and under that epoch its first "dispatched" is still kept for a repeat: it would act on an effect that is now unknown.
fn recover(ledger: &Ledger) -> Result<()> {
    // A read first, so that a start with nothing to recover commits nothing.
    let left_open: bool = ledger.read(|connection| {
        Ok(connection.query_row(
            "SELECT EXISTS (SELECT 1 FROM effects WHERE state IN ('prepared', 'dispatched'))
                 OR EXISTS (SELECT 1 FROM budget_entries WHERE kind = 'reserved')",
            [],
            |row| row.get(0),
        )?)
    })?;
    if !left_open {
        return Ok(());
    }
    let now = ledger.now();
    ledger.write_with(Space::Reserve, |transaction| {
        let runs: Vec<String> = transaction
            .prepare(
                "SELECT run_id FROM runs
                 WHERE state NOT IN ('succeeded', 'failed', 'cancelled', 'budget_exhausted', 'reconciling')
                   AND run_id IN (SELECT run_id FROM effects WHERE state IN ('prepared', 'dispatched'))
                 ORDER BY run_id",
            )?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        transaction.execute(
            "UPDATE runs SET lease_epoch = lease_epoch + 1
             WHERE run_id IN (SELECT run_id FROM effects WHERE state IN ('prepared', 'dispatched'))",
            [],
        )?;
        transaction.execute(
            "UPDATE effects SET state = 'unknown', updated_at = ?1 WHERE state IN ('prepared', 'dispatched')",
            [&now],
        )?;
        for run_id in &runs {
            transaction.execute(
                "UPDATE runs SET state = 'reconciling', state_reason = 'recovery_after_restart', updated_at = ?2
                 WHERE run_id = ?1",
                [run_id, &now],
            )?;
            crate::runs::insert_state_event(transaction, run_id, None, &now)?;
        }
        crate::budget::abandon_reservations(transaction, None)
    })
}

#[cfg(test)]
mod tests {
    use crate::clock::FixedClock;
    use crate::ids::FixedIds;
    use crate::{Ledger, effects};
    use harness_protocol::contracts_generated::run_generated::EffectState;
    use std::sync::Arc;

    /// Nothing in the environment can take the full flush from the build that people use.
    #[test]
    fn a_release_build_always_waits_for_the_drive_and_a_debug_build_when_asked() {
        for asked in [None, Some("0"), Some("1"), Some("")] {
            assert!(super::waits_for_the_drive(false, asked), "{asked:?}");
            assert_eq!(super::waits_for_the_drive(true, asked), asked == Some("1"));
        }
    }

    /// The reserve is 64 MiB at every start, so a test cannot open a ledger on low disk from outside: it runs the
    /// recovery of a start on an open ledger whose disk is low.
    #[test]
    fn the_recovery_of_a_start_works_on_low_disk() {
        let folder = tempfile::tempdir().unwrap();
        let ledger = Ledger::open(
            &folder.path().join("state").join("ledger.sqlite"),
            Arc::new(FixedClock::new(1_798_048_800_000)),
            Arc::new(FixedIds::new()),
        )
        .unwrap();
        ledger
            .write(|tx| {
                tx.execute_batch(
                    "INSERT INTO sessions (session_id, project_id, surface, mode, model_profile, status, created_at, updated_at)
                     VALUES ('s1', 'p1', 'tui', 'ask', 'p', 'active', 'now', 'now');",
                )?;
                Ok(())
            })
            .unwrap();
        let contract = harness_protocol::decode::decode(&serde_json::json!({
            "run_id": "r1", "session_id": "s1",
            "project": {"project_id": "p1", "root": "/Users/example/project", "display_name": "One"},
            "base_revision": null, "contract_revision": 1, "goal": "Διόρθωσε",
            "acceptance_checks": [{"check_id": "tests", "kind": "command", "description": "a check",
                                   "target": "cargo test", "required": true}],
            "mode": "ask", "editable_scope": ["."], "tool_classes": ["read"],
            "privacy": {"local_only": true, "allowed_providers": []}, "caps": {}
        }))
        .unwrap();
        crate::runs::submit(
            &ledger,
            crate::runs::SubmitRun {
                key: crate::runs::CommandKey {
                    principal: "owner".into(),
                    command_id: "c1".into(),
                },
                contract,
                parent_run_id: None,
            },
        )
        .unwrap();
        let effect = effects::prepare(
            &ledger,
            "r1",
            0,
            &effects::NewEffect {
                kind: "file_write".into(),
                target: "a.txt".into(),
                before_sha256: None,
                after_sha256: None,
                approval_id: None,
            },
        )
        .unwrap();
        ledger.set_min_free_bytes(u64::MAX);
        super::recover(&ledger).expect("recovery stays available on low disk");
        assert_eq!(
            effects::get(&ledger, &effect.effect_id).unwrap().state,
            EffectState::Unknown
        );
    }
}
