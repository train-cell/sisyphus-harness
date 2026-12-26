//! What an agent may touch, and what holds it back (plan §6, Appendix B).
//!
//! The crate knows nothing about sockets or SQL. Records are kept through small traits, and time comes in as
//! a number, so every decision can be repeated in a test.

pub mod approvals;
pub mod error;
pub mod paths;
pub mod permission;
#[cfg(unix)]
pub mod place;
pub mod redact;
pub mod rules;
pub mod sandbox;
pub mod secrets;
pub mod text;

pub use error::{Code, Result, TrustError};
