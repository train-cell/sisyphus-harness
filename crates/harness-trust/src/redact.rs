//! Takes secrets out of a stream of text (Appendix B, "Redaction"): output, logs, traces and messages of a channel.
//!
//! It finds a secret and every beginning of it as plain text, percent-encoded, with the escapes of JSON, in hexadecimal and in
//! both kinds of base64, also inside a longer encoded text and over line breaks. The answer does not depend on how the text is
//! cut: what could still become a secret is held back until it is clear.

use crate::secrets::Secret;
use serde_json::Value;
use std::collections::BTreeSet;
use std::fmt;
use std::sync::Arc;
use zeroize::{Zeroize, Zeroizing};

const MARK: &[u8] = b"***";
/// So many bytes of a secret can stay. They are the public part of most keys, like `sk-ant-`.
const PUBLIC: usize = 7;

/// The bytes that fit at one place of a pattern.
#[derive(Clone, Copy)]
struct Fits([u64; 4]);

impl Fits {
    const NONE: Self = Self([0; 4]);

    fn add(&mut self, byte: u8) {
        self.0[usize::from(byte / 64)] |= 1 << (byte % 64);
    }

    fn has(self, byte: u8) -> bool {
        self.0[usize::from(byte / 64)] & (1 << (byte % 64)) != 0
    }

    fn of(bytes: &[u8]) -> Self {
        let mut found = Self::NONE;
        bytes.iter().for_each(|byte| found.add(*byte));
        found
    }
}

/// One form of one secret.
struct Pattern {
    steps: Vec<Fits>,
    /// So many steps are enough to say that this is the secret.
    enough: usize,
    /// An encoder may break the line inside.
    has_lines: bool,
}

impl Drop for Pattern {
    fn drop(&mut self) {
        self.steps.iter_mut().for_each(|step| step.0.zeroize());
    }
}

/// What one escape in the text stands for.
enum Escape {
    None,
    /// The text ends in the middle of one.
    Cut,
    Bytes([u8; 4], usize, usize),
    Line(usize),
}

fn digits(text: &[u8], count: usize) -> Option<Option<u32>> {
    let end = text.len().min(count);
    if !text[..end].iter().all(u8::is_ascii_hexdigit) {
        return Some(None);
    }
    if end < count {
        return None;
    }
    let text = std::str::from_utf8(&text[..count]).ok()?;
    Some(u32::from_str_radix(text, 16).ok())
}

/// Reads one escape at the beginning of a text.
fn escape(text: &[u8]) -> Escape {
    let number = |start: usize, count: usize| match digits(&text[start..], count) {
        None => Err(Escape::Cut),
        Some(None) => Err(Escape::None),
        Some(Some(number)) => Ok(number),
    };
    let byte = |start: usize| match number(start, 2) {
        Ok(number) => u8::try_from(number).map_or(Escape::None, |byte| {
            Escape::Bytes([byte, 0, 0, 0], 1, start + 2)
        }),
        Err(other) => other,
    };
    match (text[0], text.get(1)) {
        (b'\n' | b'\r', _) => Escape::Line(1),
        (b'%', _) => byte(1),
        (b'\\', None) => Escape::Cut,
        (b'\\', Some(b'n' | b'r')) => Escape::Line(2),
        (b'\\', Some(b'x')) => byte(2),
        (b'\\', Some(b'u')) => match number(2, 4) {
            Err(other) => other,
            Ok(number) => char::from_u32(number).map_or(Escape::None, |letter| {
                let mut bytes = [0; 4];
                let length = letter.encode_utf8(&mut bytes).len();
                Escape::Bytes(bytes, length, 6)
            }),
        },
        (b'\\', Some(own @ (b'\\' | b'/' | b'"' | b'\''))) => Escape::Bytes([*own, 0, 0, 0], 1, 2),
        _ => Escape::None,
    }
}

impl Pattern {
    fn new(steps: Vec<Fits>, enough: usize, has_lines: bool) -> Self {
        let enough = enough.clamp(1, steps.len().max(1));
        Self {
            steps,
            enough,
            has_lines,
        }
    }

    /// How many bytes at the beginning of a text belong to this secret, and whether more text could make it longer.
    fn longest(&self, text: &[u8]) -> (usize, bool) {
        // Nearly every place of nearly every text ends here.
        if !self.steps[0].has(text[0]) && !matches!(text[0], b'%' | b'\\') {
            return (0, false);
        }
        let (mut longest, mut is_open) = (0, false);
        let mut waiting = vec![(0, 0)];
        let mut seen = BTreeSet::new();
        while let Some((step, at)) = waiting.pop() {
            // Two readings can meet again, because `%` is a sign and the beginning of an escape.
            if step == self.steps.len() || !seen.insert((step, at)) {
                continue;
            }
            let Some(byte) = text.get(at) else {
                is_open = true;
                continue;
            };
            let mut go = |step: usize, at: usize| {
                if step >= self.enough {
                    longest = longest.max(at);
                }
                waiting.push((step, at));
            };
            if self.steps[step].has(*byte) {
                go(step + 1, at + 1);
            }
            match escape(&text[at..]) {
                Escape::None => {}
                Escape::Cut => is_open = true,
                Escape::Bytes(bytes, count, length) => {
                    let steps = self.steps[step..].iter().zip(&bytes[..count]);
                    let fitting = steps.take_while(|(step, byte)| step.has(**byte)).count();
                    if fitting == count || step + fitting == self.steps.len() {
                        go(step + fitting, at + length);
                    }
                }
                Escape::Line(length) if self.has_lines && step > 0 => {
                    waiting.push((step, at + length))
                }
                Escape::Line(_) => {}
            }
        }
        (longest, is_open)
    }
}

/// How many bytes at the beginning of a secret say nothing: the host of an address is known, the rest of it is not.
fn public_part(secret: &[u8]) -> usize {
    let lower = secret.to_ascii_lowercase();
    let start = if lower.starts_with(b"https://") {
        8
    } else if lower.starts_with(b"http://") {
        7
    } else {
        return PUBLIC;
    };
    let host = secret[start..]
        .iter()
        .position(|byte| *byte == b'/')
        .map_or(0, |at| at + 1);
    start + host + PUBLIC
}

/// The characters of base64 that are the same for a secret wherever it stands in the encoded text. `offset` is the number
/// of bytes before it, modulo three. At both ends a character holds some bits of the neighbours, so several fit.
fn base64_steps(secret: &[u8], offset: usize) -> Vec<Fits> {
    let bit = |at: usize| -> Option<u8> {
        let byte = secret.get((at / 8).checked_sub(offset)?)?;
        Some(byte >> (7 - at % 8) & 1)
    };
    let (start, end) = (offset * 8 / 6, ((offset + secret.len()) * 8).div_ceil(6));
    let of_character = |character: usize| {
        let mut found = Fits::NONE;
        for value in 0..64u8 {
            let is_same = (0..6).all(|place| {
                bit(character * 6 + place).is_none_or(|bit| value >> (5 - place) & 1 == bit)
            });
            if is_same {
                match value {
                    0..=25 => found.add(b'A' + value),
                    26..=51 => found.add(b'a' + value - 26),
                    52..=61 => found.add(b'0' + value - 52),
                    62 => b"+-".iter().copied().for_each(|byte| found.add(byte)),
                    _ => b"/_".iter().copied().for_each(|byte| found.add(byte)),
                }
            }
        }
        found
    };
    (start..end).map(of_character).collect()
}

/// Every form of one secret.
fn patterns(secret: &[u8]) -> Vec<Pattern> {
    let enough = public_part(secret) + 1;
    let plain = secret.iter().map(|byte| {
        Fits::of(if *byte == b' ' {
            b" +"
        } else {
            std::slice::from_ref(byte)
        })
    });
    let in_hex = |half: u8| {
        let digit = b"0123456789abcdef"[usize::from(half)];
        Fits::of(&[digit, digit.to_ascii_uppercase()])
    };
    let hex = secret
        .iter()
        .flat_map(|byte| [in_hex(byte >> 4), in_hex(byte & 15)]);
    let mut found = vec![
        Pattern::new(plain.collect(), enough, false),
        Pattern::new(hex.collect(), enough * 2, true),
    ];
    for offset in 0..3 {
        let characters = ((offset + enough) * 8).div_ceil(6) - offset * 8 / 6;
        found.push(Pattern::new(base64_steps(secret, offset), characters, true));
    }
    found
}

struct Patterns {
    all: Vec<Pattern>,
    /// The bytes that can begin one. Most text is passed on after a look at this.
    first: Fits,
    secrets: usize,
}

/// Knows the secrets of one run. A copy is cheap and shares them.
#[derive(Clone)]
pub struct Redactor(Arc<Patterns>);

impl fmt::Debug for Redactor {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(out, "Redactor({})", self.0.secrets)
    }
}

impl Redactor {
    #[must_use]
    pub fn new<'a>(secrets: impl IntoIterator<Item = &'a Secret>) -> Self {
        let mut found = Patterns {
            all: Vec::new(),
            first: Fits::NONE,
            secrets: 0,
        };
        for secret in secrets {
            found.secrets += 1;
            found.all.extend(patterns(secret.expose()));
        }
        if !found.all.is_empty() {
            found.first = Fits::of(b"%\\");
        }
        for pattern in &found.all {
            for (all, own) in found.first.0.iter_mut().zip(pattern.steps[0].0) {
                *all |= own;
            }
        }
        Self(Arc::new(found))
    }

    /// A stream of its own. Two streams of text must not share one.
    #[must_use]
    pub fn stream(&self) -> Stream {
        Stream {
            patterns: Arc::clone(&self.0),
            held: Zeroizing::default(),
            hidden: 0,
        }
    }

    /// A whole text at once.
    #[must_use]
    pub fn text(&self, text: &str) -> String {
        let mut stream = self.stream();
        let mut found = stream.push(text.as_bytes());
        found.extend(stream.finish());
        String::from_utf8_lossy(&found).into_owned()
    }

    /// A JSON value: every text and every name in it.
    #[must_use]
    pub fn value(&self, value: &Value) -> Value {
        match value {
            Value::String(text) => Value::String(self.text(text)),
            Value::Array(items) => items.iter().map(|item| self.value(item)).collect(),
            Value::Object(members) => Value::Object(
                members
                    .iter()
                    .map(|(name, item)| (self.text(name), self.value(item)))
                    .collect(),
            ),
            Value::Null | Value::Bool(_) | Value::Number(_) => value.clone(),
        }
    }
}

/// One stream of text on its way out.
pub struct Stream {
    patterns: Arc<Patterns>,
    /// Text that could still become a secret.
    held: Zeroizing<Vec<u8>>,
    /// So many of the next bytes belong to a secret that was found.
    hidden: usize,
}

impl fmt::Debug for Stream {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(out, "Stream({} bytes held)", self.held.len())
    }
}

impl Stream {
    /// Takes the next piece and gives back what is safe to show by now.
    #[must_use]
    pub fn push(&mut self, piece: &[u8]) -> Vec<u8> {
        self.held.extend_from_slice(piece);
        self.pass(false)
    }

    /// The rest, when no more text comes.
    #[must_use]
    pub fn finish(mut self) -> Vec<u8> {
        self.pass(true)
    }

    fn pass(&mut self, is_end: bool) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.held.len());
        let mut at = 0;
        while let Some(byte) = self.held.get(at) {
            let mut longest = 0;
            if self.patterns.first.has(*byte) {
                let mut is_open = false;
                for pattern in &self.patterns.all {
                    let (length, open) = pattern.longest(&self.held[at..]);
                    longest = longest.max(length);
                    is_open |= open;
                }
                if is_open && !is_end {
                    break;
                }
            }
            // Every place is looked at, also inside a secret that was found: another one can begin there and end later.
            if longest > 0 && self.hidden == 0 {
                out.extend_from_slice(MARK);
            }
            self.hidden = self.hidden.max(longest);
            if self.hidden > 0 {
                self.hidden -= 1;
            } else {
                out.push(*byte);
            }
            at += 1;
        }
        let rest = Zeroizing::new(self.held[at..].to_vec());
        self.held.zeroize();
        self.held.extend_from_slice(&rest);
        out
    }
}
