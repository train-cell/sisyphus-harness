//! What an agent may touch, and what holds it back (plan §6, Appendix B).
//!
//! The crate knows nothing about sockets or SQL. Records are kept through small traits, and time comes in as
//! a number, so every decision can be repeated in a test.

#[cfg(unix)]
pub mod approvals;
pub mod error;
#[cfg(unix)]
pub mod paths;
#[cfg(unix)]
pub mod permission;
#[cfg(unix)]
pub mod place;
pub mod redact;
#[cfg(unix)]
pub mod rules;
pub mod sandbox;
pub mod secrets;
pub mod text;
pub mod windows;

pub use error::{Code, Result, TrustError};
