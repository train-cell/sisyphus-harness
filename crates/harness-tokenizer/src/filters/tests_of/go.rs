//! `go test`, with and without `-v`. A check speaks through lines with its file and line. Without `-v` they come after its name,
//! with `-v` before it, and then the name says whether they matter.

use crate::filters::sheet::{Kind, Sheet, weight};
use crate::filters::signs::place;

/// So many lines of one message come first.
const MESSAGE: u32 = 12;

pub(in crate::filters) fn is_sign(line: &str) -> bool {
    let starts = ["=== RUN ", "--- FAIL: ", "--- PASS: ", "ok  \t", "FAIL\t"];
    starts.iter().any(|start| line.starts_with(start))
}

pub(in crate::filters) fn mark(sheet: &mut Sheet<'_>) {
    // What the running check has said, until its result is known.
    let mut said: Vec<usize> = Vec::new();
    let mut size = 0;
    for at in 0..sheet.len() {
        let line = sheet.lines.get(at);
        let text = line.trim_start();
        let (weight, kind) = if text.starts_with("--- FAIL: ") {
            said.clear();
            size = 0;
            (weight::NAME, Kind::Failure)
        } else if text.starts_with("--- PASS: ") || text.starts_with("--- SKIP: ") {
            for one in said.drain(..) {
                sheet.set(one, weight::PLAIN, Kind::Printed);
            }
            (weight::NOISE, Kind::Passed)
        } else if line.starts_with("=== ") {
            said.clear();
            size = 0;
            (weight::NOISE, Kind::Step)
        } else if line.starts_with("panic: ") || line.starts_with("fatal error: ") {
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
            size += 1;
            said.push(at);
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
