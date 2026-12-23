//! Helpers shared by the ledger tests: a temporary `$APP_HOME`, a fixed clock and counting IDs.

#![allow(dead_code)]

use harness_ledger::{FixedClock, FixedIds, Ledger};
use std::path::PathBuf;
use std::sync::Arc;
use tempfile::TempDir;

/// 2026-12-23T18:00:00Z in milliseconds.
pub const START_MS: i64 = 1_798_048_800_000;

/// A temporary folder that holds the `state/` folder of one ledger.
pub struct Home {
    pub dir: TempDir,
}

impl Home {
    pub fn new() -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
        }
    }

    /// The ledger file, `state/ledger.sqlite`.
    pub fn ledger_path(&self) -> PathBuf {
        self.dir.path().join("state").join("ledger.sqlite")
    }

    pub fn state_dir(&self) -> PathBuf {
        self.dir.path().join("state")
    }
}

/// Opens a ledger at `path` with a fixed clock that starts at `START_MS` and counting IDs.
pub fn open_at(path: &std::path::Path) -> Ledger {
    Ledger::open(
        path,
        Arc::new(FixedClock::new(START_MS)),
        Arc::new(FixedIds::new()),
    )
    .unwrap()
}

/// A fresh ledger in a new temporary home.
pub fn fresh() -> (Home, Ledger) {
    let home = Home::new();
    let ledger = open_at(&home.ledger_path());
    (home, ledger)
}
