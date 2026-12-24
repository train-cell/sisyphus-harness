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

use crate::count::guess;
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
    /// Nothing is missing but colors and other orders to a terminal.
    pub is_whole: bool,
    /// Lines that are not empty. In JSON: the elements of all lists and the members of all objects. Texts that a terminal does not
    /// show count too.
    pub lines: u64,
    pub shown: u64,
    /// `lines` without `shown`, by what they were.
    pub left_out: Vec<LeftOut>,
}

/// What `left_out` calls the texts that were written over, or that stand in an order without an end. A client looks for it.
pub const HIDDEN: &str = "texts that a terminal does not show";

/// So often a filter tries again with less room, before the plain cut takes its place.
const TRIES: usize = 4;

/// The output within `room` bytes, or within `LEAST_ROOM` when that is more. The same text gives the same answer.
#[must_use]
pub fn filter(text: &str, room: usize) -> Filtered {
    let clean = lines::clean(text);
    let lines = Lines::of(&clean.text);
    let is_same = clean.text.len() == text.len();
    let mut filtered = if lines.len() == 0 && !(is_same && text.len() <= room) {
        cut::without_letters(text.len())
    } else {
        shorter(&lines, room.max(LEAST_ROOM))
    };
    filtered.is_whole &= clean.hidden == 0 && !clean.has_lost_signs;
    if clean.hidden > 0 {
        filtered.lines += clean.hidden;
        let what = HIDDEN.to_owned();
        let count = clean.hidden;
        filtered.left_out.insert(0, LeftOut { what, count });
    }
    filtered
}

fn shorter(lines: &Lines<'_>, room: usize) -> Filtered {
    if lines.text.len() > room
        && let Some(tree) = json::tree(lines.text)
        && let Some(filtered) = no_dearer(lines, room, |room| tree.packed(room))
    {
        return filtered;
    }
    let format = detect::format_of(lines);
    let mut sheet = Sheet::new(lines);
    match format {
        Format::Text | Format::Json => return cut::both_ends(lines, room, cut::UNKNOWN),
        Format::Diff => diff::mark(&mut sheet),
        Format::Log => log::mark(&mut sheet),
        _ => general::mark(&mut sheet),
    }
    if format != Format::Diff {
        trace::mark(&mut sheet);
        compiler::mark(&mut sheet);
        match format {
            Format::Pytest => tests_of::pytest::mark(&mut sheet),
            Format::Vitest => tests_of::vitest::mark(&mut sheet),
            Format::Cargo => tests_of::cargo::mark(&mut sheet),
            Format::Go => tests_of::go::mark(&mut sheet),
            _ => tests_of::node::mark(&mut sheet),
        }
        sheet.keep_edges();
    }
    no_dearer(lines, room, |room| Some(sheet.packed(format, room)))
        .unwrap_or_else(|| cut::both_ends(lines, room, cut::UNKNOWN))
}

/// What a filter gives, with no more tokens than the two ends of the output would cost. The names, places and numbers that it looks
/// for cost more than the same bytes of sentences, so it may have to do with less room. Nothing: the filter has no answer.
fn no_dearer(
    lines: &Lines<'_>,
    room: usize,
    packed: impl Fn(usize) -> Option<Filtered>,
) -> Option<Filtered> {
    let most = cost_of_ends(lines.text, room);
    let mut smaller = room;
    for _ in 0..TRIES {
        let filtered = packed(smaller)?;
        let tokens = guess(&filtered.text).tokens;
        if tokens <= most {
            return Some(filtered);
        }
        // From what was written and not from the room, because a tree grows in steps. A little less than in proportion, so that one
        // more try is mostly enough.
        let share = most.saturating_mul(95) / tokens.max(1);
        smaller = filtered.text.len() * usize::try_from(share).unwrap_or(0) / 100;
        if smaller < LEAST_ROOM {
            break;
        }
    }
    Some(cut::both_ends(lines, room, cut::DEARER))
}

/// The tokens of an output that somebody cuts in the middle without looking at it.
fn cost_of_ends(text: &str, room: usize) -> u64 {
    if text.len() <= room {
        return guess(text).tokens;
    }
    let head = text.floor_char_boundary(room * 2 / 5);
    let tail = text.ceil_char_boundary(text.len() - (room - head));
    guess(&text[..head]).tokens + guess(&text[tail..]).tokens
}
