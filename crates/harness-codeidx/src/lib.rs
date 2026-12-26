//! Who calls what in a project (plan §7.5), in each language that has a row in `rules.rs`, read with Tree-sitter.
//!
//! The index keeps what each file defines, imports and uses, by the content of the file. A changed file is read again, a deleted one
//! goes, and nothing else is touched. The graph over it answers which functions and tests a change can reach in one or two steps.
//!
//! It never knows everything: a call through a variable, a file with an error, one that is too large or one that is closed leaves a gap.
//! Then the answer says that it is not complete, and why, so nobody takes a missing caller for a proof. "Complete" is a promise about the
//! files of the project: each use of the name was led to a symbol, or surely comes from outside. Callers in other projects are not in it.

mod changes;
mod desk;
mod everywhere;
mod facts;
mod graph;
mod index;
mod kin;
mod meaning;
mod names;
mod read;
mod resolve;
mod rules;

pub use changes::{Changes, Fate, Moved, Watch};
pub use desk::Desk;
pub use facts::{Gap, GapKind, Kind, Symbol};
pub use graph::{Asked, Graph, Hit, Impact};
pub use index::{Index, IndexError, Updated, files_of};
pub use rules::{Language, Sample, languages};
