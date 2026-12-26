//! The ledger handle. One writing connection sits behind a mutex, so every change is one transaction
//! in a fixed order. Reads have a connection of their own that cannot write: a commit waits for the drive, and a
//! permission check must not wait with it (decision 0002, "Loss of power").

use crate::clock::{Clock, utc_text};
use crate::error::{LedgerError, Result};
use crate::evolution::look::Steps;
use crate::fault;
use crate::ids::IdSource;
use crate::open::BUSY_TIMEOUT;
use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior};
use std::collections::BTreeSet;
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
    /// A diagnostic: a token frame, telemetry, a span. The same space as `Normal`, but its commit does not wait until the
    /// drive has written it: a loss of power may take the last ones (decision 0002, "Loss of power").
    Diagnostic,
    /// What has happened in a run, when it gives no right, uses up no limit and does nothing outside of the record. The same space as
    /// `Normal`. Its commit does not wait for the drive either: the next one that waits takes it along, and nothing acts before that.
    Told,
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
    /// For reads only. It stands first because the connection that closes last tidies the write-ahead log, and this one
    /// cannot write.
    reader: Mutex<Connection>,
    connection: Mutex<Connection>,
    path: PathBuf,
    clock: Arc<dyn Clock>,
    ids: Arc<dyn IdSource>,
    min_free_bytes: AtomicU64,
    /// Whether a commit waits for the drive, but for those of `Diagnostic` and `Told`: always in a release build.
    full_flush: bool,
    /// The switches of a live version that this program works on now, by their row in the journal. It is gone with the program, so a row that
    /// is open and not in here was cut off, and nobody goes on with it.
    switching: Mutex<BTreeSet<String>>,
    /// What the runs of the sessions in a canary have said, for the next look at them.
    steps: Mutex<Steps>,
}

impl Ledger {
    /// Assembled by `open`. The connection has its pragmas and its schema already.
    pub(crate) fn from_parts(
        connection: Connection,
        path: PathBuf,
        clock: Arc<dyn Clock>,
        ids: Arc<dyn IdSource>,
        full_flush: bool,
    ) -> Result<Self> {
        let reader = Connection::open_with_flags(
            &path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        reader.busy_timeout(BUSY_TIMEOUT)?;
        Ok(Self {
            reader: Mutex::new(reader),
            connection: Mutex::new(connection),
            path,
            clock,
            ids,
            min_free_bytes: AtomicU64::new(DEFAULT_MIN_FREE_BYTES),
            full_flush,
            switching: Mutex::default(),
            steps: Mutex::default(),
        })
    }

    /// The path of the database file.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Whether the last write waited for the drive, for the tests of what each kind of write does.
    #[cfg(test)]
    pub(crate) fn has_waited(&self) -> bool {
        let flag: i64 = self
            .lock()
            .pragma_query_value(None, "fullfsync", |row| row.get(0))
            .unwrap();
        flag == 1
    }

    /// As a release build has it.
    #[cfg(test)]
    pub(crate) fn wait_like_a_release(&mut self) {
        self.full_flush = true;
    }

    /// True when a commit waits until the drive has written it (decision 0002, "Loss of power").
    pub(crate) const fn waits_for_the_drive(&self) -> bool {
        self.full_flush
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
        if space != Space::Reserve && self.disk_is_low()? {
            return Err(LedgerError::LowDisk(
                "free disk space is below the ledger's minimum".into(),
            ));
        }
        let mut connection = self.lock();
        // Set for each write, so that no early end of another one can leave it off.
        let flush = self.full_flush && !matches!(space, Space::Diagnostic | Space::Told);
        set_flush(&connection, flush)?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let value = work(&transaction)?;
        fault::point("ledger.tx.before_commit");
        transaction.commit()?;
        fault::point("ledger.tx.after_commit");
        Ok(value)
    }

    /// Moves every commit from the write-ahead file into the database and empties that file, which still holds pages as they were
    /// before the last changes. Returns false when a reader was in the way; the next call, or the next start, does it then.
    pub fn empty_write_ahead_file(&self) -> Result<bool> {
        let busy: i64 = self
            .lock()
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))?;
        Ok(busy == 0)
    }

    /// Runs `read` in one transaction of the reading connection, so all its statements see the same commit: the last one
    /// before the first statement. Reads never change anything.
    pub fn read<T>(&self, read: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let mut connection = self.reader.lock().unwrap_or_else(PoisonError::into_inner);
        let snapshot = connection.transaction()?;
        read(&snapshot)
    }

    /// The settings of the writing connection, as SQLite reports them. `doctor` shows them.
    pub fn settings(&self) -> Result<Settings> {
        let connection = self.lock();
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

    /// The rows of the journal that this program works on now.
    pub(crate) fn switching(&self) -> MutexGuard<'_, BTreeSet<String>> {
        self.switching
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Only for a transaction that writes no event: an event that is rolled back would stay in here.
    pub(crate) fn steps(&self) -> MutexGuard<'_, Steps> {
        self.steps.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The connection. A panic in the work of another caller does not take the ledger from everybody else: its
    /// transaction was rolled back when the panic dropped it, so the connection is as it was before.
    fn lock(&self) -> MutexGuard<'_, Connection> {
        self.connection
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

/// Whether the next commit waits for the drive. SQLite takes this only outside of a transaction. Inside of one the setting reads as if it were
/// good, and the commit does what the one before it did (`setAllPagerFlags`).
fn set_flush(connection: &Connection, flush: bool) -> Result<()> {
    if !connection.is_autocommit() {
        return Err(LedgerError::Internal(
            "whether a commit waits is set before its transaction".into(),
        ));
    }
    connection.pragma_update(None, "fullfsync", flush)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Ledger, Space, set_flush};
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

    /// `synchronous=FULL` ends with `fsync`, which on macOS does not wait for the drive. Authority, budgets and effects
    /// need the full flush; so does every checkpoint, because it protects the whole file. A diagnostic and an event that only tells
    /// something go without it.
    #[test]
    fn a_write_waits_for_the_drive_unless_it_only_tells_something() {
        let (_folder, mut ledger) = fresh();
        // As a release build has it.
        ledger.full_flush = true;
        crate::open::configure(&ledger.lock(), true).unwrap();
        let flags = |space| {
            ledger
                .write_with(space, |tx| {
                    let flag = |name| tx.pragma_query_value(None, name, |row| row.get::<_, i64>(0));
                    Ok((flag("fullfsync")?, flag("checkpoint_fullfsync")?))
                })
                .unwrap()
        };
        assert_eq!(flags(Space::Normal), (1, 1));
        assert_eq!(flags(Space::Diagnostic), (0, 1));
        assert_eq!(flags(Space::Told), (0, 1));
        assert_eq!(flags(Space::Reserve), (1, 1));
        ledger.set_min_free_bytes(u64::MAX);
        for space in [Space::Diagnostic, Space::Told] {
            let refused = ledger.write_with(space, |_| Ok(()));
            assert_eq!(refused.unwrap_err().code(), "ERR_LOW_DISK");
        }
    }

    /// The setting would read as if it were good there, so no other test could tell.
    #[test]
    fn whether_a_commit_waits_is_never_set_inside_of_its_transaction() {
        let (_folder, ledger) = fresh();
        let late = ledger.write(|tx| set_flush(tx, true));
        assert_eq!(late.unwrap_err().code(), "ERR_INTERNAL");
        ledger.write(|_| Ok(())).unwrap();
    }

    /// A commit waits for the drive for some milliseconds. A permission check only reads, so it does not wait with it. It
    /// sees what was committed, and never a change that is still open.
    #[test]
    fn a_read_does_not_wait_for_an_open_write() {
        let (_folder, ledger) = fresh();
        let (written, seen) = std::sync::mpsc::channel();
        let (go_on, wait) = std::sync::mpsc::channel::<()>();
        let shared = &ledger;
        std::thread::scope(|scope| {
            let writer = scope.spawn(move || {
                shared.write(|tx| {
                    tx.execute(INSERT, [])?;
                    written.send(()).unwrap();
                    // Ends when the read is done, or after five seconds when the read waits for this write.
                    wait.recv_timeout(std::time::Duration::from_secs(5))
                        .map_err(|_| crate::error::LedgerError::Internal("a read waits".into()))
                })
            });
            seen.recv().unwrap();
            assert_eq!(sessions(&ledger), 0);
            go_on.send(()).ok();
            writer.join().unwrap().unwrap();
        });
        assert_eq!(sessions(&ledger), 1);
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
