//! Names inside an artifact. A name is compared in NFC (the composed form), in every script: the NFC
//! and the NFD form of one name are one name, which is how macOS may hand a name back. Names that
//! differ only by case or by normalization are refused, and so are others that one disk takes for one file (`ß` and `ss`).

use std::collections::BTreeMap;

use unicode_normalization::{UnicodeNormalization, is_nfc as already_nfc};

use crate::error::{ErrorCode, StoreError};

/// Longest relative path the protocol allows, in bytes of its text.
pub const MAX_PATH_BYTES: usize = 4096;

fn refuse(message: impl Into<String>) -> StoreError {
    StoreError::new(ErrorCode::ArtifactPath, message)
}

/// The normal form (NFC) of one name.
#[must_use]
pub fn nfc(name: &str) -> String {
    name.nfc().collect()
}

/// True when a name is already in NFC form, so that reading it back gives the same text.
#[must_use]
pub fn is_nfc(name: &str) -> bool {
    already_nfc(name)
}

/// The key that makes two names equal when the disk of a Mac takes them for one: they differ only by case or by normalization, or by a letter
/// that stands for others (`ß` and `ss`, `ſ` and `s`, the final sigma and the ordinary one). No artifact holds it: names are
/// compared by it, and the file of a lock is named after it.
#[must_use]
pub fn fold_key(name: &str) -> String {
    let mut key = String::with_capacity(name.len());
    for letter in name.nfd() {
        if letter == 'ı' {
            // Its capital is `I`, and still the disk keeps it apart from `i`.
            key.push(letter);
            continue;
        }
        // `ẞ` is no small letter and has no capital one, so it needs the first step.
        let capital = letter.to_lowercase().flat_map(char::to_uppercase);
        key.extend(capital.flat_map(char::to_lowercase));
    }
    nfc(&key)
}

fn is_control(code: char) -> bool {
    matches!(code, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}')
}

/// True for a sign that nobody sees: it has no width, or it turns the direction of the letters around it. With one of them
/// two names look like one, and `find.sh` looks like a text.
#[must_use]
pub const fn is_invisible(sign: char) -> bool {
    matches!(
        sign,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}' | '\u{180b}'..='\u{180f}'
            | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{3164}' | '\u{feff}'
            | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}' | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}'
            | '\u{e0000}'..='\u{e0fff}'
    )
}

/// Checks a relative path of an artifact and returns it in NFC form with `/` separators.
///
/// Refused: empty text, text over 4096 bytes, a leading slash, a backslash, a control character, a sign that nobody sees,
/// an empty segment, and the segments `.` and `..`.
pub fn safe_relative_path(path: &str) -> Result<String, StoreError> {
    if path.is_empty() || path.len() > MAX_PATH_BYTES {
        return Err(refuse("a path is empty or too long"));
    }
    if path.starts_with('/') {
        return Err(refuse("an absolute path is refused"));
    }
    if path.contains('\\') || path.chars().any(is_control) {
        return Err(refuse("a path holds a backslash or a control character"));
    }
    if path
        .chars()
        .any(|sign| is_invisible(sign) || matches!(sign, '\u{2028}' | '\u{2029}'))
    {
        return Err(refuse("a path holds a sign that nobody sees"));
    }
    let mut segments = Vec::new();
    for segment in path.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(refuse("a path has an empty, '.' or '..' segment"));
        }
        segments.push(nfc(segment));
    }
    Ok(segments.join("/"))
}

/// Refuses two paths that are the same name for `fold_key`.
pub fn check_distinct(paths: &[String]) -> Result<(), StoreError> {
    let mut seen: BTreeMap<String, &str> = BTreeMap::new();
    for path in paths {
        let key = fold_key(path);
        if let Some(other) = seen.insert(key, path) {
            return Err(refuse(format!(
                "two names differ only by case or form: {other} and {path}"
            )));
        }
    }
    Ok(())
}

/// True for an ID in the protocol form: a letter or digit first, then letters, digits and `_ . : -`,
/// at most 128 characters. Used for project and artifact IDs, which become folder names.
#[must_use]
pub fn is_id(text: &str) -> bool {
    let mut chars = text.chars();
    let first_ok = chars.next().is_some_and(|c| c.is_ascii_alphanumeric());
    first_ok
        && text.len() <= 128
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '-'))
}
