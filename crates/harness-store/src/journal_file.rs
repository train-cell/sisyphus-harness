//! A journal kept in one file of canonical JSON lines, each line fsynced before the call returns.
//!
//! It is the journal of the store's own tests and of a bootstrap without the ledger. The kernel
//! uses the ledger. A last line that was cut off by a crash is ignored: its write never returned.

use std::collections::BTreeMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::sync::Mutex;

use harness_protocol::canonical::canonical_json;
use harness_protocol::contracts_generated::artifact_generated::{PromotionJournal, PromotionState};
use harness_protocol::decode;

use crate::error::{ErrorCode, StoreError, lock};
use crate::fsx::PRIVATE_FILE;
use crate::ports::{Journal, transition};

/// A journal file. Every change appends the whole row; the last row of an id is its state.
#[derive(Debug)]
pub struct FileJournal {
    path: PathBuf,
    rows: Mutex<BTreeMap<String, PromotionJournal>>,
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
        })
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
        Ok(())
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
