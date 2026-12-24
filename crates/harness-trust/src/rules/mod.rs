//! Rules for commands and paths (plan §6.2). They decide first, and they are data: a file with one example that does not
//! come out as written is refused as a whole.

pub mod command;
mod disguise;
mod matching;
mod review;
mod ring3;
mod set;

pub use disguise::hidden_ring3;
pub use review::only_a_person;
pub use ring3::{DELETERS, ring3_reason};
pub use set::{Hit, Pattern, RuleSet, Verdict, strictest};
