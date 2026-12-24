//! Vitest. Every failing check has a block: its name, the message, the difference, the place and the code around it.

use crate::filters::sheet::{Kind, Sheet, weight};
use crate::filters::signs::{head, is_library};

/// So many changed lines of one difference come first.
const CHANGES: u32 = 12;

pub(in crate::filters) fn is_sign(line: &str) -> bool {
    let is_run = line
        .strip_prefix(" RUN  v")
        .is_some_and(|rest| rest.starts_with(|sign: char| sign.is_ascii_digit()));
    is_run
        || line.starts_with(" Test Files  ")
        || (line.starts_with('⎯') && line.contains(" Failed Tests "))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Part {
    /// The tree of all checks.
    Tree,
    Printed,
    /// The first line after the name of a failing check, with the number of changed lines that its block has already.
    Message(u32),
    /// The rest of its block, with the number of its changed lines so far.
    Block(u32),
}

pub(in crate::filters) fn mark(sheet: &mut Sheet<'_>) {
    let mut part = Part::Tree;
    for at in 0..sheet.len() {
        let line = head(sheet.lines.get(at));
        let text = line.trim_start();
        let is_new = sheet.lines.begins_block(at);
        let (weight, kind, then) = if line.starts_with(" FAIL  ") {
            (weight::NAME, Kind::Failure, Part::Message(0))
        } else if line.starts_with(" Test Files  ") || text.starts_with("Tests  ") {
            (weight::TOTAL, Kind::Other, Part::Tree)
        } else if line.starts_with('⎯') {
            // `⎯⎯ Uncaught Exception ⎯⎯`: an error that belongs to no check comes at once, and it has no difference.
            let is_loose = line.contains(" Unhandled ") || line.contains(" Uncaught ");
            if is_loose {
                (weight::CODE, Kind::Other, Part::Message(CHANGES))
            } else if line.contains(" Failed ") {
                (weight::CODE, Kind::Other, Part::Tree)
            } else {
                (weight::FAINT, Kind::Other, Part::Tree)
            }
        } else if text.starts_with("✓ ") || text.starts_with("√ ") {
            (weight::NOISE, Kind::Passed, Part::Tree)
        } else if line.starts_with("stdout | ") || line.starts_with("stderr | ") {
            (weight::PRINTED, Kind::Printed, Part::Printed)
        } else {
            match part {
                Part::Printed if !is_new => (weight::PRINTED, Kind::Printed, part),
                Part::Message(changes) => (weight::FAULT, Kind::Error, Part::Block(changes)),
                Part::Block(changes) => {
                    let (weight, kind) = in_block(sheet, at, changes);
                    let is_change = weight == weight::DIFFERENCE;
                    (weight, kind, Part::Block(changes + u32::from(is_change)))
                }
                _ if text.starts_with("× ") => (weight::PRINTED, Kind::Failure, Part::Tree),
                _ if text.starts_with("❯ ") => (weight::PRINTED, Kind::Step, Part::Tree),
                _ if text.starts_with("↓ ") => (weight::FAINT, Kind::Other, Part::Tree),
                _ => {
                    part = Part::Tree;
                    continue;
                }
            }
        };
        sheet.set(at, weight, kind);
        part = then;
    }
}

/// A line in the block of a failing check.
fn in_block(sheet: &Sheet<'_>, at: usize, changes: u32) -> (u8, Kind) {
    let line = head(sheet.lines.get(at));
    let text = line.trim_start();
    if let Some(place) = text.strip_prefix("❯ ") {
        let weight = if is_library(place) {
            weight::FAINT
        } else {
            weight::FAULT
        };
        return (weight, Kind::Frame);
    }
    if line == "- Expected" || line == "+ Received" {
        return (weight::CODE, Kind::Detail);
    }
    if line.starts_with(['-', '+']) {
        let is_first = changes < CHANGES;
        let weight = if is_first {
            weight::DIFFERENCE
        } else {
            weight::CODE
        };
        return (weight, Kind::Failure);
    }
    // `     10|     expect(...)`, and below the line that failed a sign.
    let is_code = |line: &str| {
        let text = line.trim_start();
        let rest = text.trim_start_matches(|sign: char| sign.is_ascii_digit());
        rest.strip_prefix('|').map(|rest| {
            (
                rest.len() + 1 < text.len(),
                rest.trim_start().starts_with('^'),
            )
        })
    };
    match is_code(line) {
        Some((true, _)) => {
            let next = sheet.lines.get(at + 1);
            let has_failed =
                is_code(head(next)).is_some_and(|(has_number, is_sign)| !has_number && is_sign);
            let weight = if has_failed {
                weight::CODE
            } else {
                weight::FAINT
            };
            (weight, Kind::Code)
        }
        Some((false, _)) => (weight::FAINT, Kind::Code),
        None if line.starts_with(' ') => (weight::PRINTED, Kind::Unchanged),
        None => (weight::DETAIL, Kind::Detail),
    }
}
