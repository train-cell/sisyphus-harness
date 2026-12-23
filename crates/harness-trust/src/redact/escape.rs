//! What one escape in a text stands for: `%2F`, `\\n`, `\\x41`, `\\u0041`, and two of the last kind for one letter.

/// No escape is longer: `\\ud83d\\ude00`.
pub(super) const LONGEST: usize = 12;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Escape {
    None,
    /// The text ends in the middle of one.
    Cut,
    /// The bytes, their number, and the length of the escape.
    Bytes([u8; 4], usize, usize),
    /// A line break and its length, written in any way.
    Line(usize),
}

/// Hexadecimal digits that stand in an escape.
enum Number {
    None,
    Cut,
    Some(u32),
}

fn number(text: &[u8], count: usize) -> Number {
    let mut found = 0;
    for at in 0..count {
        let Some(byte) = text.get(at) else {
            return Number::Cut;
        };
        let Some(digit) = char::from(*byte).to_digit(16) else {
            return Number::None;
        };
        found = found * 16 + digit;
    }
    Number::Some(found)
}

fn letter(letter: char, length: usize) -> Escape {
    if matches!(letter, '\n' | '\r') {
        return Escape::Line(length);
    }
    let mut bytes = [0; 4];
    let count = letter.encode_utf8(&mut bytes).len();
    Escape::Bytes(bytes, count, length)
}

/// One byte in two digits, after the sign for it.
fn byte(text: &[u8], start: usize) -> Escape {
    match number(&text[start..], 2) {
        Number::None => Escape::None,
        Number::Cut => Escape::Cut,
        Number::Some(10 | 13) => Escape::Line(start + 2),
        Number::Some(number) => u8::try_from(number).map_or(Escape::None, |byte| {
            Escape::Bytes([byte, 0, 0, 0], 1, start + 2)
        }),
    }
}

/// A letter in four digits, or in two escapes of four.
fn unicode(text: &[u8]) -> Escape {
    let high = match number(&text[2..], 4) {
        Number::None => return Escape::None,
        Number::Cut => return Escape::Cut,
        Number::Some(number) => number,
    };
    if !(0xd800..0xdc00).contains(&high) {
        return char::from_u32(high).map_or(Escape::None, |found| letter(found, 6));
    }
    let next = &text[6..];
    if next.len() < 2 && b"\\u".starts_with(next) {
        return Escape::Cut;
    }
    if !next.starts_with(b"\\u") {
        return Escape::None;
    }
    match number(&next[2..], 4) {
        Number::Cut => Escape::Cut,
        Number::Some(low @ 0xdc00..=0xdfff) => {
            char::from_u32(0x1_0000 + ((high - 0xd800) << 10) + (low - 0xdc00))
                .map_or(Escape::None, |found| letter(found, LONGEST))
        }
        Number::None | Number::Some(_) => Escape::None,
    }
}

/// Reads one escape at the beginning of a text that is not empty.
pub(super) fn read(text: &[u8]) -> Escape {
    match (text[0], text.get(1)) {
        (b'\n' | b'\r', _) => Escape::Line(1),
        (b'%', _) => byte(text, 1),
        (b'\\', None) => Escape::Cut,
        (b'\\', Some(b'n' | b'r')) => Escape::Line(2),
        (b'\\', Some(b'x')) => byte(text, 2),
        (b'\\', Some(b'u')) => unicode(text),
        (b'\\', Some(own @ (b'\\' | b'/' | b'"' | b'\''))) => Escape::Bytes([*own, 0, 0, 0], 1, 2),
        _ => Escape::None,
    }
}
