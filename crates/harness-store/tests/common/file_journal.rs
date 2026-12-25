//! A promotion journal kept in a file, one canonical JSON line per change, for the kill tests and
//! the probe. The product keeps its journal in the ledger; the store library has no file journal.
//!
//! A last line that was cut off by a crash is ignored: its write never returned.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::OpenOptions;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use harness_protocol::canonical::canonical_json;
use harness_protocol::contracts_generated::artifact_generated::{PromotionJournal, PromotionState};
use harness_protocol::decode;

use harness_store::fsx::PRIVATE_FILE;
use harness_store::ports::{Journal, transition};
use harness_store::{ErrorCode, StoreError};

/// A journal file. Every change appends the whole row; the last row of an id is its state.
#[derive(Debug)]
pub struct FileJournal {
    path: PathBuf,
    rows: Mutex<BTreeMap<String, PromotionJournal>>,
    under_way: Mutex<BTreeSet<String>>,
}

fn damaged(detail: &str) -> StoreError {
    StoreError::new(
        ErrorCode::Internal,
        format!("the journal file is damaged: {detail}"),
    )
}

impl FileJournal {
    /// Opens the journal at `path`, or starts an empty one when the file does not exist yet.
    pub fn open(path: PathBuf) -> Result<Self, StoreError> {
        let mut rows = BTreeMap::new();
        match std::fs::read(&path) {
            Ok(bytes) => {
                let text = String::from_utf8(bytes).map_err(|_| damaged("not UTF-8"))?;
                for piece in text.split_inclusive('\n') {
                    let line = piece.trim_end_matches('\n');
                    if line.is_empty() {
                        continue;
                    }
                    let parsed = serde_json::from_str::<serde_json::Value>(line)
                        .map_err(|_| ())
                        .and_then(|value| decode::<PromotionJournal>(&value).map_err(|_| ()));
                    match parsed {
                        Ok(row) => {
                            rows.insert(row.journal_id.0.clone(), row);
                        }
                        // A cut-off last line was never acknowledged, so it is not a row.
                        Err(()) if !piece.ends_with('\n') => {}
                        Err(()) => return Err(damaged("a line is not a journal row")),
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        Ok(Self {
            path,
            rows: Mutex::new(rows),
            under_way: Mutex::default(),
        })
    }

    /// The rows of the switches on which somebody works now.
    #[allow(dead_code)] // Not every test file asks.
    pub fn under_way(&self) -> Vec<String> {
        let rows = lock(&self.under_way).expect("nobody has panicked");
        rows.iter().cloned().collect()
    }

    /// The state of a row, also of one that is closed.
    #[allow(dead_code)] // Not every test file asks.
    pub fn state_of(&self, journal_id: &str) -> Option<PromotionState> {
        let rows = lock(&self.rows).ok()?;
        rows.get(journal_id).map(|row| row.state)
    }

    fn append(&self, row: &PromotionJournal) -> Result<(), StoreError> {
        let value = serde_json::to_value(row)
            .map_err(|_| StoreError::new(ErrorCode::Internal, "a journal row cannot be written"))?;
        let mut line = canonical_json(&value);
        line.push('\n');
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .mode(PRIVATE_FILE)
            .open(&self.path)?;
        file.write_all(line.as_bytes())?;
        file.sync_all()?;
        Ok(())
    }
}

// stands in: the ledger of the kernel, which this crate does not know. The tests of the kernel use the real one.
impl Journal for FileJournal {
    fn prepare(&self, row: &PromotionJournal) -> Result<(), StoreError> {
        let mut rows = lock(&self.rows)?;
        if row.state != PromotionState::Prepared {
            return Err(StoreError::new(
                ErrorCode::InvalidTransition,
                "a new row must be prepared",
            ));
        }
        if rows.contains_key(&row.journal_id.0) {
            return Err(StoreError::new(
                ErrorCode::InvalidTransition,
                "the journal row exists",
            ));
        }
        self.append(row)?;
        rows.insert(row.journal_id.0.clone(), row.clone());
        lock(&self.under_way)?.insert(row.journal_id.0.clone());
        Ok(())
    }

    fn let_go(&self, journal_id: &str) {
        let mut rows = lock(&self.under_way).expect("nobody has panicked");
        rows.remove(journal_id);
    }

    fn move_to(&self, journal_id: &str, to: PromotionState, at: &str) -> Result<(), StoreError> {
        let mut rows = lock(&self.rows)?;
        let current = rows
            .get(journal_id)
            .ok_or_else(|| StoreError::new(ErrorCode::NotFound, "no such journal row"))?;
        transition(current.state, to)?;
        let mut next = current.clone();
        next.state = to;
        next.updated_at =
            harness_protocol::contracts_generated::rpc_generated::UtcTime(at.to_string());
        self.append(&next)?;
        rows.insert(journal_id.to_string(), next);
        Ok(())
    }

    fn list_open(&self) -> Result<Vec<PromotionJournal>, StoreError> {
        let rows = lock(&self.rows)?;
        Ok(rows
            .values()
            .filter(|row| {
                !matches!(
                    row.state,
                    PromotionState::Finalized | PromotionState::Reverted
                )
            })
            .cloned()
            .collect())
    }
}

/// Takes a lock. A poisoned lock means an earlier call panicked, so the journal refuses.
fn lock<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>, StoreError> {
    mutex
        .lock()
        .map_err(|_| StoreError::new(ErrorCode::Internal, "a journal lock was poisoned"))
}
