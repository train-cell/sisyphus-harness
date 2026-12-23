//! Names inside an artifact: the normal form (NFC), the rules of a relative path, and the key that
//! tells two names apart only by case.
//!
//! Greek letters with accents are normalized from their decomposed (NFD) form, which is how macOS
//! often hands a name back. Combining marks outside that table cannot be normalized here, so such
//! a name is refused instead of guessed at.

use std::collections::BTreeMap;

use crate::error::{ErrorCode, StoreError};
use crate::names_table::GREEK_DECOMPOSITIONS;

/// Longest relative path the protocol allows, in bytes of its text.
pub const MAX_PATH_BYTES: usize = 4096;

fn refuse(message: impl Into<String>) -> StoreError {
    StoreError::new(ErrorCode::ArtifactPath, message)
}

fn decomposition(letter: u32) -> Option<&'static [u32]> {
    GREEK_DECOMPOSITIONS
        .binary_search_by_key(&letter, |(composed, _)| *composed)
        .ok()
        .map(|index| GREEK_DECOMPOSITIONS[index].1)
}

/// The composed letter of two parts, when the table has one.
fn compose_pair(base: u32, mark: u32) -> Option<u32> {
    GREEK_DECOMPOSITIONS
        .iter()
        .find_map(|&(composed, parts)| match *parts {
            [first, second] if first == base && second == mark => Some(composed),
            // A letter with two marks composes in two steps: its first two parts make the base.
            [first, second, last] if last == mark && pair_letter(first, second) == Some(base) => {
                Some(composed)
            }
            _ => None,
        })
}

fn pair_letter(first: u32, second: u32) -> Option<u32> {
    GREEK_DECOMPOSITIONS
        .iter()
        .find_map(|&(composed, parts)| match parts {
            &[a, b] if a == first && b == second => Some(composed),
            _ => None,
        })
}

/// A combining mark that the table cannot compose is left as it is, and then refused.
const fn is_combining_mark(code: u32) -> bool {
    matches!(
        code,
        0x0300..=0x036F | 0x1AB0..=0x1AFF | 0x1DC0..=0x1DFF | 0x20D0..=0x20FF | 0xFE20..=0xFE2F
    )
}

/// The normal form (NFC) of one name. Refuses a name that still has a combining mark afterwards.
pub fn nfc(name: &str) -> Result<String, StoreError> {
    let mut parts: Vec<u32> = Vec::with_capacity(name.len());
    for letter in name.chars() {
        match decomposition(u32::from(letter)) {
            Some(full) => parts.extend_from_slice(full),
            None => parts.push(u32::from(letter)),
        }
    }
    let mut composed: Vec<u32> = Vec::with_capacity(parts.len());
    for code in parts {
        if let Some(&last) = composed.last()
            && is_combining_mark(code)
            && let Some(joined) = compose_pair(last, code)
            && let Some(slot) = composed.last_mut()
        {
            *slot = joined;
            continue;
        }
        composed.push(code);
    }
    if composed.iter().any(|&code| is_combining_mark(code)) {
        return Err(refuse(
            "a name has a combining mark that is not in NFC form",
        ));
    }
    composed
        .into_iter()
        .map(|code| char::from_u32(code).ok_or_else(|| refuse("a name holds an invalid character")))
        .collect()
}

/// The key that makes two names equal when they differ only by letter case (Greek final sigma too).
#[must_use]
pub fn fold_key(nfc_name: &str) -> String {
    nfc_name
        .chars()
        .flat_map(char::to_lowercase)
        .map(|letter| if letter == 'ς' { 'σ' } else { letter })
        .collect()
}

/// True when a name is already in NFC form, so that reading it back gives the same text.
pub fn is_nfc(name: &str) -> bool {
    nfc(name).is_ok_and(|normal| normal == name)
}

/// C0 controls (U+0000 to U+001F), DEL (U+007F) and C1 controls (U+0080 to U+009F).
fn is_control(code: char) -> bool {
    matches!(code, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}')
}

/// Checks a relative path of an artifact and returns it in NFC form with `/` separators.
///
/// Refused: empty text, text over 4096 bytes, a leading slash, a backslash, a control character,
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
    let mut segments = Vec::new();
    for segment in path.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(refuse("a path has an empty, '.' or '..' segment"));
        }
        segments.push(nfc(segment)?);
    }
    Ok(segments.join("/"))
}

/// Refuses two paths that are the same name after normalization and case folding.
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
