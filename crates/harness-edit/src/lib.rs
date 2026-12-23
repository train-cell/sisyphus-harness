//! Edits of a text file (plan §7.5). `read` gives each line a short anchor, and an edit names anchors in place of old text.
//!
//! Every edit is made against one version of the file, named by its SHA-256. All parts of an edit are checked first. When one of them
//! does not fit, nothing is changed and the answer says why, so a model never has to guess what is in the file now.
//!
//! Nothing is written here. Whoever writes the result has asked first, and looks once more whether the file is still that version.

mod anchor;
mod apply;
mod change;
mod diff;
mod error;
mod patch;
mod replace;
mod text;

pub use anchor::{Anchors, MIN_LETTERS};
pub use apply::{Applied, Edit, Lines, Shown, apply, read};
pub use error::{Code, EditError};
pub use text::digest;
