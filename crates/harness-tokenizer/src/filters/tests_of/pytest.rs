//! pytest. A failing check has a heading, the code of the check, lines with `E` that say what differed, and its place.

use crate::filters::sheet::{Kind, Sheet, weight};
use crate::filters::signs::{head, is_library, place};

/// So many lines with `E` of one check come first.
const SAID: u32 = 12;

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
    /// The blocks of the failing checks, with the number of lines with `E` in this one.
    Block(u32),
    /// What a failing check has printed.
    Printed,
    /// One line for each failing check.
    Names,
    Warnings,
}

pub(in crate::filters) fn mark(sheet: &mut Sheet<'_>) {
    let mut part = Part::Run;
    let mut has_blocks = false;
    for at in 0..sheet.len() {
        let line = head(sheet.lines.get(at));
        if line.starts_with('=')
            && let Some(title) = framed(sheet.lines.get(at), '=')
        {
            let (weight, then) = match title {
                "FAILURES" | "ERRORS" => (weight::CODE, Part::Block(0)),
                "short test summary info" => (weight::FAINT, Part::Names),
                "test session starts" => (weight::PRINTED, Part::Run),
                "warnings summary" => (weight::PRINTED, Part::Warnings),
                _ => (weight::TOTAL, Part::Run),
            };
            sheet.set(at, weight, Kind::Other);
            part = then;
            continue;
        }
        let (weight, kind) = match part {
            Part::Run => of_run(line),
            Part::Names if line.starts_with("FAILED ") || line.starts_with("ERROR ") => {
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
            Part::Block(_) | Part::Printed
                if framed(line, '_').is_some_and(|name| !name.starts_with('_')) =>
            {
                has_blocks = true;
                part = Part::Block(0);
                (weight::NAME, Kind::Failure)
            }
            Part::Block(_) | Part::Printed if framed(line, '-').is_some() => {
                part = Part::Printed;
                (weight::PRINTED, Kind::Printed)
            }
            Part::Printed => (weight::PRINTED, Kind::Printed),
            Part::Block(said) => {
                let found = of_block(line, said);
                if found.0 == weight::DIFFERENCE {
                    part = Part::Block(said + 1);
                }
                found
            }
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
    let result = without_share.rsplit(' ').next().unwrap_or("");
    match result {
        "PASSED" => (weight::NOISE, Kind::Passed),
        "FAILED" | "ERROR" => (weight::PRINTED, Kind::Failure),
        "SKIPPED" | "XFAIL" | "XPASS" => (weight::FAINT, Kind::Other),
        _ if line.starts_with("collected ") => (weight::DETAIL, Kind::Other),
        _ if line.ends_with("%]") => (weight::FAINT, Kind::Step),
        _ => (weight::PLAIN, Kind::Other),
    }
}

/// A line in the block of a failing check.
fn of_block(line: &str, said: u32) -> (u8, Kind) {
    if let Some(text) = line.strip_prefix("E ") {
        return if text.trim().is_empty() {
            (weight::FAINT, Kind::Failure)
        } else if said < SAID {
            (weight::DIFFERENCE, Kind::Failure)
        } else {
            (weight::CODE, Kind::Failure)
        };
    }
    if line.starts_with('>') {
        return (weight::CODE, Kind::Code);
    }
    if !line.starts_with(' ')
        && let Some((path, _)) = place(line)
    {
        let weight = if is_library(path) {
            weight::PRINTED
        } else {
            weight::FAULT
        };
        return (weight, Kind::Frame);
    }
    let is_ruler = line.starts_with("_ _");
    let weight = if is_ruler {
        weight::FAINT
    } else {
        weight::PLAIN
    };
    (weight, Kind::Code)
}
