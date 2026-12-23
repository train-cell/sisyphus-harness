//! The store: blobs, artifact versions, the pointer switch, rollback, drift and archive (decision 0002).
//!
//! The store owns files only. It talks to its journal and to blob rows through the traits in
//! [`ports`], so it does not depend on `harness-ledger`; the kernel connects them. Time and random
//! IDs come from the [`clock`] traits, so tests are repeatable.

pub mod artifacts;
pub mod blobs;
pub mod clock;
pub mod error;
pub mod fault;
pub mod fsx;
pub mod hash;
pub mod journal_file;
pub mod memory;
pub mod names;
mod names_table;
pub mod ports;
pub mod store;

pub use artifacts::{
    ArtifactStore, DriftReport, PromotionReceipt, RecoveryAction, RecoveryEntry, RecoveryReport,
    effective_ring,
};
pub use blobs::{BlobStore, PutOptions, RangeRead};
pub use clock::{Clock, FixedClock, IdSource, RandomIds, SequentialIds, SystemClock};
pub use error::{ErrorCode, StoreError};
pub use journal_file::FileJournal;
pub use memory::{MemoryBlobIndex, MemoryJournal};
pub use ports::{BlobIndex, BlobRow, Journal, RetentionClass};
pub use store::{Deps, Store};
