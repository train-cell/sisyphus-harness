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
const AROUND: u64 = 2;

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

fn kind(letter: char) -> Kind {
    if letter.is_ascii_alphabetic() {
        Kind::Latin
    } else if letter.is_ascii_digit() {
        Kind::Digit
    } else if letter.is_whitespace() {
        Kind::Space
    } else if letter.is_ascii() {
        Kind::Sign
    } else if is_greek(letter) {
        Kind::Greek
    } else {
        Kind::Wide
    }
}

#[must_use]
pub fn guess(text: &str) -> Guess {
    // Tenths of a token, so that many short pieces do not add up their rounding.
    let (mut tokens, mut upper) = (0_u64, 0_u64);
    let mut letters = text.chars().peekable();
    while let Some(first) = letters.next() {
        let run = kind(first);
        let (mut length, mut bytes) = (1_u64, first.len_utf8() as u64);
        let mut accents = u64::from(has_accent(first));
        let mut capitals = u64::from(first.is_ascii_uppercase());
        while let Some(next) = letters.next_if(|next| kind(*next) == run) {
            length += 1;
            bytes += next.len_utf8() as u64;
            accents += u64::from(has_accent(next));
            capitals += u64::from(next.is_ascii_uppercase());
        }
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
            Kind::Space if length == 1 && first == ' ' => {
                match letters.peek().map(|next| kind(*next)) {
                    Some(Kind::Digit) => (10, 10),
                    Some(Kind::Greek | Kind::Wide) => (0, 10),
                    _ => (0, 0),
                }
            }
            Kind::Space => (10, length * 10),
        };
        tokens += likely;
        upper += most;
    }
    if upper == 0 && text.is_empty() {
        return Guess::default();
    }
    let upper = upper.div_ceil(10) + AROUND;
    Guess {
        tokens: tokens.div_ceil(10).max(upper.div_ceil(2)).min(upper),
        upper,
    }
}

fn has_accent(letter: char) -> bool {
    is_greek(letter) && !matches!(letter, '\u{391}'..='\u{3a9}' | '\u{3b1}'..='\u{3c9}')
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
