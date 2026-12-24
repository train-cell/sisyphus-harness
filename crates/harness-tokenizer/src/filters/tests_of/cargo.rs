//! `cargo test`. A failing check prints the place of its panic and then the message with both sides.

use crate::filters::sheet::{Kind, Sheet, weight};
use crate::filters::signs::head;

/// So many lines of one message come first.
const MESSAGE: u32 = 12;

pub(in crate::filters) fn is_sign(line: &str) -> bool {
    let is_count = line
        .strip_prefix("running ")
        .is_some_and(|rest| rest.ends_with(" tests") || rest.ends_with(" test"));
    is_count || line.starts_with("test result: ") || outcome(line).is_some()
}

/// `ok`, `FAILED` or `ignored`, from `test a::b ... ok`.
fn outcome(line: &str) -> Option<&str> {
    let (_, outcome) = line.strip_prefix("test ")?.rsplit_once(" ... ")?;
    let outcome = outcome.split([' ', ',']).next()?;
    matches!(outcome, "ok" | "FAILED" | "ignored").then_some(outcome)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Part {
    Run,
    /// What a failing check has printed.
    Printed,
    /// The message, with the number of its lines so far.
    Message(u32),
    /// The names of all failing checks once more.
    Names,
}

pub(in crate::filters) fn mark(sheet: &mut Sheet<'_>) {
    let mut part = Part::Run;
    // A check that gives back an error prints it as its last line, and nothing panics.
    let mut given_back = None;
    for at in 0..sheet.len() {
        let line = sheet.lines.get(at);
        let is_block = part == Part::Printed;
        let next = |weight, kind, part| (Some((weight, kind)), part);
        let (found, then) = if let Some(outcome) = outcome(line) {
            match outcome {
                "ok" => next(weight::NOISE, Kind::Passed, Part::Run),
                "FAILED" => next(weight::PRINTED, Kind::Failure, Part::Run),
                _ => next(weight::FAINT, Kind::Other, Part::Run),
            }
        } else if line.starts_with("test result: ") {
            let is_good = line.starts_with("test result: ok");
            let weight = if is_good {
                weight::WARNING
            } else {
                weight::TOTAL
            };
            next(weight, Kind::Other, Part::Run)
        } else if line.starts_with("---- ") && line.ends_with(" ----") {
            next(weight::NAME, Kind::Failure, Part::Printed)
        } else if line.starts_with("thread '") && head(line).contains(" panicked at ") {
            next(weight::FAULT, Kind::Failure, Part::Message(0))
        } else if line.starts_with("note: run with `RUST_BACKTRACE") {
            next(weight::NOISE, Kind::Other, Part::Printed)
        } else if line.starts_with("  process didn't exit successfully: ") {
            next(weight::FAULT, Kind::Failure, Part::Run)
        } else if line == "failures:" {
            next(weight::FAINT, Kind::Other, Part::Names)
        } else if line.trim_start().starts_with("Running ") || line.starts_with("running ") {
            next(weight::PRINTED, Kind::Step, Part::Run)
        } else {
            match part {
                Part::Run => (None, part),
                Part::Printed => next(weight::PRINTED, Kind::Printed, part),
                Part::Names => next(weight::FAINT, Kind::Failure, part),
                Part::Message(size) if size < MESSAGE => {
                    next(weight::DIFFERENCE, Kind::Failure, Part::Message(size + 1))
                }
                Part::Message(_) => next(weight::CODE, Kind::Failure, part),
            }
        };
        // A frame of a backtrace keeps the weight that the trace gave it.
        if let Some((weight, kind)) = found
            && sheet.mark(at).kind != Kind::Frame
        {
            sheet.set(at, weight, kind);
        }
        part = then;
        if part != Part::Printed || line.starts_with("---- ") {
            let is_over = !matches!(part, Part::Message(_));
            if let Some(error) = given_back.take_if(|_| is_block && is_over) {
                sheet.set(error, weight::FAULT, Kind::Failure);
            }
            given_back = None;
        } else if line.starts_with("Error: ") {
            given_back = Some(at);
        }
    }
}
