//! What the harness knows about text besides its bytes: which words belong together in a search.
//!
//! The crate reads its rules from data and never opens a file, a socket or a database.

pub mod search;
