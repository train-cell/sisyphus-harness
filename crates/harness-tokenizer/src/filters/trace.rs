//! Stack traces of Python, JavaScript, Java, Rust and Go. The message and the frames in files of the project say where to look.
//! The frames of libraries say how the program came there, and they are only counted.

use super::sheet::{Kind, Sheet, weight};
use super::signs::{head, is_library, place};

/// So many frames of the project in a row are shown. An endless recursion has thousands of them.
const MOST_OWN: usize = 6;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Frame {
    /// `  File "a.py", line 3, in f`, with the code below it. The message comes after the last one.
    Python,
    /// `    at f (a.js:3:4)`. The message stands before the first one.
    At,
    /// A tabulator and `/a/b.go:3 +0x1d`, below the name of its function. In the report of a race there are spaces before it.
    Go,
}

fn frame_of(line: &str) -> Option<Frame> {
    let line = head(line);
    let text = line.trim_start();
    if text.len() == line.len() {
        return None;
    }
    if text.starts_with("File \"") && text.contains("\", line ") {
        return Some(Frame::Python);
    }
    if let Some(rest) = text.strip_prefix("at ") {
        let is_place = rest.contains(':') && rest.bytes().any(|byte| byte.is_ascii_digit());
        return (is_place || rest.ends_with(')')).then_some(Frame::At);
    }
    let is_go = (line.starts_with('\t') || line.contains(" +0x"))
        && place(text).is_some_and(|(path, _)| path.ends_with(".go"));
    is_go.then_some(Frame::Go)
}

pub(super) fn is_sign(line: &str) -> bool {
    frame_of(line).is_some()
}

pub(super) fn mark(sheet: &mut Sheet<'_>) {
    let mut before: Option<Frame> = None;
    let mut own = 0;
    let mut is_own = false;
    for at in 0..sheet.len() {
        let line = sheet.lines.get(at);
        let Some(frame) = frame_of(line) else {
            match before {
                // `  [Previous line repeated 996 more times]` and `    ... 3 lines matching cause stack trace ...`
                Some(Frame::Python) if line.starts_with("  [Previous line ") => {
                    sheet.set(at, weight::FAINT, Kind::Frame);
                }
                Some(Frame::At) if line.trim_start().starts_with("... ") => {
                    sheet.set(at, weight::FAINT, Kind::Frame);
                }
                Some(Frame::Python) if line.starts_with("    ") => {
                    let weight = if is_own { weight::CODE } else { weight::FAINT };
                    sheet.set(at, weight, Kind::Code);
                }
                Some(Frame::Python) if !line.starts_with(' ') => {
                    sheet.set(at, weight::FAULT, Kind::Error);
                    before = None;
                }
                // The name of the next function stands between two frames of Go.
                Some(Frame::Go) if !sheet.lines.begins_block(at) => {}
                _ => before = None,
            }
            continue;
        };
        if before.is_none() {
            own = 0;
            if frame == Frame::At && at > 0 {
                sheet.set(at - 1, weight::FAULT, Kind::Error);
            }
        }
        is_own = !is_library(head(line));
        own += usize::from(is_own);
        is_own = is_own && own <= MOST_OWN;
        let weight = if is_own {
            weight::DETAIL
        } else {
            weight::FAINT
        };
        sheet.set(at, weight, Kind::Frame);
        if frame == Frame::Go && at > 0 {
            sheet.set(at - 1, weight, Kind::Frame);
        }
        before = Some(frame);
    }
}
