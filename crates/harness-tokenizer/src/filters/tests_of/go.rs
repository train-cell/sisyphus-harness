//! `go test`, with and without `-v`. A check speaks through lines with its file and line. Without `-v` they come after its name,
//! with `-v` before it, and then the name says whether they matter.

use crate::filters::sheet::{Kind, Sheet, weight};
use crate::filters::signs::place;
use std::collections::HashMap;

/// So many lines of one message come first.
const MESSAGE: u32 = 12;

pub(in crate::filters) fn is_sign(line: &str) -> bool {
    let starts = ["=== RUN ", "--- FAIL: ", "--- PASS: ", "ok  \t", "FAIL\t"];
    starts.iter().any(|start| line.starts_with(start)) || line == RACE
}

fn is_end_of_program(line: &str) -> bool {
    line.starts_with("panic: ") || line.starts_with("fatal error: ")
}

const RACE: &str = "WARNING: DATA RACE";

/// `Read at 0x00c0000123a8 by goroutine 8:`, above the place of one side of a race.
fn is_side_of_race(line: &str) -> bool {
    let line = line.strip_prefix("Previous ").unwrap_or(line);
    let starts = ["Read at 0x", "Write at 0x", "read at 0x", "write at 0x"];
    starts.iter().any(|start| line.starts_with(start))
}

/// The name of a check, from the text behind `--- FAIL: ` or `=== RUN `.
fn name_in(text: &str) -> &str {
    text.split_ascii_whitespace().next().unwrap_or("")
}

pub(in crate::filters) fn mark(sheet: &mut Sheet<'_>) {
    let lines = sheet.lines;
    // What each check has said, until its result is known. The results of its parts come after all of them have spoken.
    let mut said: HashMap<&str, Vec<usize>> = HashMap::new();
    let mut speaks = "";
    let mut has_passed = false;
    let mut size = 0;
    for at in 0..lines.len() {
        let line = lines.get(at);
        let text = line.trim_start();
        if line.starts_with("FAIL\t") || line.starts_with("ok  \t") {
            // Here a package ends, and the next one can have checks with the same names.
            said.clear();
        }
        let (weight, kind) = if let Some(rest) = text.strip_prefix("--- FAIL: ") {
            (speaks, has_passed, size) = (name_in(rest), false, 0);
            said.remove(speaks);
            (weight::NAME, Kind::Failure)
        } else if let Some(rest) = text
            .strip_prefix("--- PASS: ")
            .or_else(|| text.strip_prefix("--- SKIP: "))
        {
            (speaks, has_passed) = (name_in(rest), true);
            for one in said.remove(speaks).unwrap_or_default() {
                sheet.set(one, weight::PLAIN, Kind::Printed);
            }
            (weight::NOISE, Kind::Passed)
        } else if let Some(rest) = line.strip_prefix("=== ") {
            let name = rest.split_once(' ').map_or("", |(_, rest)| name_in(rest));
            (speaks, has_passed, size) = (name, false, 0);
            (weight::NOISE, Kind::Step)
        } else if is_end_of_program(line) || line == RACE || is_side_of_race(line) {
            (weight::FAULT, Kind::Failure)
        } else if line.starts_with("FAIL\t") {
            (weight::TOTAL, Kind::Other)
        } else if line.starts_with("ok  \t") {
            (weight::FAINT, Kind::Passed)
        } else if line.starts_with("?   \t") {
            (weight::NOISE, Kind::Other)
        } else if text.len() < line.len() && sheet.mark(at).kind != Kind::Frame {
            if place(line).is_some_and(|(path, _)| path.ends_with("_test.go")) {
                size = 0;
            }
            if has_passed {
                sheet.set(at, weight::PLAIN, Kind::Printed);
                continue;
            }
            size += 1;
            said.entry(speaks).or_default().push(at);
            let is_first = size <= MESSAGE;
            let weight = if is_first {
                weight::DIFFERENCE
            } else {
                weight::CODE
            };
            (weight, Kind::Failure)
        } else {
            continue;
        };
        sheet.set(at, weight, kind);
    }
}
