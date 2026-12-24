//! pytest. A failing check has a heading, the code of the check, lines with `E` that say what differed, and its place.

use crate::filters::sheet::{Kind, Sheet, weight};
use crate::filters::signs::{head, is_library, place};

/// So many lines with `E` of one check come first.
const SAID: u32 = 12;
/// So many places on the way to a failure are shown. An endless recursion has hundreds of them.
const MOST_CALLS: u32 = 6;

/// `==== FAILURES ====` gives `FAILURES`.
fn framed(line: &str, sign: char) -> Option<&str> {
    let body = line.strip_prefix(sign)?.trim_start_matches(sign);
    let body = body.trim_end_matches(sign);
    let is_framed = body.starts_with(' ') && body.ends_with(' ') && line.ends_with(sign);
    is_framed.then(|| body.trim())
}

pub(in crate::filters) fn is_sign(line: &str) -> bool {
    const TITLES: [&str; 4] = [
        "test session starts",
        "FAILURES",
        "ERRORS",
        "short test summary info",
    ];
    line.starts_with("===") && framed(line, '=').is_some_and(|title| TITLES.contains(&title))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Part {
    Run,
    /// The block of a failing check.
    Block,
    /// What a failing check has printed.
    Printed,
    /// What checks have printed that passed.
    Passes,
    /// One line for each failing check.
    Names,
    Warnings,
}

/// What is known of the block of one failing check.
#[derive(Default)]
struct Block {
    /// Its lines with `E`.
    said: u32,
    /// The places in the project from which the failing line was called.
    calls: u32,
    /// The last of these places, until the lines with `E` come.
    last_call: Option<usize>,
}

/// What a line between two rows of `=` begins, and its weight. Nothing: a check has printed it.
fn of_title(title: &str, part: Part, is_last: bool) -> Option<(u8, Part)> {
    let is_in_block = matches!(part, Part::Block | Part::Printed);
    match title {
        "FAILURES" | "ERRORS" => Some((weight::CODE, Part::Block)),
        "short test summary info" => Some((weight::FAINT, Part::Names)),
        "test session starts" => Some((weight::PRINTED, Part::Run)),
        "warnings summary" => Some((weight::PRINTED, Part::Warnings)),
        "PASSES" | "XFAILURES" if !is_in_block => Some((weight::PRINTED, Part::Passes)),
        // A check can print `=== 700 passed ===` too. What comes after it is still about failures.
        _ if is_in_block && !is_last => None,
        _ => Some((weight::TOTAL, Part::Run)),
    }
}

/// `____ test_a ____`, above the block of a check.
fn is_heading(line: &str) -> bool {
    framed(line, '_').is_some_and(|name| !name.starts_with('_') && !name.starts_with("coverage: "))
}

pub(in crate::filters) fn mark(sheet: &mut Sheet<'_>) {
    let is_title = |at: &usize| framed(sheet.lines.get(*at), '=').is_some();
    let last_title = (0..sheet.len()).rev().find(is_title);
    let mut part = Part::Run;
    let mut has_blocks = false;
    let mut has_failures = false;
    let mut block = Block::default();
    for at in 0..sheet.len() {
        let line = head(sheet.lines.get(at));
        if line.starts_with('=')
            && let Some(title) = framed(sheet.lines.get(at), '=')
            && let Some((weight, then)) = of_title(title, part, last_title == Some(at))
        {
            sheet.set(at, weight, Kind::Other);
            part = then;
            has_failures = has_failures || part == Part::Block;
            continue;
        }
        // Whatever a check has printed before, this line begins the block of the next one.
        if has_failures && part != Part::Passes && is_heading(line) {
            sheet.set(at, weight::NAME, Kind::Failure);
            (part, has_blocks, block) = (Part::Block, true, Block::default());
            continue;
        }
        let (weight, kind) = match part {
            Part::Run => of_run(line),
            Part::Names
                if ["FAILED ", "ERROR ", "SUBFAILED"]
                    .iter()
                    .any(|word| line.starts_with(word)) =>
            {
                // The blocks have said the same, and more.
                let weight = if has_blocks {
                    weight::WARNING
                } else {
                    weight::NAME
                };
                (weight, Kind::Failure)
            }
            Part::Names => (weight::PRINTED, Kind::Other),
            Part::Warnings => (weight::PRINTED, Kind::Warning),
            Part::Block if framed(line, '-').is_some() => {
                part = Part::Printed;
                (weight::PRINTED, Kind::Printed)
            }
            Part::Passes | Part::Printed => (weight::PRINTED, Kind::Printed),
            Part::Block => match of_block(sheet, at, &mut block) {
                Some(found) => found,
                None => continue,
            },
        };
        sheet.set(at, weight, kind);
    }
}

/// A line while the checks run.
fn of_run(line: &str) -> (u8, Kind) {
    let without_share = line
        .rsplit_once('[')
        .map_or(line, |(start, _)| start)
        .trim_end();
    // `[gw0] [ 50%] PASSED tests/test_a.py::test_a`, when many checks run beside each other.
    let result = if line.starts_with("[gw") {
        line.split_ascii_whitespace()
            .find(|word| word.len() > 4 && word.bytes().all(|byte| byte.is_ascii_uppercase()))
    } else {
        without_share.rsplit(' ').next()
    };
    match result.unwrap_or("") {
        "PASSED" => (weight::NOISE, Kind::Passed),
        "FAILED" | "ERROR" => (weight::PRINTED, Kind::Failure),
        "SKIPPED" | "XFAIL" | "XPASS" => (weight::FAINT, Kind::Other),
        _ if line.starts_with("collected ") => (weight::DETAIL, Kind::Other),
        // `tests/test_a.py ..F.. [ 50%]`. Without a summary nothing else says where the failure is.
        dots if line.ends_with("%]") && dots.contains(['F', 'E']) => {
            (weight::PRINTED, Kind::Failure)
        }
        _ if line.ends_with("%]") => (weight::FAINT, Kind::Step),
        _ => (weight::PLAIN, Kind::Other),
    }
}

/// A line in the block of a failing check. Nothing: it is part of a traceback in the form of Python, and has its weight already.
fn of_block(sheet: &mut Sheet<'_>, at: usize, block: &mut Block) -> Option<(u8, Kind)> {
    let line = head(sheet.lines.get(at));
    if let Some(text) = line.strip_prefix("E ") {
        // With short tracebacks no other line says where it failed.
        if let Some(call) = block.last_call.take() {
            sheet.set(call, weight::FAULT, Kind::Frame);
        }
        if text.trim().is_empty() {
            return Some((weight::FAINT, Kind::Failure));
        }
        block.said += 1;
        let is_first = block.said <= SAID;
        let weight = if is_first {
            weight::DIFFERENCE
        } else {
            weight::CODE
        };
        return Some((weight, Kind::Failure));
    }
    if line.starts_with('>') {
        return Some((weight::CODE, Kind::Code));
    }
    if !line.starts_with(' ')
        && let Some((path, rest)) = place(line)
    {
        // `a.py:3: in f` and `a.py:3: ` are on the way to the place, and `a.py:3: ValueError` is it.
        let is_call = rest.trim().is_empty() || rest.trim_start().starts_with("in ");
        if is_library(path) {
            return Some((weight::PRINTED, Kind::Frame));
        }
        if !is_call {
            return Some((weight::FAULT, Kind::Frame));
        }
        block.calls += 1;
        block.last_call = Some(at);
        let is_first = block.calls <= MOST_CALLS;
        let weight = if is_first {
            weight::DETAIL
        } else {
            weight::FAINT
        };
        return Some((weight, Kind::Frame));
    }
    let mark = sheet.mark(at);
    if mark.kind == Kind::Frame || mark.kind == Kind::Code || mark.weight == weight::FAULT {
        return None;
    }
    let is_ruler = line.starts_with("_ _");
    let weight = if is_ruler {
        weight::FAINT
    } else {
        weight::PLAIN
    };
    Some((weight, Kind::Code))
}
