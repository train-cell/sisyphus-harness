//! No secret comes through the redactor, in any form and with any split. The secrets here are put together at run time.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD};
use harness_trust::Code;
use harness_trust::redact::Redactor;
use harness_trust::secrets::Secret;
use proptest::prelude::*;
use serde_json::json;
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
