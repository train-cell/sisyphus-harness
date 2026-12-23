//! Opening the ledger: the marker, the pragmas, the integrity check, the migrations and the recovery
//! after a crash (decision 0002, "Durable changes" and "Fault points").

use crate::clock::Clock;
use crate::error::{LedgerError, Result};
use crate::ids::IdSource;
use crate::ledger::Ledger;
use crate::migrate::{self, Migration};
use rusqlite::Connection;
use std::io::Write as _;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// The file that says the ledger was created here. Its presence means a missing ledger file is damage.
pub const MARKER: &str = "created";

/// How long a writer waits for another one before it reports `ERR_LOCKED`.
const BUSY_TIMEOUT: Duration = Duration::from_millis(5000);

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
    let marker_present = marker
        .try_exists()
        .map_err(|error| LedgerError::Internal(format!("cannot read the marker: {error}")))?;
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
    configure(&connection)?;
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
    let ledger = Ledger::from_parts(connection, path.to_path_buf(), clock, ids);
    recover(&ledger)?;
    Ok(ledger)
}

/// The pragmas of decision 0002: WAL, foreign keys, a busy timeout and full synchronous writes.
fn configure(connection: &Connection) -> Result<()> {
    connection.busy_timeout(BUSY_TIMEOUT)?;
    let mode: String =
        connection.pragma_update_and_check(None, "journal_mode", "WAL", |row| row.get(0))?;
    if !mode.eq_ignore_ascii_case("wal") {
        return Err(LedgerError::Internal(format!("journal mode is {mode}")));
    }
    connection.pragma_update(None, "foreign_keys", "ON")?;
    connection.pragma_update(None, "synchronous", "FULL")?;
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

/// Open effects belong to a process that has died: they become `unknown`, and their runs wait for
/// reconciliation. A crash never repeats an effect that may have happened.
fn recover(ledger: &Ledger) -> Result<()> {
    let open_effects: i64 = ledger.read(|connection| {
        Ok(connection.query_row(
            "SELECT count(*) FROM effects WHERE state IN ('prepared', 'dispatched')",
            [],
            |row| row.get(0),
        )?)
    })?;
    if open_effects == 0 {
        return Ok(());
    }
    let now = ledger.now();
    ledger.write(|transaction| {
        transaction.execute(
            "UPDATE runs SET state = 'reconciling', state_reason = 'recovery_after_restart', updated_at = ?1
             WHERE state NOT IN ('succeeded', 'failed', 'cancelled', 'budget_exhausted')
               AND run_id IN (SELECT run_id FROM effects WHERE state IN ('prepared', 'dispatched'))",
            [&now],
        )?;
        transaction.execute(
            "UPDATE effects SET state = 'unknown', updated_at = ?1 WHERE state IN ('prepared', 'dispatched')",
            [&now],
        )?;
        Ok(())
    })
}
