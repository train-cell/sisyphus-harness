//! What an output is. One look at every line, and the signs that only one program writes decide.

use super::Format;
use super::compiler::diagnostic;
use super::lines::Lines;
use super::log::is_log;
use super::{diff, tests_of, trace};

/// Two frames below each other are a trace. One can be a sentence.
const LEAST_FRAMES: usize = 2;

pub(super) fn format_of(lines: &Lines<'_>) -> Format {
    if diff::is_diff(lines) {
        return Format::Diff;
    }
    let mut has_diagnostic = false;
    let mut frames = 0;
    for at in 0..lines.len() {
        let line = lines.get(at);
        if tests_of::pytest::is_sign(line) {
            return Format::Pytest;
        }
        if tests_of::vitest::is_sign(line) {
            return Format::Vitest;
        }
        if tests_of::cargo::is_sign(line) {
            return Format::Cargo;
        }
        if tests_of::go::is_sign(line) {
            return Format::Go;
        }
        has_diagnostic = has_diagnostic || diagnostic(lines, at).is_some();
        frames += usize::from(trace::is_sign(line));
    }
    if has_diagnostic {
        Format::Compiler
    } else if frames >= LEAST_FRAMES {
        Format::Trace
    } else if is_log((0..lines.len()).map(|at| lines.get(at))) {
        Format::Log
    } else {
        Format::Text
    }
}
