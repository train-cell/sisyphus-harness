//! An edit that names the old text itself. It has to stand in the file exactly as often as the edit says, usually once.

use crate::change::Change;
use crate::error::{Code, EditError, Result};
use crate::text::{Ending, Text, new_lines};

/// The text of the file with one newline between lines, and the place where each line begins in it.
struct Joined {
    bytes: Vec<u8>,
    starts: Vec<usize>,
}

impl Joined {
    fn of(text: &Text<'_>) -> Self {
        let (mut bytes, mut starts) = (Vec::new(), Vec::new());
        for line in &text.lines {
            starts.push(bytes.len());
            bytes.extend_from_slice(line.content);
            if line.ending != Ending::None {
                bytes.push(b'\n');
            }
        }
        // Behind the last ending begins a line that is not there. Its number is the number of lines.
        if text.ends_with_newline() {
            starts.push(bytes.len());
        }
        Self { bytes, starts }
    }

    fn line_of(&self, place: usize) -> usize {
        self.starts.partition_point(|start| *start <= place) - 1
    }

    /// Where a line ends, without its newline.
    fn end_of(&self, line: usize) -> usize {
        self.starts
            .get(line + 1)
            .map_or(self.bytes.len(), |next| next - 1)
    }
}

fn places(bytes: &[u8], old: &[u8]) -> Vec<usize> {
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(first) = bytes[from..].iter().position(|byte| *byte == old[0]) {
        from += first;
        if bytes[from..].starts_with(old) {
            found.push(from);
        }
        from += 1;
    }
    found
}

fn without_spaces(text: &[u8]) -> Vec<u8> {
    let kept = text.iter().copied();
    kept.filter(|byte| !byte.is_ascii_whitespace()).collect()
}

/// The change for `old` → `new`. `times` is how often `old` has to stand in the file; every one of them is replaced.
pub(crate) fn changes(
    text: &Text<'_>,
    old: &str,
    new: &str,
    times: usize,
    part: usize,
) -> Result<Vec<Change>> {
    let old = old.replace("\r\n", "\n");
    let new = new.replace("\r\n", "\n");
    if old.is_empty() || times == 0 {
        return Err(EditError::new(
            Code::Invalid,
            "the old text is empty; put new lines in with an insert",
        ));
    }
    if old == new {
        return Err(EditError::new(
            Code::Invalid,
            "the old and the new text are the same",
        ));
    }
    let joined = Joined::of(text);
    let found = places(&joined.bytes, old.as_bytes());
    if found.len() != times {
        return Err(not_so_often(text, &joined, &found, &old, times));
    }
    if found.windows(2).any(|pair| pair[1] - pair[0] < old.len()) {
        return Err(EditError::new(
            Code::Overlap,
            "the places of the old text overlap each other",
        ));
    }
    let mut changes: Vec<Change> = Vec::new();
    // Places on the same line are one change, so the text of the line is made from all of them.
    let mut group: Vec<usize> = Vec::new();
    let mut last = 0;
    for place in found {
        let first = joined.line_of(place);
        if !group.is_empty() && first > last {
            changes.push(change(text, &joined, &group, last, (&old, &new), part));
            group.clear();
        }
        group.push(place);
        last = joined.line_of(place + old.len());
    }
    changes.push(change(text, &joined, &group, last, (&old, &new), part));
    Ok(changes)
}

fn change(
    text: &Text<'_>,
    joined: &Joined,
    places: &[usize],
    last: usize,
    (old, new): (&str, &str),
    part: usize,
) -> Change {
    let from = joined.line_of(places[0]);
    let mut at = joined.starts[from];
    let mut lines = Vec::new();
    for place in places {
        lines.extend_from_slice(&joined.bytes[at..*place]);
        lines.extend_from_slice(new.as_bytes());
        at = place + old.len();
    }
    lines.extend_from_slice(&joined.bytes[at..joined.end_of(last).max(at)]);
    let is_behind = last == text.lines.len();
    let mut new: Vec<Vec<u8>> = lines
        .split(|byte| *byte == b'\n')
        .map(<[u8]>::to_vec)
        .collect();
    // The line behind the last ending is not there, and what is left of it is nothing.
    if is_behind && new.last().is_some_and(Vec::is_empty) {
        new.pop();
    }
    Change {
        from,
        to: (last + 1).min(text.lines.len()),
        new,
        part,
    }
}

fn not_so_often(
    text: &Text<'_>,
    joined: &Joined,
    found: &[usize],
    old: &str,
    times: usize,
) -> EditError {
    let message = if found.is_empty() {
        let asked = without_spaces(old.as_bytes());
        let is_near =
            !asked.is_empty() && !places(&without_spaces(&joined.bytes), &asked).is_empty();
        let first = new_lines(old).into_iter().find(|line| !line.is_empty());
        let begins = first.and_then(|line| {
            let line = line.trim_ascii();
            let at = text
                .lines
                .iter()
                .position(|own| own.content.trim_ascii() == line)?;
            Some(at + 1)
        });
        match (is_near, begins) {
            (true, Some(line)) => format!(
                "the old text is not in the file. It is there with other spaces or line breaks, from line {line} on"
            ),
            (true, None) => {
                "the old text is not in the file. It is there with other spaces or line breaks"
                    .to_owned()
            }
            (false, Some(line)) => format!(
                "the old text is not in the file. Its first line stands at line {line}, and then it goes on differently"
            ),
            (false, None) => "the old text is not in the file".to_owned(),
        }
    } else {
        let lines: Vec<String> = found
            .iter()
            .take(8)
            .map(|place| (joined.line_of(*place) + 1).to_string())
            .collect();
        format!(
            "the old text stands in the file {} times (lines {}{}) and not {times}. Name more of the text around it, or say how often",
            found.len(),
            lines.join(", "),
            if found.len() > 8 { ", …" } else { "" }
        )
    };
    EditError::new(Code::NoMatch, message)
}
