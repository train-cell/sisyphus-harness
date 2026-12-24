//! An output as a person would see it at a terminal: without colors, and of a line that was written over again and again only
//! what stood there at the end. The numbers of the lines are those of the whole text, because somebody will read on there.

use std::borrow::Cow;

const ESCAPE: char = '\u{1b}';
const BELL: char = '\u{7}';

/// Without the signs that a terminal obeys. Line ends and tabulators stay.
pub(super) fn clean(text: &str) -> Cow<'_, str> {
    let is_sign = |byte: u8| byte < 0x20 && byte != b'\n' && byte != b'\t' || byte == 0x7f;
    let has_sign = text.bytes().any(is_sign) || text.contains(is_high_control);
    if !has_sign {
        return Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len());
    let mut line = 0;
    let mut returns = false;
    let mut rest = text.chars().peekable();
    while let Some(sign) = rest.next() {
        match sign {
            '\n' => {
                out.push('\n');
                line = out.len();
                returns = false;
            }
            '\r' => returns = true,
            ESCAPE => skip_order(&mut rest),
            _ if sign.is_control() && sign != '\t' => {}
            _ => {
                if returns {
                    out.truncate(line);
                    returns = false;
                }
                out.push(sign);
            }
        }
    }
    Cow::Owned(out)
}

fn is_high_control(sign: char) -> bool {
    ('\u{80}'..='\u{9f}').contains(&sign)
}

/// Skips an order to the terminal. One without an end stops at the end of its line, so it never hides what comes after it.
fn skip_order(rest: &mut std::iter::Peekable<std::str::Chars<'_>>) {
    match rest.peek() {
        Some('[') => {
            rest.next();
            while let Some(sign) = rest.next_if(|sign| (' '..='~').contains(sign)) {
                if ('@'..='~').contains(&sign) {
                    return;
                }
            }
        }
        // A title, a link or data. It ends with a bell or with the sign ESC \.
        Some(']' | 'P' | 'X' | '^' | '_') => {
            while let Some(sign) = rest.next_if(|sign| *sign != '\n') {
                if sign == BELL {
                    return;
                }
                if sign == ESCAPE {
                    rest.next_if(|sign| *sign == '\\');
                    return;
                }
            }
        }
        Some(' '..='/') => {
            while rest.next_if(|sign| (' '..='/').contains(sign)).is_some() {}
            rest.next_if(|sign| ('0'..='~').contains(sign));
        }
        _ => {
            rest.next_if(|sign| ('0'..='~').contains(sign));
        }
    }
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
