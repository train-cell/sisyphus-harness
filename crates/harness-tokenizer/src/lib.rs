//! What the harness knows about text besides its bytes: how many tokens a model makes of it, and which words belong together in a
//! search.
//!
//! The search reads its rules from data and never opens a file, a socket or a database.

pub mod count;
pub mod filters;
pub mod growth;
pub mod search;
