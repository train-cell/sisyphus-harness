//! Rules for commands, paths and calls of the tools of a server (plan §6.2). They decide first, and they are data: a file with one example that does not
//! come out as written is refused as a whole.

pub mod command;
mod disguise;
mod known;
mod matching;
mod review;
mod ring3;
mod set;

pub use disguise::hidden_ring3;
pub use known::{LOST, Language, Look, is_of_python};
pub use review::{
    FROZEN, has_hidden_signs, is_cache, is_frozen, is_made_again, loads_beside, reaches_beyond,
    reviewed, unreadable,
};
pub use ring3::{DELETERS, ring3_reason};
pub use set::{Hit, Pattern, RuleSet, ServerCall, Verdict, strictest};
