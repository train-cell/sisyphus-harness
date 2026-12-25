//! A name of a content that stays the same when a person would read the same in it (plan §10.6, "rejected memory"): without capitals, accents,
//! spaces and signs that nobody sees, with Latin letters for the Greek and Cyrillic ones that look like them, and without the names of files
//! and parts. What a sign of punctuation says stays, because in a command it can say much.

use super::{Parts, head};
use crate::hash::sha256_hex;
use crate::names::is_invisible;
use harness_protocol::canonical::canonical_json;
use harness_protocol::reader::{DEFAULT_MAX_BYTES, parse_strict};
use serde_json::Value;
use unicode_normalization::UnicodeNormalization;

/// Members that only name a part.
const NAMES: &[&str] = &["hook_id", "id", "name"];

/// The digest of all contents, in an order that does not come from their names.
pub(super) fn key_of(parts: &Parts) -> String {
    let mut each: Vec<String> = parts
        .values()
        .map(|part| match std::str::from_utf8(&part.bytes) {
            Ok(text) => sha256_hex(plain(&without_names(text)).as_bytes()),
            Err(_) => sha256_hex(&part.bytes),
        })
        .collect();
    each.sort();
    sha256_hex(each.join("\n").as_bytes())
}

/// JSON in one order, and a head without the line that names the part.
fn without_names(text: &str) -> String {
    if let Ok(Value::Object(mut members)) = parse_strict(text, DEFAULT_MAX_BYTES) {
        members.retain(|name, _| !NAMES.contains(&name.as_str()));
        return canonical_json(&Value::Object(members));
    }
    let Some(found) = head::of(text).filter(|head| head.members.is_some()) else {
        return text.to_owned();
    };
    let lines = found.raw.lines();
    let kept: Vec<&str> = lines
        .filter(|line| !line.to_ascii_lowercase().starts_with("name:"))
        .collect();
    text.replacen(found.raw, &kept.join("\n"), 1)
}

fn plain(text: &str) -> String {
    let seen = text.to_lowercase();
    let seen = seen.nfd().filter(|sign| {
        !matches!(sign, '\u{300}'..='\u{36f}' | '\u{fe00}'..='\u{fe0f}') && !is_invisible(*sign)
    });
    let seen: String = seen.nfc().collect();
    let words: Vec<String> = seen.split_whitespace().map(alike).collect();
    words.join(" ")
}

/// A word in the letters that look the same in Latin. A Latin letter between Greek ones is taken for the Greek one that it looks like;
/// between Latin ones it stays, so that `-n` and `-v` are two things.
fn alike(word: &str) -> String {
    let is_greek = word.chars().any(|letter| matches!(letter, 'α'..='ω'));
    let same = |letter| match letter {
        'α' | 'а' => 'a',
        'β' | 'в' => 'b',
        'с' => 'c',
        'ε' | 'е' => 'e',
        'η' | 'н' => 'h',
        'ι' | 'і' => 'i',
        'κ' | 'к' => 'k',
        'μ' | 'µ' | 'м' => 'm',
        'ν' => 'n',
        'ο' | 'о' => 'o',
        'ρ' | 'р' => 'p',
        'ς' => 'σ',
        'τ' | 'т' => 't',
        'υ' | 'у' => 'y',
        'χ' | 'х' => 'x',
        'ζ' => 'z',
        'v' if is_greek => 'n',
        'u' if is_greek => 'y',
        'w' if is_greek => 'ω',
        other => other,
    };
    word.chars().map(same).collect()
}
