//! A file as lines. Every byte is kept: the mark at the start, the ending of each line, and whether the last line has one.

use crate::error::{Code, EditError, Result};
use sha2::{Digest, Sha256};
use std::fmt::Write as _;

const BOM: &[u8] = b"\xEF\xBB\xBF";

/// The name of a version of a file: its SHA-256.
#[must_use]
pub fn digest(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        // Writing into a String cannot fail.
        let _ = write!(text, "{byte:02x}");
    }
    text
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Ending {
    None,
    Lf,
    CrLf,
}

impl Ending {
    pub(crate) const fn bytes(self) -> &'static [u8] {
        match self {
            Self::None => b"",
            Self::Lf => b"\n",
            Self::CrLf => b"\r\n",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Line<'a> {
    /// Without its ending.
    pub(crate) content: &'a [u8],
    pub(crate) ending: Ending,
}

#[derive(Debug)]
pub(crate) struct Text<'a> {
    pub(crate) has_bom: bool,
    pub(crate) lines: Vec<Line<'a>>,
    pub(crate) is_utf8: bool,
}

impl<'a> Text<'a> {
    pub(crate) fn read(bytes: &'a [u8]) -> Result<Self> {
        if bytes.contains(&0) {
            return Err(EditError::new(
                Code::Encoding,
                "the file has zero bytes, so it is no text that can be edited here",
            ));
        }
        let has_bom = bytes.starts_with(BOM);
        let body = if has_bom { &bytes[BOM.len()..] } else { bytes };
        let lines = body
            .split_inclusive(|byte| *byte == b'\n')
            .map(|line| {
                let (content, ending) = if let Some(content) = line.strip_suffix(b"\r\n") {
                    (content, Ending::CrLf)
                } else if let Some(content) = line.strip_suffix(b"\n") {
                    (content, Ending::Lf)
                } else {
                    (line, Ending::None)
                };
                Line { content, ending }
            })
            .collect();
        Ok(Self {
            has_bom,
            lines,
            is_utf8: std::str::from_utf8(body).is_ok(),
        })
    }

    /// False only for a file whose last line has no ending. An empty file gets one when something is written into it.
    pub(crate) fn ends_with_newline(&self) -> bool {
        self.lines
            .last()
            .is_none_or(|line| line.ending != Ending::None)
    }

    /// The ending that a new line gets when it is put before the line `at`: the one of the nearest line that has any.
    pub(crate) fn ending_near(&self, at: usize) -> Ending {
        let (before, after) = self.lines.split_at(at);
        let mut nearest = before.iter().rev().chain(after).map(|line| line.ending);
        nearest
            .find(|ending| *ending != Ending::None)
            .unwrap_or(Ending::Lf)
    }

    pub(crate) fn mark(&self) -> &'static [u8] {
        if self.has_bom { BOM } else { b"" }
    }

    pub(crate) fn content(&self, at: usize) -> &'a [u8] {
        self.lines[at].content
    }
}

/// The lines of a new text. One newline at its end belongs to the last line, and a return before a newline is no part of it: the
/// file decides which endings it has.
pub(crate) fn new_lines(text: &str) -> Vec<Vec<u8>> {
    let text = text.strip_suffix('\n').unwrap_or(text);
    text.split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line).as_bytes().to_vec())
        .collect()
}
