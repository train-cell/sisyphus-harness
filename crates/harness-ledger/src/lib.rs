//! The ledger: the only owner of `state/ledger.sqlite` (decision 0002).
//!
//! One writing connection sits behind a mutex. Every durable change is one typed function that runs in one
//! transaction. Time comes from a [`Clock`] and random IDs from an [`IdSource`], so tests are repeatable.

pub mod ability;
pub mod approvals;
pub mod arena;
pub mod blobs;
pub mod budget;
pub mod clock;
mod codec;
pub mod commands;
mod credentials;
pub mod cron;
pub mod devices;
mod disk;
pub mod effects;
pub mod entries;
pub mod entry_search;
pub mod entry_tree;
pub mod error;
pub mod evolution;
pub mod fault;
pub mod flags;
pub mod handoffs;
pub mod hardware;
pub mod ids;
pub mod jobs;
pub mod journal;
mod ledger;
pub mod lists;
mod measured;
pub mod memory;
pub mod migrate;
pub mod observe;
mod open;
pub mod outbox;
pub mod profiles;
pub mod question;
pub mod retention;
pub mod routes;
pub mod runs;
pub mod sealed_approvals;
pub mod search_text;
pub mod sessions;
pub mod snapshots;
pub mod spans;
pub mod stream;
pub mod telemetry;
pub mod token_pairs;
pub mod trials;
pub mod used;

pub use clock::{Clock, FixedClock, SystemClock};
pub use error::{LedgerError, Result, is_unreadable};
pub use ids::{FixedIds, IdSource, RandomIds};
pub use ledger::{DEFAULT_MIN_FREE_BYTES, Ledger, Settings, Space};
pub use migrate::{MIGRATIONS, Migration};
pub use open::MARKER;
pub use rusqlite::{Connection, Transaction};
