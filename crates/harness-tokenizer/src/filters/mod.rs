//! Shorter outputs for the model (plan 8.4, H6 "Tool-Output Compression Codec"). A test log, a build, a stack trace, a diff or a
//! JSON tree keeps what somebody needs to find the fault: the file and the line, the code of the error, the failing check and its
//! first difference. The rest is counted by what it was. The whole text stays with the caller, behind its handle.
//!
//! Every recognizer gives each line a weight, and the heaviest lines come first into the room (`sheet.rs`). So nothing is lost in
//! silence: a gap says which lines it holds, and a format that nobody here knows is cut in the middle with a mark that says so.
//!
//! The text belongs to somebody else. There is no pattern language in here, only comparisons from left to right, so the time grows
//! in line with the size, whatever the text is.

mod compiler;
mod cut;
mod detect;
mod diff;
mod general;
mod json;
mod letters;
mod lines;
mod log;
mod sheet;
mod signs;
mod tests_of;
mod trace;

use lines::Lines;
use serde::{Deserialize, Serialize};
use sheet::Sheet;

/// The smallest room in which a mark, a total and a few lines fit.
pub const LEAST_ROOM: usize = 400;
/// The names of the filters, as a tokenizer profile lists them (`output_filters`).
pub const FILTERS: [&str; 6] = [
    "compiler_errors",
    "diffs",
    "json",
    "logs",
    "stack_traces",
    "test_logs",
];

/// What an output is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Format {
    Pytest,
    Vitest,
    Cargo,
    Go,
    /// Compilers, type checkers and linters.
    Compiler,
    /// A stack trace without a test program around it.
    Trace,
    Diff,
    Json,
    /// Lines with a time or a level.
    Log,
    /// Nobody here knows it.
    Text,
}

/// Lines of one kind that are not shown.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LeftOut {
    /// In the plural: "passed tests".
    pub what: String,
    pub count: u64,
}

/// An output as the model reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Filtered {
    pub format: Format,
    pub text: String,
    /// Nothing is missing but colors and lines that were written over.
    pub is_whole: bool,
    /// Lines that are not empty. In JSON: the elements of all lists and the members of all objects.
    pub lines: u64,
    pub shown: u64,
    /// `lines` without `shown`, by what they were.
    pub left_out: Vec<LeftOut>,
}

/// The output within `room` bytes, or within `LEAST_ROOM` when that is more. The same text gives the same answer.
#[must_use]
pub fn filter(text: &str, room: usize) -> Filtered {
    let room = room.max(LEAST_ROOM);
    let clean = lines::clean(text);
    if clean.len() > room
        && let Some(filtered) = json::filter(&clean, room)
    {
        return filtered;
    }
    let lines = Lines::of(&clean);
    let format = detect::format_of(&lines);
    let mut sheet = Sheet::new(&lines);
    match format {
        Format::Text | Format::Json => return cut::both_ends(&lines, room),
        Format::Diff => {
            diff::mark(&mut sheet);
            return sheet.packed(format, room);
        }
        Format::Log => log::mark(&mut sheet),
        _ => general::mark(&mut sheet),
    }
    trace::mark(&mut sheet);
    compiler::mark(&mut sheet);
    match format {
        Format::Pytest => tests_of::pytest::mark(&mut sheet),
        Format::Vitest => tests_of::vitest::mark(&mut sheet),
        Format::Cargo => tests_of::cargo::mark(&mut sheet),
        Format::Go => tests_of::go::mark(&mut sheet),
        _ => {}
    }
    sheet.keep_edges();
    sheet.packed(format, room)
}
