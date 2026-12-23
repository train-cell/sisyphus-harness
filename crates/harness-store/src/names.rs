//! Names inside an artifact. A name is compared in NFC (the composed form), in every script: the NFC
//! and the NFD form of one name are one name, which is how macOS may hand a name back. Names that
//! differ only by case or by normalization are refused.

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

/// The key that makes two names equal when they differ only by case or by normalization: the NFC
/// form, in lower case, with the Greek final sigma written as the ordinary sigma.
#[must_use]
pub fn fold_key(name: &str) -> String {
    let lower = nfc(name).to_lowercase();
    nfc(&lower).replace('ς', "σ")
}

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
        segments.push(nfc(segment));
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
