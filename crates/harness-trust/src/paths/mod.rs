//! The path guard: which file a name really means, and whether the agent may read or write it (plan §6.2).
//!
//! A path is resolved step by step like the system does it, and judged by the real place. Then the file is
//! opened from the folder of the project downwards without following a link, and the open file is judged
//! once more. So a link that appears between the check and the use changes nothing.

mod guard;
mod resolve;
mod ring0;

pub use guard::{Access, CheckedPath, Create, OpenedFile, PathGuard, holds_a_home};
pub(crate) use resolve::spelled;
pub use ring0::{Ring0List, Ring0Verdict, check_ring0_path};
pub(crate) use ring0::{Ring0Patterns, ring0_names, ring0_patterns};
