//! No secret comes through the redactor, in any form and with any split. The secrets here are put together at run time.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD};
use harness_trust::Code;
use harness_trust::redact::Redactor;
use harness_trust::secrets::Secret;
use proptest::prelude::*;
use serde_json::json;
use std::collections::BTreeSet;
use std::fmt::Write;

fn secret(text: &str) -> Secret {
    Secret::new(text.as_bytes().to_vec()).unwrap()
}

/// Something that looks like the key of a provider.
fn key() -> String {
    ["sk", "test", "Zx81Qv+7/Lm2=Rk", "09pTqWe"].join("-")
}

fn all_at_once(redactor: &Redactor, text: &[u8]) -> Vec<u8> {
    let mut stream = redactor.stream();
    let mut found = stream.push(text);
    found.extend(stream.finish());
    found
}

fn percent(text: &str, all: bool) -> String {
    text.bytes().fold(String::new(), |mut out, byte| {
        if all || !byte.is_ascii_alphanumeric() {
            write!(out, "%{byte:02X}").unwrap();
        } else {
            out.push(char::from(byte));
        }
        out
    })
}

fn hex(text: &str) -> String {
    text.bytes().fold(String::new(), |mut out, byte| {
        write!(out, "{byte:02x}").unwrap();
        out
    })
}

fn escaped(text: &str) -> String {
    text.encode_utf16().fold(String::new(), |mut out, unit| {
        write!(out, "\\u{unit:04X}").unwrap();
        out
    })
}

/// The forms in which programs print a text.
fn forms(text: &str) -> Vec<String> {
    let json = serde_json::to_string(text).unwrap();
    // Exactly the two outer quotes: a secret can end with one of its own.
    let json = &json[1..json.len() - 1];
    vec![
        text.to_owned(),
        percent(text, false),
        percent(text, true),
        percent(text, true).to_lowercase(),
        json.to_owned(),
        json.replace('/', "\\/"),
        escaped(text),
        hex(text),
        hex(text).to_uppercase(),
        STANDARD.encode(text),
        STANDARD_NO_PAD.encode(text),
        URL_SAFE.encode(text),
        URL_SAFE_NO_PAD.encode(text),
        percent(&STANDARD.encode(text), false),
    ]
}

#[test]
fn a_secret_is_gone_in_every_form() {
    let key = key();
    let redactor = Redactor::new([&secret(&key)]);
    for form in forms(&key) {
        let shown = redactor.text(&format!("Authorization: Bearer {form}, καλημέρα"));
        let rest = shown
            .strip_prefix("Authorization: Bearer ***")
            .unwrap_or_else(|| panic!("{form}: {shown}"));
        // Base64 can end with signs that say nothing about the text.
        assert_eq!(
            rest.trim_start_matches(['=', '%', '3', 'D']),
            ", καλημέρα",
            "{form}"
        );
    }
}

#[test]
fn a_secret_with_the_signs_of_the_mark_is_gone() {
    for own in ["abcdefg*hijk", "*********", "***abc***def***"] {
        let redactor = Redactor::new([&secret(own)]);
        for form in forms(own) {
            let shown = redactor.text(&format!("[{form}]"));
            assert_eq!(
                shown.trim_end_matches(['=', '%', '3', 'D', ']']),
                "[***",
                "{form}"
            );
        }
        // Two of them that touch can become one mark. Nothing but marks is left of them.
        let shown = redactor.text(&format!("{own}{own} and {own}"));
        assert_eq!(shown.replace('*', ""), " and ", "{shown}");
    }
}

#[test]
fn a_secret_inside_a_longer_base64_text_is_gone() {
    let key = key();
    let redactor = Redactor::new([&secret(&key)]);
    for before in ["", "u", "us", "user:", "χρήστης:"] {
        for after in ["", "x", "xy", "xyz", "\n"] {
            let whole = format!("{before}{key}{after}");
            for encoded in [STANDARD.encode(&whole), URL_SAFE_NO_PAD.encode(&whole)] {
                let shown = redactor.text(&encoded);
                assert!(shown.contains("***"), "{shown}");
                // What is left is the text around it: less than a quarter of the secret could be behind the rest.
                let left = shown.replace("***", "").trim_end_matches('=').len();
                assert!(
                    left * 3 / 4 <= before.len() + after.len() + 1,
                    "{before:?} {after:?}: {shown}"
                );
            }
        }
    }
    // Mail programs break the lines.
    let encoded = STANDARD.encode(key.repeat(3));
    let lines = encoded
        .as_bytes()
        .chunks(19)
        .map(|line| std::str::from_utf8(line).unwrap())
        .collect::<Vec<_>>();
    for end in ["\n", "\r\n", "\\n"] {
        let shown = redactor.text(&lines.join(end));
        assert!(shown.len() < 12, "{shown}");
    }
}

#[test]
fn a_beginning_of_a_secret_is_gone_and_a_few_letters_are_not() {
    let key = key();
    let redactor = Redactor::new([&secret(&key)]);
    for length in 8..key.len() {
        assert_eq!(
            redactor.text(&format!("key {}... (cut)", &key[..length])),
            "key ***... (cut)"
        );
    }
    assert_eq!(redactor.text(&key[..7]), key[..7]);
    // The rest behind the beginning is another text and stays.
    assert_eq!(redactor.text(&format!("{}ΑΒΓ", &key[..10])), "***ΑΒΓ");
    // An address with a secret at its end: other addresses of the same host stay readable.
    let hook = format!(
        "https://hooks.example.com/{}",
        ["T0", "B1", "aZ9kQ3xV7"].join("/")
    );
    let redactor = Redactor::new([&secret(&hook)]);
    assert_eq!(redactor.text(&format!("POST {hook} 200")), "POST *** 200");
    for harmless in ["https://example.com/a", "https://hooks.example.com/help"] {
        assert_eq!(redactor.text(harmless), harmless);
    }
}

/// Writes a text in one form.
type Writer<'a> = &'a dyn Fn(&str) -> String;

/// Somebody who can have a text cleaned writes the beginning of a key that every key has, and tries one letter after the other. What
/// comes back must be the same for a right letter and a wrong one, whatever stands around it, or the key can be read off.
#[test]
fn a_mark_does_not_say_whether_the_next_letter_was_right() {
    let key = ["sk", "test", "Zx81QvLm2Rk09pTqWe"].join("-");
    let redactor = Redactor::new([&secret(&key)]);
    let json = |text: &str| {
        let text = serde_json::to_string(text).unwrap();
        text[1..text.len() - 1].to_owned()
    };
    let writers: [(&str, Writer<'_>); 7] = [
        ("plain", &|text| text.to_owned()),
        ("percent", &|text| percent(text, true)),
        ("escaped", &|text| escaped(text)),
        ("hex", &|text| hex(text)),
        ("base64", &|text| STANDARD_NO_PAD.encode(text)),
        ("base64 after one", &|text| {
            STANDARD_NO_PAD.encode(format!("u{text}"))
        }),
        ("base64 after two", &|text| {
            STANDARD_NO_PAD.encode(format!("us{text}"))
        }),
    ];
    for (name, write) in writers {
        for before in ["", "\n", "\\n", "\r\n"] {
            if !before.is_empty() && !(name == "hex" || name.starts_with("base64")) {
                continue;
            }
            for after in ["", " and", "\"}", "\nnext line", "zz9", "!", "\u{3b1}"] {
                // Eight letters are what makes a beginning a secret. The ninth is the first one that nobody may learn.
                for at in 8..key.len() - 1 {
                    // The last bits of an encoded text belong to the next letter, so one more follows.
                    // The right letter, and wrong ones of each kind.
                    let right = char::from(key.as_bytes()[at]);
                    let shown: BTreeSet<String> = [right, 'a', 'Z', '0', '-', '_']
                        .iter()
                        .map(|letter| {
                            let known = write(&key[..at]);
                            let whole = write(&format!("{}{letter}zz", &key[..at]));
                            // The last character of base64 has bits of the next letter, unless three letters are full.
                            let whole_letters = !name.starts_with("base64") || {
                                let first = usize::from(name.ends_with("one"))
                                    + 2 * usize::from(name.ends_with("two"));
                                (first + at) % 3 == 0
                            };
                            let cut = known.len() - usize::from(!whole_letters);
                            let (known, tried) = whole.split_at(cut);
                            redactor.text(&format!("a {known}{before}{tried}{after} b"))
                        })
                        .collect();
                    assert_eq!(
                        shown.len(),
                        1,
                        "{name}, {before:?}, {after:?}, letter {at}: {shown:?}"
                    );
                }
            }
        }
    }
    // The same in the escapes of a JSON text, with the end of the text behind it.
    for at in 8..key.len() - 1 {
        for wrong in ["!", "\"", "\\", "\n", " ", "}", "\u{3b1}"] {
            let shown = redactor.text(&json(&format!("{}{wrong} b", &key[..at])));
            assert_eq!(shown, format!("***{} b", json(wrong)));
        }
    }
}

/// The marks take nothing with them that somebody has to read afterwards: the text around a key, the syntax that it stands in, and the
/// lines after it.
#[test]
fn what_stands_around_a_secret_stays() {
    let key = ["sk", "test", "Zx81QvLm2Rk09pTqWe"].join("-");
    let redactor = Redactor::new([&secret(&key)]);
    for own in [&key[..], &key[..12]] {
        for (before, after) in [
            ("", ""),
            ("key=", "&model=big"),
            ("key: ", ", and more"),
            ("(", ")"),
            ("'", "'."),
            ("`", "`; then"),
            ("<b>", "</b>"),
            ("", "\nnext line"),
            ("", "\\nnext line"),
            ("", "\r\n\r\ndata: x"),
            ("το κλειδί ", "· και άλλα"),
            ("«", "»ναι"),
            ("", "ναι"),
            ("https://", "@example.com/a?b=c"),
            ("{\"a\": \"", "\", \"b\": [1, 2]}"),
            (
                "{\"a\": \"{\\\"k\\\":\\\"",
                "\\\",\\\"n\\\":\\\"x\\ty\\\"}\"}",
            ),
            ("%22", "%22%2C%20next"),
        ] {
            assert_eq!(
                redactor.text(&format!("{before}{own}{after}")),
                format!("{before}***{after}"),
            );
        }
    }
    // The rest of the word goes with the key, and nothing after it does.
    let word = format!("{key}-and_more/of+it= stays");
    assert_eq!(redactor.text(&word), "*** stays");
    // A stream of the same length keeps each place.
    let mut stream = redactor.stream_of_same_length();
    let text = format!("a {}xyz, b", &key[..10]);
    let mut shown = stream.push(text.as_bytes());
    shown.extend(stream.finish());
    assert_eq!(
        String::from_utf8(shown).unwrap(),
        format!("a {}, b", "*".repeat(13))
    );
}

/// A passphrase has spaces. After its beginning no more is hidden than it could be long, and no letter is cut in two.
#[test]
fn a_mark_does_not_swallow_a_whole_text() {
    let own = "κωδικός με κενά, 24";
    let redactor = Redactor::new([&secret(own)]);
    let text = format!("κωδικ {}", "και μετά ένα μεγάλο κείμενο 😀 ".repeat(9));
    let shown = redactor.text(&text);
    let rest = shown.strip_prefix("***").unwrap();
    assert!(text.ends_with(rest), "{shown}");
    // As long as the secret, and the word that stands there then.
    let hidden = text.len() - rest.len();
    assert!(hidden <= own.len() + "κείμενο".len(), "{hidden}: {shown}");
    for cut in [
        "κωδικ😀😀😀😀😀😀😀😀",
        "κωδικ€€€€€€€€€€€€€€€",
        "κωδικzzzzzzzzzzzzzzzzzzzzzzzzzz",
    ] {
        assert!(!redactor.text(cut).contains('\u{fffd}'), "{cut}");
    }
}

#[test]
fn every_split_gives_the_same_text() {
    let (key, word) = (key(), "κωδικός-ασφαλείας");
    let redactor = Redactor::new([&secret(&key), &secret(word)]);
    let text = forms(&key)
        .into_iter()
        .chain(forms(word))
        .collect::<Vec<_>>()
        .join(" και ");
    let whole = all_at_once(&redactor, text.as_bytes());
    let shown = String::from_utf8(whole.clone()).unwrap();
    assert_eq!(
        shown.matches("***").count(),
        forms(&key).len() + forms(word).len(),
        "{shown}"
    );
    for at in 0..=text.len() {
        let mut stream = redactor.stream();
        let mut found = stream.push(&text.as_bytes()[..at]);
        found.extend(stream.push(&text.as_bytes()[at..]));
        found.extend(stream.finish());
        assert_eq!(found, whole, "split at {at}");
    }
    let mut stream = redactor.stream();
    let mut found: Vec<u8> = text.bytes().flat_map(|byte| stream.push(&[byte])).collect();
    found.extend(stream.finish());
    assert_eq!(found, whole);
}

#[test]
fn a_stream_never_shows_a_part_before_it_is_sure() {
    let key = key();
    let redactor = Redactor::new([&secret(&key)]);
    let mut stream = redactor.stream();
    let mut shown = String::from_utf8(stream.push(format!("a {}", &key[..7]).as_bytes())).unwrap();
    assert_eq!(shown, "a ");
    for byte in key[7..].bytes() {
        shown.push_str(&String::from_utf8(stream.push(&[byte])).unwrap());
        assert!(!shown.contains(&key[..2]), "{shown}");
    }
    // A stream that ends in the middle of a secret does not show what it held back.
    let mut stream = redactor.stream();
    let mut shown = stream.push(&key.as_bytes()[..20]);
    shown.extend(stream.finish());
    assert_eq!(shown, b"***");
}

#[test]
fn secrets_that_overlap_hide_both() {
    let (one, two) = (["12345678", "abcdef"].concat(), ["5678", "zzzzzz"].concat());
    let redactor = Redactor::new([&secret(&one), &secret(&two)]);
    // The beginning of the first one ends in the middle of the second one.
    assert_eq!(redactor.text(&format!("x 1234{two} y")), "x *** y");
    assert_eq!(redactor.text(&format!("{one}{two}")).replace('*', ""), "");
}

#[test]
fn a_json_value_is_cleaned_in_names_and_texts() {
    let key = key();
    let redactor = Redactor::new([&secret(&key)]);
    let value = json!({"ok": true, "n": 3, (key.clone()): [key.clone(), {"σημείωση": format!("το κλειδί {key}")}]});
    assert_eq!(
        redactor.value(&value),
        json!({"ok": true, "n": 3, "***": ["***", {"σημείωση": "το κλειδί ***"}]})
    );
}

#[test]
fn a_redactor_without_secrets_changes_nothing() {
    let none: [&Secret; 0] = [];
    let text = "sk-test 100% \\u0041 %41 καλημέρα";
    assert_eq!(Redactor::new(none).text(text), text);
}

#[test]
fn a_secret_shows_nothing_of_itself() {
    let secret = secret(&key());
    assert_eq!(format!("{secret:?}"), "***");
    assert_eq!(format!("{:?}", Redactor::new([&secret])), "Redactor(1)");
}

#[test]
fn a_text_that_is_no_secret_is_refused() {
    for wrong in [
        "",
        "short",
        "       a",
        "with a\nline-break",
        " space-before",
        "space-after ",
        "nul\0-in-the-middle",
    ] {
        assert_eq!(
            Secret::new(wrong.as_bytes().to_vec()).unwrap_err().code(),
            Code::SecretInvalid,
            "{wrong:?}"
        );
    }
    let error = Secret::new(vec![b'x'; 65 * 1024]).unwrap_err();
    assert_eq!(error.code(), Code::SecretInvalid);
    assert_eq!(
        Secret::new(vec![0xff; 20]).unwrap_err().code(),
        Code::SecretInvalid
    );
    assert!(Secret::new("κωδικός-με κενό".as_bytes().to_vec()).is_ok());
}

/// What a tool can print to make the redactor work hard or hold back much.
fn awkward(key: &str) -> Vec<(String, String, usize)> {
    // The first sign of the secret in hexadecimal, in Base64 and as it is.
    let firsts = [
        hex(key)[..1].to_owned(),
        STANDARD.encode(key)[..1].to_owned(),
        key[..1].to_owned(),
    ];
    let breaks = ["\\n", "\n", "\r\n", "\\r\\n", "\\u000a", "%0A", "\\x0a"];
    const SIZE: usize = 1 << 20;
    let mut found = Vec::new();
    for first in &firsts {
        found.push((format!("{first} repeated"), first.clone(), SIZE));
        for line in breaks {
            found.push((
                format!("{first} and then only {line:?}"),
                format!("\0{first}{line}"),
                SIZE,
            ));
            found.push((
                format!("{first}{line:?} repeated"),
                format!("{first}{line}"),
                SIZE,
            ));
            found.push((
                format!("{first}{line:?}{line:?} repeated"),
                format!("{first}{line}{line}"),
                SIZE,
            ));
        }
    }
    for part in [
        "%", "\\", "%7", "\\u", "\\x", "\\u00", "\\ud83d", "%25", "\\\\",
    ] {
        found.push((format!("{part:?} repeated"), part.to_owned(), SIZE));
    }
    // A form that stops right before it would be hidden, and one that stops in the middle.
    for form in forms(key) {
        for part in [7, 10, 15, form.len() / 2] {
            found.push((
                format!("{:?} repeated", &form[..part]),
                form[..part].to_owned(),
                SIZE / 8,
            ));
        }
    }
    found
}

/// The text of one row: a zero stands before a beginning that comes only once.
fn long_text(part: &str, size: usize) -> Vec<u8> {
    let (once, again) = part
        .strip_prefix('\0')
        .map_or(("", part), |part| part.split_at(1));
    let mut text = once.as_bytes().to_vec();
    while text.len() < size {
        text.extend_from_slice(again.as_bytes());
    }
    text
}

/// Nothing that a tool prints makes the redactor slow, and it never holds back much. A text of twice the length takes twice
/// the time; what grows faster needs hours here. The limit of time is generous, because other programs run too.
#[test]
fn no_text_makes_the_redactor_slow() {
    const HELD: usize = 1024;
    let key = key();
    let redactor = Redactor::new([&secret(&key)]);
    let rows = awkward(&key);
    let next = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|threads| {
        for _ in 0..4 {
            threads.spawn(|| {
                while let Some((name, part, length)) =
                    rows.get(next.fetch_add(1, std::sync::atomic::Ordering::SeqCst))
                {
                    let text = long_text(part, *length);
                    let mut answers = Vec::new();
                    for size in [1, 7, 4096] {
                        let start = std::time::Instant::now();
                        let mut stream = redactor.stream();
                        let mut shown = Vec::new();
                        for piece in text.chunks(size) {
                            shown.extend(stream.push(piece));
                            let held = held(&stream);
                            assert!(
                                held <= HELD,
                                "{name}, pieces of {size}: {held} bytes are held"
                            );
                            assert!(
                                start.elapsed().as_secs() < 60,
                                "{name}, pieces of {size}: too slow"
                            );
                        }
                        shown.extend(stream.finish());
                        answers.push(shown);
                    }
                    assert!(
                        answers[0] == answers[1] && answers[1] == answers[2],
                        "{name}: a cut changes the answer"
                    );
                }
            });
        }
    });
}

/// A secret that repeats itself, or one of signs that also begin an escape, can be read in many ways at the same place.
#[test]
fn no_secret_makes_the_redactor_slow() {
    for own in [
        "\\".repeat(40),
        "3".repeat(40),
        "ab".repeat(20),
        "%25".repeat(14),
        "\\\"".repeat(20),
        "7\\n".repeat(13),
    ] {
        let redactor = Redactor::new([&secret(&own)]);
        for part in [
            own.as_str(),
            "\\",
            "3",
            "ab",
            "%25",
            "%33",
            "\\\"",
            "\\x33",
            "\\u0033",
            "\\\\",
            "7\\n",
        ] {
            let text = String::from_utf8(long_text(part, 1 << 16)).unwrap();
            let start = std::time::Instant::now();
            let mut stream = redactor.stream();
            let mut shown = Vec::new();
            for piece in text.as_bytes().chunks(1) {
                shown.extend(stream.push(piece));
                assert!(
                    held(&stream) <= 1024 && start.elapsed().as_secs() < 20,
                    "{own:?} in {part:?}"
                );
            }
            shown.extend(stream.finish());
            let whole = redactor.text(&text);
            assert!(
                shown == whole.as_bytes(),
                "{own:?} in {part:?}: a cut changes the answer"
            );
        }
        assert_eq!(redactor.text(&format!("[{own}]")), "[***]");
    }
    // The older of two readings that meet counts, so nothing of the escape is left before the mark.
    let redactor = Redactor::new([&secret(&"3".repeat(12))]);
    assert_eq!(redactor.text(&format!("[%33{}]", "3".repeat(11))), "[***]");
}

/// A long secret is hidden while it comes in. Nobody waits for its end.
#[test]
fn a_long_secret_is_not_held_back() {
    let own: String = (0..4000u32)
        .map(|number| char::from(b'!' + u8::try_from(number * number % 89).unwrap()))
        .collect();
    let redactor = Redactor::new([&secret(&own)]);
    for form in forms(&own) {
        let mut stream = redactor.stream();
        let mut shown = Vec::new();
        for piece in form.as_bytes().chunks(100) {
            shown.extend(stream.push(piece));
            assert!(held(&stream) <= 100, "{} bytes are held", held(&stream));
        }
        shown.extend(stream.finish());
        assert!(
            shown.starts_with(b"***") && shown.len() < 12,
            "{}",
            String::from_utf8_lossy(&shown)
        );
    }
}

/// A stream says how much it holds back.
fn held(stream: &harness_trust::redact::Stream) -> usize {
    let text = format!("{stream:?}");
    text.trim_start_matches("Stream(")
        .split(' ')
        .next()
        .unwrap()
        .parse()
        .unwrap()
}

/// An encoder ends a line after a full line and never twice in a row, so two signs of a line break are read over.
#[test]
fn a_secret_over_lines_is_gone_and_other_lines_stay() {
    let key = key();
    let redactor = Redactor::new([&secret(&key)]);
    let encoded = STANDARD.encode(&key);
    for line in ["\n", "\r\n", "\\n", "\\r\\n", "\\u000d\\u000a", "%0D%0A"] {
        for width in [1, 4, 9] {
            let letters: Vec<char> = encoded.trim_end_matches('=').chars().collect();
            let lines: Vec<String> = letters
                .chunks(width)
                .map(|part| part.iter().collect())
                .collect();
            assert_eq!(
                redactor.text(&lines.join(line)),
                "***",
                "{line:?} after {width}"
            );
        }
    }
    // The line break before it is no part of it.
    for line in ["\n", "\\n", "%0A", "\\u000a"] {
        let text = format!("a{line}{}{line}b", hex(&key));
        assert_eq!(redactor.text(&text), format!("a{line}***{line}b"));
    }
    for text in ["7\n\n\n3", "7\\n\\n\\n\\n", "c\r\n\r\n2s"] {
        assert_eq!(redactor.text(text), text);
    }
}

/// JSON writes a letter outside of the first 65,536 as two escapes.
#[test]
fn a_letter_of_two_escapes_is_read() {
    let own = "κλειδί-🔑-🔒-abc";
    let redactor = Redactor::new([&secret(own)]);
    let ascii: String = own
        .encode_utf16()
        .map(|unit| format!("\\u{unit:04x}"))
        .collect();
    assert_eq!(redactor.text(&format!("[{ascii}]")), "[***]");
    for cut in 0..=ascii.len() {
        let mut stream = redactor.stream();
        let mut shown = stream.push(&ascii.as_bytes()[..cut]);
        shown.extend(stream.push(&ascii.as_bytes()[cut..]));
        shown.extend(stream.finish());
        assert_eq!(shown, b"***", "cut at {cut}");
    }
    assert_eq!(
        redactor.text(r"\ud83d and \ud83d\u0041"),
        r"\ud83d and \ud83d\u0041"
    );
}

/// No star: the first one of the mark would look like the next letter of a secret that has a star at this place. Secrets with
/// stars have a test of their own.
fn a_secret() -> impl Strategy<Value = String> {
    prop_oneof![
        "[a-zA-Z0-9]{8,40}",
        "[!-)+-~]{8,40}",
        "[%25u\\\\/+]{8,24}",
        "[α-ωΑ-Ω]{4,12}",
        "(ab){4,9}c?"
    ]
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 3000, failure_persistence: None, ..ProptestConfig::default() })]

    /// The text is made of forms and beginnings of secrets and of other text, and cut anywhere.
    #[test]
    fn no_split_and_no_form_lets_a_secret_through(
        secrets in prop::collection::vec(a_secret(), 1..4),
        pieces in prop::collection::vec((0..4usize, 0..14usize, any::<prop::sample::Index>(), "[ a-z%\\\\=α-ω]{0,6}"), 1..8),
        cuts in prop::collection::vec(any::<prop::sample::Index>(), 0..12),
    ) {
        let opaque: Vec<Secret> = secrets.iter().map(|text| secret(text)).collect();
        let redactor = Redactor::new(&opaque);
        let mut text = String::new();
        for (which, form, end, other) in &pieces {
            let own = &secrets[which % secrets.len()];
            let mut form = forms(own).swap_remove(*form);
            if other.len() % 3 == 0 {
                let ends: Vec<usize> = form.char_indices().map(|(at, _)| at).chain([form.len()]).collect();
                form.truncate(ends[end.index(ends.len())]);
            }
            text.push_str(&form);
            text.push_str(other);
        }
        let whole = all_at_once(&redactor, text.as_bytes());
        let mut places: Vec<usize> = cuts.iter().map(|cut| cut.index(text.len() + 1)).chain([0, text.len()]).collect();
        places.sort_unstable();
        let mut stream = redactor.stream();
        let mut found = Vec::new();
        for pair in places.windows(2) {
            found.extend(stream.push(&text.as_bytes()[pair[0]..pair[1]]));
        }
        found.extend(stream.finish());
        prop_assert_eq!(String::from_utf8_lossy(&found), String::from_utf8_lossy(&whole));
        let shown = String::from_utf8_lossy(&whole).into_owned();
        for own in &secrets {
            for form in forms(own) {
                prop_assert!(!shown.contains(&form), "{own:?} is in {shown:?}");
            }
            let beginning: String = own.char_indices().take_while(|(at, _)| *at < 8).map(|(_, letter)| letter).collect();
            prop_assert!(!shown.contains(&beginning), "the beginning of {own:?} is in {shown:?}");
        }
    }

    #[test]
    fn other_text_stays_as_it_is(text in "[ -~α-ωά-ώ\\n]{0,200}", own in "[A-Z0-9]{20,40}") {
        let redactor = Redactor::new([&secret(&own)]);
        prop_assert_eq!(redactor.text(&text), text);
    }
}

/// Whoever shows a text while it is still written shows each piece as an event of its own. A reader puts the pieces together again.
#[test]
fn pieces_together_show_what_the_whole_text_shows() {
    let (key, word) = (key(), "κωδικός-ασφαλείας");
    let redactor = Redactor::new([&secret(&key), &secret(word)]);
    let text = format!("α {key}. s {word}, sk sk- τέλος {}", &key[..5]);
    let whole = redactor.text(&text);
    assert!(whole.contains("***"), "{whole}");
    let letters: Vec<String> = text.chars().map(String::from).collect();
    for size in [1, 2, 3, 7, 64] {
        let cut: Vec<String> = letters.chunks(size).map(<[String]>::concat).collect();
        let last = cut.len() - 1;
        let all = cut
            .iter()
            .enumerate()
            .map(|(at, piece)| (piece.as_str(), at == last));
        let (shown, _) = redactor.pieces(all);
        let together: String = shown.iter().map(|piece| piece.text.as_str()).collect();
        assert_eq!(together, whole, "pieces of {size}");
        assert!(!shown[last].is_holding);
    }
}

/// Between two pieces something else can come, or nothing for a long time. Then the reader gets what is held, which is never more than the end
/// of a text would show, and the rest of the secret is hidden all the same.
#[test]
fn a_piece_that_nobody_waits_for_does_not_open_the_next_one() {
    let key = key();
    let redactor = Redactor::new([&secret(&key)]);
    for cut in 1..key.len() {
        let (head, tail) = (format!("α {}", &key[..cut]), format!("{} β", &key[cut..]));
        let (shown, settled) = redactor.pieces([(head.as_str(), true), (tail.as_str(), true)]);
        assert_eq!(shown[0].text, redactor.text(&head), "cut at {cut}");
        assert_eq!(
            shown[1].text,
            if cut < 8 { "*** β" } else { " β" },
            "cut at {cut}"
        );
        assert_eq!(settled, 2);
    }
}

/// The number of settled pieces says what a caller has to send again. Without those before it, the rest is shown the same.
#[test]
fn what_is_settled_is_not_needed_again() {
    let key = key();
    let redactor = Redactor::new([&secret(&key)]);
    let text = format!("ένα δύο {key} τρία s τέσσερα {key} πέντε");
    let letters: Vec<String> = text.chars().map(String::from).collect();
    let cut: Vec<String> = letters.chunks(3).map(<[String]>::concat).collect();
    let asked: Vec<(&str, bool)> = cut.iter().map(|piece| (piece.as_str(), false)).collect();
    let (whole, _) = redactor.pieces(asked.iter().copied());
    let mut from = 0;
    for end in 1..=asked.len() {
        let (shown, settled) = redactor.pieces(asked[from..end].iter().copied());
        assert_eq!(shown.last(), whole.get(end - 1), "after {end} pieces");
        from += settled;
    }
    assert!(from > 0, "nothing was ever settled");
    let (none, settled) = Redactor::new(&[]).pieces([("s", false), ("κ", false)]);
    assert!(none.iter().all(|piece| !piece.is_holding));
    assert_eq!(settled, 2);
}
