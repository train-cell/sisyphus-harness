//! An output as a person would see it at a terminal: without colors, and of a line that was written over again and again only
//! what stood there at the end. What a terminal does not show is counted, so that nobody takes the rest for the whole. The numbers
//! of the lines are those of the whole text, because somebody will read on there.

use std::borrow::Cow;
use std::iter::Peekable;
use std::str::Chars;

const ESCAPE: char = '\u{1b}';
const BELL: char = '\u{7}';

/// A text without the signs that a terminal obeys.
#[derive(Debug)]
pub(super) struct Clean<'a> {
    pub(super) text: Cow<'a, str>,
    /// Texts that were written over, and texts in an order that has no end.
    pub(super) hidden: u64,
    /// There were signs that are neither letters nor orders. Some programs put them between two values.
    pub(super) has_lost_signs: bool,
}

/// Line ends and tabulators stay. In a text without any other line end `\r` is one, as in the files of an old Mac.
pub(super) fn clean(text: &str) -> Clean<'_> {
    let is_sign = |byte: u8| byte < 0x20 && byte != b'\n' && byte != b'\t' || byte == 0x7f;
    let has_sign = text.bytes().any(is_sign) || text.contains(is_high_control);
    if !has_sign {
        return Clean {
            text: Cow::Borrowed(text),
            hidden: 0,
            has_lost_signs: false,
        };
    }
    let end = if text.contains('\n') { '\n' } else { '\r' };
    let mut out = String::with_capacity(text.len());
    let mut hidden = 0;
    let mut has_lost_signs = false;
    let mut line = 0;
    let mut returns = false;
    let mut rest = text.chars().peekable();
    while let Some(sign) = rest.next() {
        match sign {
            _ if sign == end => {
                out.push('\n');
                line = out.len();
                returns = false;
            }
            '\r' => returns = true,
            ESCAPE => hidden += u64::from(hides_text(&mut rest, end)),
            // A bell, a step back, a new page and another set of letters.
            BELL | '\u{8}' | '\u{c}' | '\u{e}' | '\u{f}' => {}
            _ if sign.is_control() && sign != '\t' => has_lost_signs = true,
            _ => {
                if returns {
                    hidden += u64::from(!out[line..].trim().is_empty());
                    out.truncate(line);
                    returns = false;
                }
                out.push(sign);
            }
        }
    }
    Clean {
        text: Cow::Owned(out),
        hidden,
        has_lost_signs,
    }
}

fn is_high_control(sign: char) -> bool {
    ('\u{80}'..='\u{9f}').contains(&sign)
}

/// Skips an order to the terminal. One without an end stops at the end of its line, so it never hides what comes after it. The
/// answer says whether a text stood in one without an end.
fn hides_text(rest: &mut Peekable<Chars<'_>>, end: char) -> bool {
    match rest.peek() {
        Some('[') => {
            rest.next();
            while let Some(sign) = rest.next_if(|sign| (' '..='~').contains(sign)) {
                if ('@'..='~').contains(&sign) {
                    break;
                }
            }
        }
        Some(']' | 'P' | 'X' | '^' | '_') => {
            rest.next();
            return hides_data(rest, end);
        }
        Some(' '..='/') => {
            while rest.next_if(|sign| (' '..='/').contains(sign)).is_some() {}
            rest.next_if(|sign| ('0'..='~').contains(sign));
        }
        _ => {
            rest.next_if(|sign| ('0'..='~').contains(sign));
        }
    }
    false
}

/// A title, a link or data. It ends with a bell or with the sign ESC \. Another order before that says that the end is missing.
fn hides_data(rest: &mut Peekable<Chars<'_>>, end: char) -> bool {
    let mut has_text = false;
    while let Some(sign) = rest.next_if(|sign| *sign != end && *sign != ESCAPE) {
        if sign == BELL {
            return false;
        }
        has_text = has_text || !(sign.is_whitespace() || sign.is_control());
    }
    let mut ahead = rest.clone();
    if ahead.next() == Some(ESCAPE) && ahead.next() == Some('\\') {
        *rest = ahead;
        return false;
    }
    has_text
}

#[derive(Debug, Clone, Copy)]
struct Line {
    start: usize,
    end: usize,
    number: u32,
}

/// The lines that are not empty.
#[derive(Debug)]
pub(super) struct Lines<'a> {
    pub(super) text: &'a str,
    index: Vec<Line>,
}

impl<'a> Lines<'a> {
    pub(super) fn of(text: &'a str) -> Self {
        let mut index = Vec::new();
        let mut start = 0;
        for (at, line) in text.split('\n').enumerate() {
            let end = start + line.len();
            if !line.trim_ascii().is_empty() {
                let number = u32::try_from(at + 1).unwrap_or(u32::MAX);
                index.push(Line { start, end, number });
            }
            start = end + 1;
        }
        Self { text, index }
    }

    pub(super) fn len(&self) -> usize {
        self.index.len()
    }

    pub(super) fn get(&self, at: usize) -> &'a str {
        self.index
            .get(at)
            .map_or("", |line| &self.text[line.start..line.end])
    }

    /// Its number in the whole text, from 1.
    pub(super) fn number(&self, at: usize) -> u32 {
        self.index.get(at).map_or(0, |line| line.number)
    }

    /// Whether an empty line, or nothing at all, stands before it.
    pub(super) fn begins_block(&self, at: usize) -> bool {
        at == 0 || self.number(at) > self.number(at - 1) + 1
    }
}
