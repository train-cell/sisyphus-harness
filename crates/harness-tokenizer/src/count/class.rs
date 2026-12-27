//! The kind of a text. Tokenizers cut Greek, English and code into pieces of very different size, so an error is kept for
//! each kind (plan H6).

use harness_protocol::contracts_generated::tokenizer_generated::TextClass;

/// Every kind, in the order in which `index` counts them.
pub const CLASSES: [TextClass; 5] = [
    TextClass::Greek,
    TextClass::English,
    TextClass::Code,
    TextClass::Mixed,
    TextClass::ToolSchema,
];

pub const fn index(class: TextClass) -> usize {
    match class {
        TextClass::Greek => 0,
        TextClass::English => 1,
        TextClass::Code => 2,
        TextClass::Mixed => 3,
        TextClass::ToolSchema => 4,
    }
}

/// From this share of the letters on, a text is Greek. Greek texts about software have English names in them.
const MOSTLY: f64 = 0.8;
/// Up to this share of Greek letters a text is English.
const HARDLY: f64 = 0.05;
/// Signs that programs are full of and sentences are not.
const CODE_SIGNS: &[u8] = b"{}()[]<>;=_/\\|&$#*+`@";
/// Sentences stay far below this share of such signs.
const CODE_SHARE: f64 = 0.08;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Letter {
    Space,
    Alphabetic,
    /// A digit or a sign of a program.
    Sign,
    Rest,
}

/// The letters that nearly every text is made of, looked up instead of worked out: a request has a hundred thousand of them.
const ASCII: [Letter; 128] = {
    let mut all = [Letter::Rest; 128];
    let mut at = 0;
    while at < 128 {
        let byte = at as u8;
        if (byte as char).is_whitespace() {
            all[at] = Letter::Space;
        } else if byte.is_ascii_alphabetic() {
            all[at] = Letter::Alphabetic;
        } else if byte.is_ascii_digit() {
            all[at] = Letter::Sign;
        }
        at += 1;
    }
    let mut sign = 0;
    while sign < CODE_SIGNS.len() {
        all[CODE_SIGNS[sign] as usize] = Letter::Sign;
        sign += 1;
    }
    all
};

/// The kind of a text. A tool schema looks like code, so whoever sends one has to say so.
#[must_use]
pub fn classify(text: &str) -> TextClass {
    let (mut greek, mut other, mut signs, mut seen) = (0_u64, 0_u64, 0_u64, 0_u64);
    for letter in text.chars() {
        let found = match ASCII.get(letter as usize) {
            Some(known) => *known,
            None if is_greek(letter) => {
                greek += 1;
                seen += 1;
                continue;
            }
            None if letter.is_whitespace() => Letter::Space,
            None if letter.is_alphabetic() => Letter::Alphabetic,
            None => Letter::Rest,
        };
        seen += u64::from(found != Letter::Space);
        other += u64::from(found == Letter::Alphabetic);
        signs += u64::from(found == Letter::Sign);
    }
    let share = |part: u64, whole: u64| part as f64 / whole.max(1) as f64;
    let greek_share = share(greek, greek + other);
    if share(signs, seen) >= CODE_SHARE && greek_share < 0.5 {
        TextClass::Code
    } else if greek_share >= MOSTLY {
        TextClass::Greek
    } else if greek_share <= HARDLY {
        TextClass::English
    } else {
        TextClass::Mixed
    }
}

/// Greek and Coptic, and the block with the old accents.
pub fn is_greek(letter: char) -> bool {
    // The letters of today without a look into the table of all alphabets.
    matches!(letter, '\u{391}'..='\u{3a1}' | '\u{3a3}'..='\u{3ce}')
        || matches!(letter, '\u{370}'..='\u{3ff}' | '\u{1f00}'..='\u{1fff}')
            && letter.is_alphabetic()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_known_by_its_letters_and_signs() {
        let cases = [
            ("Δες γιατί σπάει το τεστ, χωρίς αλλαγές.", TextClass::Greek),
            (
                "Διόρθωσα το σφάλμα στο αρχείο με τα σύνολα του API",
                TextClass::Greek,
            ),
            (
                "Look why the test breaks, without changes.",
                TextClass::English,
            ),
            (
                "The word λόγος appears once in this long English sentence about naming.",
                TextClass::Mixed,
            ),
            (
                "Τρέξε τα tests του ledger και γράψε το receipt",
                TextClass::Mixed,
            ),
            (
                "fn total(items: &[u64]) -> u64 { items.iter().sum() }",
                TextClass::Code,
            ),
            (
                "/* Σύνολο */ const total = items.reduce((a, b) => a + b, 0);",
                TextClass::Code,
            ),
            ("1024 2048 4096", TextClass::Code),
            ("", TextClass::English),
        ];
        for (text, class) in cases {
            assert_eq!(classify(text), class, "{text}");
        }
    }
}
