//! One stream of text on its way out. The text is read once, from left to right, and all beginnings of all secrets are followed
//! at the same time. Two ways to read the text that are at the same step of the same form have the same future, so only the
//! older one is kept. So a byte costs the same wherever it stands, and the work grows with the length of the text, whatever the
//! text is. (A secret whose beginning repeats itself, like `abababab`, costs a little more for each byte.)

use super::escape::{self, Escape};
use super::{Patterns, pattern::Pattern};
use std::fmt;
use std::sync::Arc;
use zeroize::{Zeroize, Zeroizing};

const MARK: &[u8] = b"***";

/// What stands in the place of a secret.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Mark {
    /// One mark for the whole secret. It does not say how long the secret was.
    Short,
    EachByte,
}

/// So many signs of a line break can stand between two characters: `\r\n` has two. An encoder ends a line after a full line and
/// never twice in a row. With more of them in between a secret passes. Whoever puts them there on purpose can put any other
/// character there too, and no search for a secret finds that.
const LINES: u8 = 2;
/// The places that one step can lead to.
const AHEAD: usize = escape::LONGEST + 1;

/// One way to read the text up to a place as the beginning of a secret.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Reading {
    pattern: usize,
    /// The next step of the pattern.
    step: usize,
    /// Line breaks since the last character.
    lines: u8,
    /// The first byte of it that is neither hidden nor shown.
    from: usize,
}

/// One stream of text on its way out.
pub struct Stream {
    patterns: Arc<Patterns>,
    /// Text that could still become a secret.
    held: Zeroizing<Vec<u8>>,
    /// Which bytes of it belong to a secret.
    is_hidden: Vec<bool>,
    /// The place in the whole stream where the held text begins, and the next one to read.
    base: usize,
    place: usize,
    /// The place before which everything has gone out. It lies behind `base` when held text was shown already (`show_held`).
    shown: usize,
    /// The readings that go on at the next places, each place in its slot.
    waiting: [Vec<Reading>; AHEAD],
    /// How many there are in all slots.
    alive: usize,
    /// The last thing that went out was a mark.
    is_marked: bool,
    mark: Mark,
}

impl fmt::Debug for Stream {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(out, "Stream({} bytes held)", self.held.len())
    }
}

impl Stream {
    pub(super) fn new(patterns: Arc<Patterns>, mark: Mark) -> Self {
        Self {
            patterns,
            held: Zeroizing::default(),
            is_hidden: Vec::new(),
            base: 0,
            place: 0,
            shown: 0,
            waiting: std::array::from_fn(|_| Vec::new()),
            alive: 0,
            is_marked: false,
            mark,
        }
    }

    /// Takes the next piece and gives back what is safe to show by now.
    #[must_use]
    pub fn push(&mut self, piece: &[u8]) -> Vec<u8> {
        self.keep(piece);
        self.read(false);
        self.show(false)
    }

    /// The rest, when no more text comes.
    #[must_use]
    pub fn finish(mut self) -> Vec<u8> {
        self.read(true);
        self.show(true)
    }

    /// Gives out what is held, for a reader who cannot wait for the next piece: no more than `finish` would show at this place. The text is
    /// followed on, so a secret that goes on in the next piece is hidden there from its eighth letter on, like everywhere.
    #[must_use]
    pub fn show_held(&mut self) -> Vec<u8> {
        self.give(self.held.len())
    }

    /// Whether some text is held that has not gone out.
    #[must_use]
    pub fn is_holding(&self) -> bool {
        self.base + self.held.len() > self.shown
    }

    /// Whether what comes next does not depend on what was. A new stream would show it the same.
    #[must_use]
    pub fn is_settled(&self) -> bool {
        self.alive == 0 && self.held.is_empty()
    }

    fn keep(&mut self, piece: &[u8]) {
        let length = self.held.len() + piece.len();
        // A vector that grows by itself leaves its old text behind in the memory.
        if length > self.held.capacity() {
            let mut larger = Zeroizing::new(Vec::with_capacity(length.next_power_of_two()));
            larger.extend_from_slice(&self.held);
            self.held = larger;
        }
        self.held.extend_from_slice(piece);
        self.is_hidden.resize(length, false);
    }

    fn read(&mut self, is_end: bool) {
        let patterns = Arc::clone(&self.patterns);
        while let Some(byte) = self.held.get(self.place - self.base).copied() {
            let can_begin = patterns.first.has(byte);
            // Nearly every place of nearly every text ends here.
            if self.alive == 0 && !can_begin {
                self.place += 1;
                continue;
            }
            let escape = match escape::read(&self.held[self.place - self.base..]) {
                Escape::Cut if !is_end => break,
                other => other,
            };
            let slot = self.place % AHEAD;
            let mut readings = std::mem::take(&mut self.waiting[slot]);
            self.alive -= readings.len();
            if readings.len() > 1 {
                merge(&mut readings, &patterns);
            }
            for reading in &readings {
                self.follow(*reading, &patterns.all[reading.pattern], byte, escape);
            }
            if can_begin {
                for (number, pattern) in patterns.all.iter().enumerate() {
                    let reading = Reading {
                        pattern: number,
                        step: 0,
                        lines: 0,
                        from: self.place,
                    };
                    self.follow(reading, pattern, byte, escape);
                }
            }
            // No step leads back to its own place, so the slot is empty and can have its memory again.
            readings.clear();
            self.waiting[slot] = readings;
            self.place += 1;
        }
    }

    /// Goes on with the byte at this place, as it is and as the beginning of an escape.
    fn follow(&mut self, reading: Reading, pattern: &Pattern, byte: u8, escape: Escape) {
        if pattern.fits(reading.step, &[byte]) {
            self.go(reading, pattern, 1, 1);
        }
        match escape {
            Escape::None | Escape::Cut => {}
            Escape::Bytes(bytes, count, length) => {
                if pattern.fits(reading.step, &bytes[..count]) {
                    self.go(reading, pattern, count, length);
                }
            }
            Escape::Line(length) => {
                if pattern.can_break(reading.step) && reading.lines < LINES {
                    let lines = reading.lines + 1;
                    self.wait(self.place + length, Reading { lines, ..reading });
                }
            }
        }
    }

    fn go(&mut self, reading: Reading, pattern: &Pattern, steps: usize, length: usize) {
        let (step, end) = (pattern.after(reading.step, steps), self.place + length);
        let mut from = reading.from;
        if pattern.is_enough(step) {
            self.is_hidden[from - self.base..end - self.base].fill(true);
            from = end;
        }
        let next = Reading {
            step,
            lines: 0,
            from,
            ..reading
        };
        self.wait(end, next);
    }

    fn wait(&mut self, place: usize, reading: Reading) {
        self.waiting[place % AHEAD].push(reading);
        self.alive += 1;
    }

    /// Gives out everything before the oldest reading that is still open.
    fn show(&mut self, is_end: bool) -> Vec<u8> {
        let open = self
            .waiting
            .iter()
            .flatten()
            .map(|reading| reading.from)
            .min();
        let until = match open {
            _ if is_end => self.held.len(),
            Some(from) => from.min(self.place) - self.base,
            None => self.place - self.base,
        };
        let out = self.give(until);
        let rest = self.held.len() - until;
        self.held.copy_within(until.., 0);
        self.held[rest..].zeroize();
        self.held.truncate(rest);
        self.is_hidden.drain(..until);
        self.base += until;
        out
    }

    /// The first held bytes as they may be seen, without those that have gone out before.
    fn give(&mut self, until: usize) -> Vec<u8> {
        let from = (self.shown - self.base).min(until);
        let mut out = Vec::with_capacity(until - from);
        let held = self.held[from..until].iter();
        for (byte, is_hidden) in held.zip(&self.is_hidden[from..until]) {
            if !is_hidden {
                out.push(*byte);
            } else if self.mark == Mark::EachByte {
                out.push(b'*');
            } else if !self.is_marked {
                out.extend_from_slice(MARK);
            }
            self.is_marked = *is_hidden;
        }
        self.shown = self.shown.max(self.base + until);
        out
    }
}

/// Keeps one of the readings that have the same future. After its beginning a secret has only a length, so the reading with the most
/// left of it hides everything that the others do.
fn merge(readings: &mut Vec<Reading>, patterns: &Patterns) {
    readings.sort_unstable();
    let mut kept: usize = 0;
    for at in 0..readings.len() {
        let one = readings[at];
        let is_enough = |step| patterns.all[one.pattern].is_enough(step);
        let same = readings[..kept].iter_mut().rev().find(|other| {
            other.pattern == one.pattern
                && other.lines == one.lines
                && (other.step == one.step || (is_enough(other.step) && is_enough(one.step)))
        });
        if let Some(same) = same {
            same.from = same.from.min(one.from);
        } else {
            readings[kept] = one;
            kept += 1;
        }
    }
    readings.truncate(kept);
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use crate::redact::Redactor;
    use crate::secrets::Secret;

    /// The number of readings at one place is what a byte costs. Without a limit here a text of some hundred bytes can fill the
    /// whole memory, so this is counted after each byte and not measured in time.
    #[test]
    fn a_place_has_a_small_number_of_readings() {
        let most = |own: &str, part: &str| {
            let redactor = Redactor::new([&Secret::new(own.as_bytes().to_vec()).unwrap()]);
            let mut stream = redactor.stream();
            let mut most = 0;
            for byte in part.bytes().cycle().take(4096) {
                drop(stream.push(&[byte]));
                most = most.max(stream.alive);
                assert!(most <= 200, "{own:?} in {part:?}");
            }
            most
        };
        let parts = [
            "7", "c", "\\", "%", "\n", "7\n", "7\\n", "7%0A", "\\u000a", "%25", "%37", "\\x37",
            "\\\\", "\\u0037",
        ];
        for own in ["sk-test-7f3a9c2e5b8d1046", "7f3a9c2e5b8d1046"] {
            for part in parts.iter().chain(&[own]) {
                let found = most(own, part);
                assert!(found <= 8, "{own:?} in {part:?}: {found}");
            }
        }
        // A secret that repeats itself has as many beginnings as letters. A row of `\` can also be read as escapes of two, and
        // those wait at the next two places.
        for own in [
            "\\".repeat(40),
            "7".repeat(40),
            "%25".repeat(13),
            "\\\"".repeat(20),
            "7\\n".repeat(13),
        ] {
            for part in parts.iter().chain(&[own.as_str()]) {
                let found = most(&own, part);
                assert!(found <= 3 * own.len(), "{own:?} in {part:?}: {found}");
            }
        }
    }
}
