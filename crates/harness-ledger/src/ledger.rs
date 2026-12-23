//! The ledger handle. One writing connection sits behind a mutex, so every change is one transaction
//! in a fixed order. Readers use the same connection, under the same lock.

use crate::clock::{Clock, utc_text};
use crate::error::{LedgerError, Result};
use crate::fault;
use crate::ids::IdSource;
use rusqlite::{Connection, Transaction, TransactionBehavior};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// Free space that the ledger keeps for receipts when nothing else is set: 64 MiB.
pub const DEFAULT_MIN_FREE_BYTES: u64 = 64 * 1024 * 1024;

/// Which free space a write may use. The reserve (`set_min_free_bytes`) is kept for what has already begun.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Space {
    /// A new change. On low disk it is refused before it starts.
    Normal,
    /// The end of something that has begun, or a cleanup: a receipt, the outcome of an effect, the recovery of a
    /// start, a removal. It may use the reserve, so recovery stays available on low disk (plan, "Storage limits").
    Reserve,
}

/// The settings of the writing connection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    /// `wal` for the ledger.
    pub journal_mode: String,
    /// True when foreign keys are enforced.
    pub foreign_keys: bool,
    /// How long a writer waits for another one, in milliseconds.
    pub busy_timeout_ms: i64,
    /// True for `synchronous=FULL`.
    pub synchronous_full: bool,
    /// The page quota, `PRAGMA max_page_count`.
    pub page_quota: i64,
}

/// The ledger: the only owner of `state/ledger.sqlite` (decision 0002).
pub struct Ledger {
    connection: Mutex<Connection>,
    path: PathBuf,
    clock: Arc<dyn Clock>,
    ids: Arc<dyn IdSource>,
    min_free_bytes: AtomicU64,
}

impl Ledger {
    /// Assembled by `open`. The connection has its pragmas and its schema already.
    pub(crate) fn from_parts(
        connection: Connection,
        path: PathBuf,
        clock: Arc<dyn Clock>,
        ids: Arc<dyn IdSource>,
    ) -> Self {
        Self {
            connection: Mutex::new(connection),
            path,
            clock,
            ids,
            min_free_bytes: AtomicU64::new(DEFAULT_MIN_FREE_BYTES),
        }
    }

    /// The path of the database file.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The current UTC time in the stored form.
    #[must_use]
    pub fn now(&self) -> String {
        utc_text(self.clock.now_ms())
    }

    /// The current UTC time in milliseconds.
    #[must_use]
    pub fn now_ms(&self) -> i64 {
        self.clock.now_ms()
    }

    /// A new record ID with the given prefix.
    #[must_use]
    pub fn new_id(&self, prefix: &str) -> String {
        self.ids.next_id(prefix)
    }

    /// Sets the free space that must remain on the disk. Below it, diagnostics are dropped and new runs
    /// are refused, so that a receipt can always be stored.
    pub fn set_min_free_bytes(&self, bytes: u64) {
        self.min_free_bytes.store(bytes, Ordering::SeqCst);
    }

    /// Sets the largest number of pages the database may have (`PRAGMA max_page_count`). A write that
    /// would grow past it fails with `ERR_LOW_DISK`, and nothing of that write is kept.
    pub fn set_page_quota(&self, pages: u32) -> Result<()> {
        let connection = self.lock();
        connection.pragma_update(None, "max_page_count", pages)?;
        Ok(())
    }

    /// Bytes available to unprivileged users on the disk that holds the database.
    pub fn free_bytes(&self) -> Result<u64> {
        let folder = self.path.parent().unwrap_or_else(|| Path::new("."));
        crate::disk::available_bytes(folder)
    }

    /// True when free space is below the reserve.
    pub fn disk_is_low(&self) -> Result<bool> {
        let reserve = self.min_free_bytes.load(Ordering::SeqCst);
        Ok(self.free_bytes()? < reserve)
    }

    /// Runs `work` in one write transaction. The commit happens only when `work` returns `Ok`; any
    /// error rolls everything back. Fault points sit just before and just after the commit. On low disk the
    /// write is refused; `write_with` and `Space::Reserve` are for what may still be written then.
    pub fn write<T>(&self, work: impl FnOnce(&Transaction<'_>) -> Result<T>) -> Result<T> {
        self.write_with(Space::Normal, work)
    }

    /// `write`, with the space that it may use.
    pub fn write_with<T>(
        &self,
        space: Space,
        work: impl FnOnce(&Transaction<'_>) -> Result<T>,
    ) -> Result<T> {
        // Low disk: diagnostics are shed before this point; every other new change is refused here, so that
        // no receipt is produced for a commit that cannot be kept.
        if space == Space::Normal && self.disk_is_low()? {
            return Err(LedgerError::LowDisk(
                "free disk space is below the ledger's minimum".into(),
            ));
        }
        let mut connection = self.lock();
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let value = work(&transaction)?;
        fault::point("ledger.tx.before_commit");
        transaction.commit()?;
        fault::point("ledger.tx.after_commit");
        Ok(value)
    }

    /// Runs `read` on the connection. Reads never change anything.
    pub(crate) fn read<T>(&self, read: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let connection = self.lock();
        read(&connection)
    }

    /// The settings of the writing connection, as SQLite reports them. `doctor` shows them.
    pub fn settings(&self) -> Result<Settings> {
        self.read(|connection| {
            let journal_mode: String =
                connection.pragma_query_value(None, "journal_mode", |row| row.get(0))?;
            let foreign_keys: i64 =
                connection.pragma_query_value(None, "foreign_keys", |row| row.get(0))?;
            let busy_timeout_ms: i64 =
                connection.pragma_query_value(None, "busy_timeout", |row| row.get(0))?;
            let synchronous: i64 =
                connection.pragma_query_value(None, "synchronous", |row| row.get(0))?;
            let page_quota: i64 =
                connection.pragma_query_value(None, "max_page_count", |row| row.get(0))?;
            Ok(Settings {
                journal_mode,
                foreign_keys: foreign_keys == 1,
                busy_timeout_ms,
                synchronous_full: synchronous == 2,
                page_quota,
            })
        })
    }

    /// The version of the newest migration that the file has recorded.
    pub fn schema_version(&self) -> Result<i64> {
        self.read(|connection| {
            Ok(connection.query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |row| row.get(0),
            )?)
        })
    }

    /// The connection. A panic in the work of another caller does not take the ledger from everybody else: its
    /// transaction was rolled back when the panic dropped it, so the connection is as it was before.
    fn lock(&self) -> MutexGuard<'_, Connection> {
        self.connection
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::Ledger;
    use crate::clock::FixedClock;
    use crate::ids::FixedIds;
    use std::sync::Arc;

    const INSERT: &str =
        "INSERT INTO sessions (session_id, surface, mode, model_profile, status, created_at,
        updated_at) VALUES ('s1', 'tui', 'ask', 'p', 'active', 'now', 'now')";

    fn fresh() -> (tempfile::TempDir, Ledger) {
        let folder = tempfile::tempdir().unwrap();
        let ledger = Ledger::open(
            &folder.path().join("state").join("ledger.sqlite"),
            Arc::new(FixedClock::new(1_798_048_800_000)),
            Arc::new(FixedIds::new()),
        )
        .unwrap();
        (folder, ledger)
    }

    fn sessions(ledger: &Ledger) -> i64 {
        ledger
            .read(|conn| Ok(conn.query_row("SELECT count(*) FROM sessions", [], |row| row.get(0))?))
            .unwrap()
    }

    #[test]
    fn a_failed_write_leaves_no_row() {
        let (_folder, ledger) = fresh();
        let result: crate::error::Result<()> = ledger.write(|tx| {
            tx.execute(INSERT, [])?;
            Err(crate::error::LedgerError::Internal("stop".into()))
        });
        assert!(result.is_err());
        assert_eq!(sessions(&ledger), 0);
    }

    #[test]
    fn a_panic_in_one_write_leaves_no_row_and_the_ledger_goes_on() {
        let (_folder, ledger) = fresh();
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _: crate::error::Result<()> = ledger.write(|tx| {
                tx.execute(INSERT, [])?;
                panic!("a mistake in one handler");
            });
        }));
        assert!(panicked.is_err());
        assert_eq!(sessions(&ledger), 0);
        ledger.write(|tx| Ok(tx.execute(INSERT, [])?)).unwrap();
        assert_eq!(sessions(&ledger), 1);
    }
}
