//! The store: blobs, artifact versions, the pointer switch, rollback, drift and archive (decision 0002).
//!
//! The store owns files only. It talks to its journal and to blob rows through the traits in
//! [`ports`], so it does not depend on `harness-ledger`; the kernel connects them. Time and random
//! IDs come from the [`clock`] traits, so tests are repeatable.
//!
//! The kernel is the only process that opens a store. [`Store::open`] takes an exclusive lock on
//! `store.lock` in the store folder and holds it until the store is dropped; a second open of the
//! same folder fails with `ERR_LOCKED`.

pub mod artifacts;
pub mod blobs;
pub mod clock;
pub mod error;
pub mod fault;
pub mod fsx;
pub mod hash;
pub mod memory;
pub mod names;
pub mod ports;
pub mod store;

pub use artifacts::{
    ArtifactStore, Change, DriftReport, OrganState, PromotionReceipt, RecoveryAction,
    RecoveryEntry, RecoveryReport, RollbackPlan, StagedState, asked_by, effective_ring,
    nothing_digest, stricter,
};
pub use blobs::{BlobStore, PutOptions, RangeRead};
pub use clock::{Clock, FixedClock, IdSource, RandomIds, SequentialIds, SystemClock};
pub use error::{ErrorCode, StoreError};
pub use memory::{MemoryBlobIndex, MemoryJournal};
pub use ports::{BlobIndex, BlobRow, Journal, RetentionClass};
pub use store::{Deps, Store};
