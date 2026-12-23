//! Rules for commands and paths (plan §6.2). They decide first, and they are data: a file with one example that does not
//! come out as written is refused as a whole.

pub mod command;
mod matching;
mod ring3;
mod set;

pub use ring3::ring3_reason;
pub use set::{Hit, RuleSet, Verdict};
