//! What keeps the harness from running away: the switches of the owner, locks, budgets, limits for experiments, room on the
//! machine and away mode (plan §10.6, §13, H8 and Appendix B "Approvals and guards").
//!
//! The rule for every question here: when the answer is not known, it is the careful one.

pub mod at_once;
pub mod autopromote;
pub mod away;
pub mod budget;
mod error;
mod file;
pub mod killswitch;
pub mod limits;
pub mod locks;
pub mod loops;
pub mod pressure;
pub mod seal;

pub use error::{Code, GuardError, Result};
pub use file::{Fault, Settings};
