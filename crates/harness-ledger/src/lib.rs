//! The ledger: the only owner of `state/ledger.sqlite` (decision 0002).
//!
//! One writing connection sits behind a mutex. Every durable change is one typed function that runs in one
//! transaction. Time comes from a [`Clock`] and random IDs from an [`IdSource`], so tests are repeatable.

pub mod clock;
mod codec;
mod disk;
pub mod effects;
pub mod error;
pub mod fault;
pub mod ids;
mod ledger;
pub mod migrate;
mod open;
pub mod runs;
pub mod stream;

pub use clock::{Clock, FixedClock, SystemClock};
pub use error::{LedgerError, Result};
pub use ids::{FixedIds, IdSource, RandomIds};
pub use ledger::{DEFAULT_MIN_FREE_BYTES, Ledger, Settings};
pub use migrate::{MIGRATIONS, Migration};
pub use open::MARKER;
