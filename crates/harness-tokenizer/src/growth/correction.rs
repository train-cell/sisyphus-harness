//! What a correction makes of a text: a count, and a bound that is higher the less the pairs can say about this text.

use super::weigh::weigh;
use crate::count::guess::{AROUND, guess};
use harness_protocol::contracts_generated::tokenizer_generated::TextClass;

/// The pairs are whole requests, in which the errors of many texts even out. In one long text they do not, so of a text with this many
/// tokens half of the way up to the plain bound comes back, and of a longer one more.
const EVENS_OUT: f64 = 8_000.0;

/// Five factors and a margin: all that was learned about a model.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Correction {
    /// For each kind of text, in the order of `CLASSES`.
    pub factors: [f64; 5],
    /// False for a kind that hardly occurs or never changes in the pairs. A text of it keeps its plain bound.
    pub is_known: [bool; 5],
    /// How far the bound lies above the count, as a part of the count.
    pub margin: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Count {
    pub tokens: u64,
    /// Never below `tokens`, and never above twice the plain guess.
    pub upper: u64,
}

impl Correction {
    /// The tokens of a whole request, and the bound that has to hold for it.
    pub(super) fn of_request(&self, guesses: &[f64; 5]) -> (f64, f64) {
        let plain: f64 = guesses.iter().sum();
        let most = plain * 2.0;
        let tokens = guesses
            .iter()
            .zip(self.factors)
            .map(|(guess, factor)| guess * factor);
        let tokens = tokens.sum::<f64>().min(most);
        (tokens, (tokens * (1.0 + self.margin)).min(most))
    }

    /// `told`: the kind of the text, when the caller knows it.
    #[must_use]
    pub fn count(&self, text: &str, told: Option<TextClass>) -> Count {
        if text.is_empty() {
            return Count {
                tokens: 0,
                upper: 0,
            };
        }
        let (weighed, plain) = (weigh(text, told), guess(text));
        let (guesses, most) = (weighed.exact(), weighed.most());
        let (mut tokens, mut bound) = (0.0, 0.0);
        for kind in 0..5 {
            let counted = guesses[kind] * self.factors[kind];
            tokens += counted;
            bound += if self.is_known[kind] {
                counted * (1.0 + self.margin)
            } else {
                counted.max(most[kind])
            };
        }
        // What the plain bound has more. It comes back for letters that are like no other text, and for a part of the rest.
        let rest = (weighed.bound() as f64 - bound).max(0.0);
        let odd = (weighed.odd as f64 / 10.0).min(rest);
        bound += odd + (rest - odd) * tokens / (tokens + EVENS_OUT);
        let highest = plain.tokens.saturating_mul(2);
        let upper = (bound.ceil() as u64).saturating_add(AROUND).min(highest);
        Count {
            tokens: (tokens.ceil() as u64).clamp(1, upper.max(1)),
            upper,
        }
    }
}
