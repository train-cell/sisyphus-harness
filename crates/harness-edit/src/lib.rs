//! Edits of a text file (plan §7.5). `read` gives each line a short anchor, and an edit names anchors in place of old text.
//!
//! Every edit is made against one version of the file, named by its SHA-256. All parts of an edit are checked first. When one of them
//! does not fit, nothing is changed and the answer says why, so a model never has to guess what is in the file now.
//!
//! Nothing here asks who may write where: the kernel does that with its path guard before it calls `write`.

mod anchor;
mod apply;
mod change;
mod diff;
mod error;
mod patch;
mod replace;
mod text;
mod write;

pub use anchor::{Anchors, MIN_LETTERS};
pub use apply::{Applied, Edit, Lines, Shown, apply, read};
pub use error::{Code, EditError};
pub use text::digest;
pub use write::write;
