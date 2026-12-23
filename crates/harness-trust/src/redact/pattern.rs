//! The forms in which a secret can stand in a text.

use zeroize::Zeroize;

/// So many bytes of a secret can stay. They are the public part of most keys, like `sk-ant-`.
const PUBLIC: usize = 7;

/// The bytes that fit at one place of a pattern.
#[derive(Clone, Copy)]
pub(super) struct Fits([u64; 4]);

impl Fits {
    pub const NONE: Self = Self([0; 4]);

    pub fn add(&mut self, byte: u8) {
        self.0[usize::from(byte / 64)] |= 1 << (byte % 64);
    }

    pub fn has(self, byte: u8) -> bool {
        self.0[usize::from(byte / 64)] & (1 << (byte % 64)) != 0
    }

    pub fn of(bytes: &[u8]) -> Self {
        let mut found = Self::NONE;
        bytes.iter().for_each(|byte| found.add(*byte));
        found
    }

    pub fn join(&mut self, other: Self) {
        self.0
            .iter_mut()
            .zip(other.0)
            .for_each(|(own, other)| *own |= other);
    }
}

/// The bytes of a word: of a key, and of the forms that an encoder makes of one.
const WORD: &[u8] = b"-_+/=0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/// One form of one secret.
///
/// Only its beginning is known here. Whoever can have a text cleaned could try one letter after the other: a right one would be hidden
/// and a wrong one shown. So after the beginning every letter that a secret of this kind can have is hidden, right or wrong, as far as
/// the secret is long, and then the rest of the word.
pub(super) struct Pattern {
    /// The beginning that is enough to say that this is the secret.
    beginning: Vec<Fits>,
    /// What can stand after it.
    letters: Fits,
    /// The length of the whole secret in this form.
    length: usize,
    /// What still belongs to the word when the secret is over.
    word: Fits,
    /// An encoder may break the line inside.
    has_lines: bool,
}

impl Drop for Pattern {
    fn drop(&mut self) {
        self.beginning.iter_mut().for_each(|step| step.0.zeroize());
        self.letters.0.zeroize();
    }
}

impl Pattern {
    fn new(
        mut steps: Vec<Fits>,
        enough: usize,
        letters: Fits,
        word: Fits,
        has_lines: bool,
    ) -> Self {
        let length = steps.len();
        steps[enough.clamp(1, length)..]
            .iter_mut()
            .for_each(|step| step.0.zeroize());
        steps.truncate(enough.clamp(1, length));
        Self {
            beginning: steps,
            letters,
            length,
            word,
            has_lines,
        }
    }

    /// True when so many steps are enough to say that this is the secret.
    pub const fn is_enough(&self, step: usize) -> bool {
        step >= self.beginning.len()
    }

    /// The step after so many letters. After the last one of the secret there is only the rest of the word.
    pub fn after(&self, step: usize, letters: usize) -> usize {
        (step + letters).min(self.length)
    }

    /// True when a line break can stand here and the secret goes on after it.
    pub const fn can_break(&self, step: usize) -> bool {
        self.has_lines && step > 0 && step < self.length
    }

    pub fn first(&self) -> Fits {
        self.beginning[0]
    }

    /// True when these bytes can stand at this step and the ones after it.
    pub fn fits(&self, step: usize, bytes: &[u8]) -> bool {
        bytes.iter().enumerate().all(|(more, byte)| {
            let step = step + more;
            let fits = match self.beginning.get(step) {
                Some(fits) => *fits,
                None if step < self.length => self.letters,
                None => self.word,
            };
            fits.has(*byte)
        })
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

/// What can stand in a secret and in the rest of its word. A letter outside of ASCII is never cut in two.
fn letters_of(secret: &[u8]) -> (Fits, Fits) {
    let mut word = Fits::of(WORD);
    if !secret.is_ascii() {
        (0x80..=0xff).for_each(|byte| word.add(byte));
    }
    let mut letters = Fits::of(secret);
    letters.join(word);
    (letters, word)
}

/// Every form of one secret.
pub(super) fn patterns(secret: &[u8]) -> Vec<Pattern> {
    let enough = public_part(secret) + 1;
    let (letters, word) = letters_of(secret);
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
    let digits = Fits::of(b"0123456789abcdefABCDEF");
    let mut found = vec![
        Pattern::new(plain.collect(), enough, letters, word, false),
        Pattern::new(hex.collect(), enough * 2, digits, word, true),
    ];
    for offset in 0..3 {
        // Only whole characters: the next one has bits of a letter that nobody may learn.
        let characters = (offset + enough) * 8 / 6 - offset * 8 / 6;
        let steps = base64_steps(secret, offset);
        found.push(Pattern::new(steps, characters, word, word, true));
    }
    found
}
