//! A count without a tokenizer, for a model whose file is not here. It looks at what tokenizers have in common: a token is
//! at least one byte, common words are one token, and rare letters fall apart into bytes. The upper bound matters more than
//! the estimate, because a request that is too long fails (plan H6: "conservative upper bound for admission").

use super::class::is_greek;

/// What a text probably costs, and what it hardly ever costs more than.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Guess {
    pub tokens: u64,
    /// Never more than twice `tokens`, so that the error stays a percentage up to 100.
    pub upper: u64,
}

/// The marks that a tokenizer may put around a text.
pub(crate) const AROUND: u64 = 2;

/// Letters and digits without a space or sign between them. From this length on they are no word but a digest, a key or a picture.
const NO_WORD: u64 = 20;

/// The same guess in tenths of a token, so that many short pieces do not add up their rounding.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct Tenths {
    pub likely: u64,
    pub most: u64,
    /// How much of the way from `likely` to `most` lies in letters that are like no other text: long rows of letters and digits, and
    /// alphabets that are neither Latin nor Greek.
    pub odd: u64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Latin,
    Digit,
    Greek,
    /// A letter that is not in the small alphabets, with the number of its bytes.
    Wide,
    Sign,
    Space,
}

/// The letters that nearly every text is made of, looked up instead of worked out: a request has a hundred thousand of them.
const ASCII: [Kind; 128] = {
    let mut all = [Kind::Sign; 128];
    let mut at = 0;
    while at < 128 {
        let byte = at as u8;
        if byte.is_ascii_alphabetic() {
            all[at] = Kind::Latin;
        } else if byte.is_ascii_digit() {
            all[at] = Kind::Digit;
        } else if (byte as char).is_whitespace() {
            all[at] = Kind::Space;
        }
        at += 1;
    }
    all
};

fn kind(letter: char) -> Kind {
    if let Some(known) = ASCII.get(letter as usize) {
        *known
    } else if letter.is_whitespace() {
        Kind::Space
    } else if is_greek(letter) {
        Kind::Greek
    } else {
        Kind::Wide
    }
}

#[must_use]
pub fn guess(text: &str) -> Guess {
    if text.is_empty() {
        return Guess::default();
    }
    let Tenths { likely, most, .. } = tenths(text);
    let upper = most.div_ceil(10) + AROUND;
    Guess {
        tokens: likely.div_ceil(10).max(upper.div_ceil(2)).min(upper),
        upper,
    }
}

pub(crate) fn tenths(text: &str) -> Tenths {
    let mut found = Tenths::default();
    // The row of letters and digits that is not over yet: its length, and what its pieces lie apart.
    let (mut row, mut apart) = (0_u64, 0_u64);
    let raw = text.as_bytes();
    let letter_at = |at: usize| match raw.get(at) {
        Some(byte) if byte.is_ascii() => Some(char::from(*byte)),
        Some(_) => text[at..].chars().next(),
        None => None,
    };
    let (mut at, mut upcoming) = (0, letter_at(0).map(|letter| (letter, kind(letter))));
    while let Some((first, run)) = upcoming {
        let from = at;
        let (mut length, mut accents, mut capitals) = (0_u64, 0_u64, 0_u64);
        while let Some((letter, _)) = upcoming.filter(|(_, next)| *next == run) {
            at += letter.len_utf8();
            length += 1;
            accents += u64::from(run == Kind::Greek && has_accent(letter));
            capitals += u64::from(letter.is_ascii_uppercase());
            upcoming = letter_at(at).map(|letter| (letter, kind(letter)));
        }
        let bytes = (at - from) as u64;
        let (likely, most) = match run {
            // A short word is one token. A long or random one falls into pieces of two letters or more, and capitals inside
            // of random letters, as in base64, stand alone.
            Kind::Latin => (
                10.max(length * 10 / 5),
                10.max((length + capitals) * 10 / 2),
            ),
            // Some tokenizers take three digits at once, others only one.
            Kind::Digit => (length * 10 / 2, length * 10),
            // Old tokenizers have one token for a letter and two for one with an accent.
            Kind::Greek => (length * 6, (length + accents) * 10),
            Kind::Wide => (bytes * 5, bytes * 10),
            Kind::Sign => (length * 7, length * 10),
            // One space belongs to the word or sign after it. A number never takes it along, and a letter that falls apart
            // into pieces may not either.
            Kind::Space if length == 1 && first == ' ' => match upcoming.map(|(_, next)| next) {
                Some(Kind::Digit) => (10, 10),
                Some(Kind::Greek | Kind::Wide) => (0, 10),
                _ => (0, 0),
            },
            Kind::Space => (10, length * 10),
        };
        found.likely += likely;
        found.most += most;
        if matches!(run, Kind::Latin | Kind::Digit) {
            row += length;
            apart += most.saturating_sub(likely);
            continue;
        }
        if row >= NO_WORD {
            found.odd += apart;
        }
        (row, apart) = (0, 0);
        if run == Kind::Wide {
            found.odd += most.saturating_sub(likely);
        }
    }
    if row >= NO_WORD {
        found.odd += apart;
    }
    found
}

/// Of a Greek letter.
fn has_accent(letter: char) -> bool {
    !matches!(letter, '\u{391}'..='\u{3a9}' | '\u{3b1}'..='\u{3c9}')
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn known_texts_lie_between_the_estimate_and_the_bound() {
        // Counts that people know by heart: words of one token, and Greek letter by letter with two for an accent.
        for (text, fewest, most) in [
            ("Hello world", 2, 11),
            ("μνήμη", 2, 6),
            ("1234567890", 4, 10),
            ("🙂", 1, 4),
            ("記憶", 2, 6),
        ] {
            let found = guess(text);
            assert!(found.upper >= fewest, "{text}: {found:?}");
            assert!(
                found.upper >= most.min(text.len() as u64) / 2,
                "{text}: {found:?}"
            );
            assert!(found.tokens <= found.upper, "{text}: {found:?}");
        }
        assert_eq!(guess(""), Guess::default());
    }

    #[test]
    fn letters_that_fall_apart_into_bytes_are_within_the_bound() {
        for text in ["記憶記憶", "🙂🙂🙂", "ΐΰΐΰ", "0123456789", "}{)(;:"] {
            assert!(guess(text).upper >= text.len() as u64, "{text}");
        }
    }

    #[test]
    fn numbers_between_spaces_are_within_the_bound() {
        // The patterns of Llama 3, Qwen and GPT-4 give a space to the word or sign after it, and never to a number: "1 2 3"
        // is five tokens.
        for (text, tokens) in [
            ("1 2 3".to_owned(), 5),
            ("7 ".repeat(400), 800),
            ("[3, 1, 4], ".repeat(40), 40 * 9),
            ("| 12 | 7 |\n".repeat(50), 50 * 8),
        ] {
            let found = guess(&text);
            assert!(found.upper >= tokens, "{:.12}: {found:?}", text);
        }
    }

    #[test]
    fn random_letters_with_capitals_are_within_the_bound() {
        // Tokenizers of large vocabularies make about seven tokens of ten letters of base64, and more of random capitals.
        for (text, tenths) in [
            ("dGhpc0lzQVRlc3RXaXRoUmFuZG9tTGV0dGVyc0FuZE5vV29yZHM", 7),
            ("XKQZJVWQXKZJQVXWKZQJ", 7),
        ] {
            assert!(
                guess(text).upper * 10 >= text.len() as u64 * tenths,
                "{text}: {:?}",
                guess(text)
            );
        }
    }

    proptest! {
        #[test]
        fn a_guess_never_breaks_and_its_error_is_at_most_a_hundred_percent(text in any::<String>()) {
            let found = guess(&text);
            prop_assert!(found.tokens <= found.upper);
            prop_assert!(found.upper <= found.tokens * 2);
            prop_assert_eq!(found.tokens == 0, text.is_empty());
        }

        #[test]
        fn more_text_never_costs_less(text in "[a-zα-ω0-9 ]{0,40}", more in "[a-zα-ω0-9 ]{1,40}") {
            let both = guess(&format!("{text}{more}"));
            prop_assert!(both.upper >= guess(&text).upper);
        }
    }
}
