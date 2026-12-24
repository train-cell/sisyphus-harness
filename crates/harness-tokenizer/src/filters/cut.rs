//! A format that nobody here knows, or one whose filter costs more than it saves. The beginning says what ran and the end says how
//! it went, so both stay. The mark says plainly that nobody has looked at the middle, and where in it a word speaks of an error.

use super::letters::shortened;
use super::lines::Lines;
use super::signs::{Level, level};
use super::{Filtered, Format, LeftOut};
use std::borrow::Cow;

/// The mark with its numbers, and the ends of the lines around it.
const MARK: usize = 200;

/// Why no filter has chosen the lines.
pub(super) const UNKNOWN: &str = "The format is unknown";
pub(super) const DEARER: &str = "A filter would have cost more";

pub(super) fn both_ends(lines: &Lines<'_>, room: usize, why: &str) -> Filtered {
    let len = lines.len();
    let done = |text: String, shown: usize| Filtered {
        format: Format::Text,
        is_whole: text == lines.text,
        text,
        lines: len as u64,
        shown: shown as u64,
        left_out: if shown == len {
            Vec::new()
        } else {
            vec![LeftOut {
                what: "lines that nobody has looked at".to_owned(),
                count: (len - shown) as u64,
            }]
        },
    };
    if lines.text.len() <= room {
        return done(lines.text.to_owned(), len);
    }
    let room = room - MARK;
    // No line may take more than half of the room, so the other end has a place too.
    let show = |at: usize| match shortened(lines.get(at), room / 2) {
        Some(short) => Cow::Owned(short),
        None => Cow::Borrowed(lines.get(at)),
    };
    // The end gets more, because it says how it went.
    let for_head = room * 2 / 5;
    let mut size = 0;
    let mut fits = |at: usize, most: usize| {
        let line = show(at);
        let is_in = size + line.len() < most;
        if is_in {
            size += line.len() + 1;
        }
        is_in.then_some(line)
    };
    let mut head: Vec<_> = (0..len).map_while(|at| fits(at, for_head)).collect();
    let mut tail: Vec<_> = (head.len()..len)
        .rev()
        .map_while(|at| fits(at, room))
        .collect();
    if head.is_empty() && tail.len() < len {
        head.extend(fits(0, room));
    }
    tail.reverse();
    let shown = head.len() + tail.len();
    if shown < len {
        head.push(Cow::Owned(mark(lines, head.len(), len - tail.len(), why)));
    }
    head.append(&mut tail);
    done(head.join("\n"), shown)
}

/// Of a text with nothing to see in it: spaces, orders to a terminal and signs that are no letters.
pub(super) fn without_letters(bytes: usize) -> Filtered {
    Filtered {
        format: Format::Text,
        text: format!("[{bytes} bytes left out. A terminal shows no letter of them.]"),
        is_whole: false,
        lines: 0,
        shown: 0,
        left_out: Vec::new(),
    }
}

fn mark(lines: &Lines<'_>, from: usize, to: usize, why: &str) -> String {
    let (first, last) = (lines.number(from), lines.number(to - 1));
    let speaks = (from..to).find(|at| level(lines.get(*at)) >= Level::Trouble);
    let hint = speaks.map_or(String::new(), |at| {
        format!(" An error is spoken of in line {}.", lines.number(at))
    });
    format!("[lines {first}-{last} left out. {why}, so nobody has looked at them.{hint}]")
}
