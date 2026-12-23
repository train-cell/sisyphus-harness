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

/// One form of one secret.
pub(super) struct Pattern {
    pub steps: Vec<Fits>,
    /// So many steps are enough to say that this is the secret.
    pub enough: usize,
    /// An encoder may break the line inside.
    pub has_lines: bool,
}

impl Drop for Pattern {
    fn drop(&mut self) {
        self.steps.iter_mut().for_each(|step| step.0.zeroize());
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

    /// True when these bytes can stand at this step and the ones after it.
    pub fn fits(&self, step: usize, bytes: &[u8]) -> bool {
        self.steps
            .get(step..step + bytes.len())
            .is_some_and(|steps| steps.iter().zip(bytes).all(|(step, byte)| step.has(*byte)))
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
pub(super) fn patterns(secret: &[u8]) -> Vec<Pattern> {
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
