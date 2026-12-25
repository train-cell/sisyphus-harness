//! A blob index whose rows survive a crash. Each change is appended to a log and synced before the
//! call returns. On open the log is replayed into a memory index. Only the kill tests and the store
//! probe use it; the library keeps only the memory index. A last line cut off by a crash is dropped.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

use harness_protocol::contracts_generated::artifact_generated::BlobRef;
use harness_store::{BlobIndex, BlobRow, ErrorCode, MemoryBlobIndex, RetentionClass, StoreError};
use serde::{Deserialize, Serialize};

/// One change of the index, as it is written to the log.
#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Change {
    Insert {
        sha256: String,
        project_id: String,
        bytes: u64,
        retention: String,
        created_at: i64,
    },
    Grant {
        sha256: String,
        project: String,
        at: i64,
    },
    Raise {
        sha256: String,
        retention: String,
    },
    AddReference {
        sha256: String,
        reference: BlobRef,
    },
    DropReference {
        sha256: String,
        reference: BlobRef,
    },
    Take {
        cutoff: i64,
    },
}

/// A blob index that keeps its changes in a log file.
pub struct FileBlobIndex {
    memory: MemoryBlobIndex,
    log: Mutex<std::fs::File>,
}

impl FileBlobIndex {
    /// Opens the index in the log file and replays it. A missing file is created.
    pub fn open(path: PathBuf) -> Result<Self, StoreError> {
        let memory = MemoryBlobIndex::default();
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(error) => return Err(error.into()),
        };
        let pieces: Vec<&str> = text.split_inclusive('\n').collect();
        let mut valid_len = 0usize;
        for (number, piece) in pieces.iter().enumerate() {
            let last = number + 1 == pieces.len();
            let parsed = if piece.ends_with('\n') {
                serde_json::from_str::<Change>(piece.trim_end()).ok()
            } else {
                None
            };
            match parsed {
                Some(change) => {
                    apply(&memory, change)?;
                    valid_len += piece.len();
                }
                // A line that a crash cut off was never confirmed, so it is dropped.
                None if last => break,
                None => {
                    return Err(StoreError::new(
                        ErrorCode::Internal,
                        format!("index log line {} is damaged", number + 1),
                    ));
                }
            }
        }
        let log = OpenOptions::new().create(true).append(true).open(&path)?;
        log.set_len(valid_len as u64)?;
        Ok(Self {
            memory,
            log: Mutex::new(log),
        })
    }

    /// Runs one change on the memory index, then appends it to the log and syncs. A change that fails
    /// is not logged.
    fn commit<T>(
        &self,
        change: &Change,
        run: impl FnOnce(&MemoryBlobIndex) -> Result<T, StoreError>,
    ) -> Result<T, StoreError> {
        let mut log = self
            .log
            .lock()
            .map_err(|_| StoreError::new(ErrorCode::Internal, "the index lock is poisoned"))?;
        let value = run(&self.memory)?;
        let mut line = serde_json::to_string(change)
            .map_err(|error| StoreError::new(ErrorCode::Internal, error.to_string()))?;
        line.push('\n');
        log.write_all(line.as_bytes())?;
        log.sync_all()?;
        Ok(value)
    }
}

fn apply(memory: &MemoryBlobIndex, change: Change) -> Result<(), StoreError> {
    match change {
        Change::Insert {
            sha256,
            project_id,
            bytes,
            retention,
            created_at,
        } => memory.insert_blob(&BlobRow {
            sha256,
            project_id,
            bytes,
            retention: parse_retention(&retention)?,
            created_at,
        }),
        Change::Grant {
            sha256,
            project,
            at,
        } => memory.grant_access(&sha256, &project, at),
        Change::Raise { sha256, retention } => {
            memory.raise_retention(&sha256, parse_retention(&retention)?)
        }
        Change::AddReference { sha256, reference } => memory.add_reference(&sha256, &reference),
        Change::DropReference { sha256, reference } => memory.drop_reference(&sha256, &reference),
        Change::Take { cutoff } => memory.take_unreferenced(cutoff).map(|_| ()),
    }
}

fn parse_retention(text: &str) -> Result<RetentionClass, StoreError> {
    match text {
        "temporary" => Ok(RetentionClass::Temporary),
        "session" => Ok(RetentionClass::Session),
        "evidence" => Ok(RetentionClass::Evidence),
        "permanent" => Ok(RetentionClass::Permanent),
        other => Err(StoreError::new(
            ErrorCode::Internal,
            format!("unknown retention class {other}"),
        )),
    }
}

// stands in: the ledger of the kernel, which this crate does not know. The tests of the kernel use the real one.
impl BlobIndex for FileBlobIndex {
    fn insert_blob(&self, row: &BlobRow) -> Result<(), StoreError> {
        let change = Change::Insert {
            sha256: row.sha256.clone(),
            project_id: row.project_id.clone(),
            bytes: row.bytes,
            retention: row.retention.as_str().to_string(),
            created_at: row.created_at,
        };
        self.commit(&change, |memory| memory.insert_blob(row))
    }

    fn get_blob(&self, sha256: &str) -> Result<Option<BlobRow>, StoreError> {
        self.memory.get_blob(sha256)
    }

    fn grant_access(&self, sha256: &str, project: &str, at: i64) -> Result<(), StoreError> {
        let change = Change::Grant {
            sha256: sha256.to_string(),
            project: project.to_string(),
            at,
        };
        self.commit(&change, |memory| memory.grant_access(sha256, project, at))
    }

    fn has_access(&self, sha256: &str, project: &str) -> Result<bool, StoreError> {
        self.memory.has_access(sha256, project)
    }

    fn raise_retention(&self, sha256: &str, retention: RetentionClass) -> Result<(), StoreError> {
        let change = Change::Raise {
            sha256: sha256.to_string(),
            retention: retention.as_str().to_string(),
        };
        self.commit(&change, |memory| memory.raise_retention(sha256, retention))
    }

    fn add_reference(&self, sha256: &str, reference: &BlobRef) -> Result<(), StoreError> {
        let change = Change::AddReference {
            sha256: sha256.to_string(),
            reference: reference.clone(),
        };
        self.commit(&change, |memory| memory.add_reference(sha256, reference))
    }

    fn drop_reference(&self, sha256: &str, reference: &BlobRef) -> Result<(), StoreError> {
        let change = Change::DropReference {
            sha256: sha256.to_string(),
            reference: reference.clone(),
        };
        self.commit(&change, |memory| memory.drop_reference(sha256, reference))
    }

    fn take_unreferenced(&self, cutoff: i64) -> Result<Vec<String>, StoreError> {
        let change = Change::Take { cutoff };
        self.commit(&change, |memory| memory.take_unreferenced(cutoff))
    }
}
