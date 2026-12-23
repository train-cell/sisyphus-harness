//! What every kind of edit comes down to: some lines of the file give way to some new ones.

use crate::error::{Code, EditError, Result};
use crate::text::{Ending, Text};

/// The lines from `from` up to `to`, which stays, become `new`. With `from == to` the new lines go in between.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Change {
    pub(crate) from: usize,
    pub(crate) to: usize,
    /// Each without its ending.
    pub(crate) new: Vec<Vec<u8>>,
    /// The number of the part of the edit that wants this, for a message.
    pub(crate) part: usize,
}

/// Puts the changes in the order of the file and refuses two that touch the same lines. New lines for the same place stay in the
/// order of the edit.
pub(crate) fn in_order(mut changes: Vec<Change>) -> Result<Vec<Change>> {
    changes.sort_by_key(|change| (change.from, change.to));
    for pair in changes.windows(2) {
        let [one, next] = pair else { continue };
        if next.from < one.to {
            return Err(EditError::new(
                Code::Overlap,
                format!(
                    "part {} and part {} of the edit touch the same lines ({} to {})",
                    one.part.min(next.part) + 1,
                    one.part.max(next.part) + 1,
                    next.from + 1,
                    one.to
                ),
            ));
        }
    }
    Ok(changes)
}

/// Leaves out the lines at both ends of a change that are the same before and after.
pub(crate) fn trimmed(text: &Text<'_>, change: &Change) -> Change {
    let Change {
        mut from, mut to, ..
    } = *change;
    let mut new = change.new.as_slice();
    while from < to && new.first().is_some_and(|line| line == text.content(from)) {
        from += 1;
        new = &new[1..];
    }
    while from < to && new.last().is_some_and(|line| line == text.content(to - 1)) {
        to -= 1;
        new = &new[..new.len() - 1];
    }
    Change {
        from,
        to,
        new: new.to_vec(),
        part: change.part,
    }
}

/// The bytes of the file after the changes. `ends_with_newline` says whether the last line has an ending then.
pub(crate) fn written(text: &Text<'_>, changes: &[Change], ends_with_newline: bool) -> Vec<u8> {
    let mut lines: Vec<(&[u8], Ending)> = Vec::with_capacity(text.lines.len());
    let mut at = 0;
    let kept = |range: std::ops::Range<usize>| {
        let of = text.lines[range].iter();
        of.map(|line| (line.content, line.ending))
    };
    for change in changes {
        lines.extend(kept(at..change.from));
        let near = text.ending_near(change.from);
        for (nth, line) in change.new.iter().enumerate() {
            // A line that takes the place of another one takes its ending too.
            let before = text.lines[change.from..change.to].get(nth);
            let ending = before.map_or(near, |line| line.ending);
            lines.push((line, ending));
        }
        at = change.to;
    }
    lines.extend(kept(at..text.lines.len()));
    let mut bytes = text.mark().to_vec();
    let last = lines.len().saturating_sub(1);
    for (nth, (content, ending)) in lines.iter().enumerate() {
        bytes.extend_from_slice(content);
        let ending = match ending {
            _ if nth == last && !ends_with_newline => Ending::None,
            Ending::None => text.ending_near(text.lines.len()),
            ending => *ending,
        };
        bytes.extend_from_slice(ending.bytes());
    }
    bytes
}
