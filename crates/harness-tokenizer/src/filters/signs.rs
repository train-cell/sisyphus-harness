//! What many programs write in the same way: a place in a file, the code of an error, a level, a total. Each of these looks at the
//! beginning of a line only, so a line of a megabyte costs no more than another.

use super::letters::place_before;

/// More of a line says nothing about what the line is.
const LOOKED_AT: usize = 400;

pub(super) fn head(line: &str) -> &str {
    &line[..place_before(line, LOOKED_AT)]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Severity {
    Error,
    Warning,
    Note,
}

/// The word with which a compiler begins its sentence.
pub(super) fn severity(text: &str) -> Option<Severity> {
    let text = text.trim_start();
    let begins = |word: &str| {
        text.get(..word.len())
            .is_some_and(|start| start.eq_ignore_ascii_case(word))
            && !text[word.len()..].starts_with(|sign: char| sign.is_alphanumeric())
    };
    if begins("error") || begins("fatal error") || begins("fatal") {
        Some(Severity::Error)
    } else if begins("warning") || begins("warn") {
        Some(Severity::Warning)
    } else if begins("note") || begins("help") || begins("info") {
        Some(Severity::Note)
    } else {
        None
    }
}

/// `E501`, `TS2322`, `RUF001`: capital letters and at least three digits.
pub(super) fn is_code(word: &str) -> bool {
    let digits = word.trim_start_matches(|sign: char| sign.is_ascii_uppercase());
    let letters = word.len() - digits.len();
    (1..=7).contains(&letters)
        && (3..=6).contains(&digits.len())
        && digits.bytes().all(|byte| byte.is_ascii_digit())
}

/// A place at the beginning of a line: `src/a.ts:3:4`, `a.ts(3,4)`. Gives the path and what stands behind the place.
pub(super) fn place(line: &str) -> Option<(&str, &str)> {
    let line = head(line).trim_start();
    let bytes = line.as_bytes();
    let mark = bytes
        .windows(2)
        .position(|pair| matches!(pair[0], b':' | b'(') && pair[1].is_ascii_digit())?;
    let path = &line[..mark];
    if !is_path(path) {
        return None;
    }
    let numbers = |sign: char| sign.is_ascii_digit() || matches!(sign, ':' | ',' | ')');
    Some((path, line[mark + 1..].trim_start_matches(numbers)))
}

/// A path to a file with an ending, in one word.
fn is_path(path: &str) -> bool {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let Some((stem, ending)) = name.rsplit_once('.') else {
        return false;
    };
    let is_ending = (1..=8).contains(&ending.len())
        && ending.bytes().all(|byte| byte.is_ascii_alphanumeric())
        && ending.bytes().any(|byte| byte.is_ascii_alphabetic());
    !stem.is_empty() && is_ending && !path.contains([' ', '\t', '"', '\''])
}

/// Whether a path belongs to somebody else: a library, a language or the system.
pub(super) fn is_library(path: &str) -> bool {
    const PARTS: [&str; 18] = [
        "node_modules/",
        "site-packages/",
        "dist-packages/",
        "node:",
        "/rustc/",
        "/.cargo/registry/",
        "/library/std/",
        "/library/core/",
        "/library/alloc/",
        "/lib/python",
        "/libexec/src/",
        "/go/src/",
        "/pkg/mod/",
        "/usr/lib/",
        "/usr/include/",
        "<frozen ",
        "/_pytest/",
        "native code",
    ];
    PARTS.iter().any(|part| path.contains(part))
}

/// How much a line sounds like trouble.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Level {
    None,
    /// A level that says that all is well.
    Info,
    Warning,
    /// A word that speaks of trouble, somewhere in a sentence.
    Trouble,
    Error,
}

pub(super) fn level(line: &str) -> Level {
    let line = head(line);
    let mut found = Level::None;
    let mut before = "";
    let mut at = 0;
    for word in line.split(|sign: char| !(sign.is_alphanumeric() || sign == '_')) {
        let end = at + word.len();
        if !word.is_empty() {
            found = found.max(level_of(word, before, &line[end..]));
            before = word;
        }
        // The sign between two words may have several bytes.
        at = end + line[end..].chars().next().map_or(0, char::len_utf8);
        if found == Level::Error {
            break;
        }
    }
    found
}

fn level_of(word: &str, before: &str, rest: &str) -> Level {
    let is_named = matches!(before, "level" | "severity" | "lvl");
    match word {
        "ERROR" | "FATAL" | "CRITICAL" | "PANIC" | "SEVERE" | "ERR" | "Traceback" => Level::Error,
        "WARN" | "WARNING" => Level::Warning,
        "INFO" | "DEBUG" | "TRACE" | "NOTICE" => Level::Info,
        "error" | "Error" | "fatal" | "critical" | "panic" => {
            if is_named || rest.starts_with(':') || rest.starts_with('[') {
                Level::Error
            } else if before == "0" || before == "no" {
                Level::None
            } else {
                Level::Trouble
            }
        }
        "warn" | "warning" | "Warning" => Level::Warning,
        "info" | "debug" | "trace" if is_named => Level::Info,
        "errors" | "failed" | "Failed" | "FAILED" | "FAIL" | "failure" | "exception" | "denied"
        | "refused" | "cannot" | "aborted" | "crashed" | "panicked"
            if before != "0" =>
        {
            Level::Trouble
        }
        _ if word.starts_with("ERR_") => Level::Error,
        _ if word.len() > 6 && (word.ends_with("Error") || word.ends_with("Exception")) => {
            Level::Error
        }
        _ if word.starts_with(is_greek) => greek_level(word, rest),
        _ => Level::None,
    }
}

fn is_greek(sign: char) -> bool {
    ('\u{370}'..='\u{3ff}').contains(&sign)
}

fn greek_level(word: &str, rest: &str) -> Level {
    const STEMS: [&str; 5] = ["σφαλμα", "αποτυχ", "απετυχ", "εξαιρεσ", "αδυνατ"];
    let plain: String = word
        .chars()
        .take(12)
        .flat_map(char::to_lowercase)
        .map(|sign| match sign {
            'ά' => 'α',
            'έ' => 'ε',
            'ή' => 'η',
            'ί' => 'ι',
            'ό' => 'ο',
            'ύ' => 'υ',
            'ώ' => 'ω',
            'ς' => 'σ',
            _ => sign,
        })
        .collect();
    if !STEMS.iter().any(|stem| plain.starts_with(stem)) {
        Level::None
    } else if rest.starts_with(':') {
        Level::Error
    } else {
        Level::Trouble
    }
}

/// `3 errors generated.`, `Found 2 warnings`, `4 failed, 400 passed`: a number before the word for what was counted.
pub(super) fn is_total(line: &str) -> bool {
    const COUNTED: [&str; 12] = [
        "error", "errors", "warning", "warnings", "problem", "problems", "failed", "passed",
        "failures", "failure", "issues", "issue",
    ];
    if line.len() > 200 {
        return false;
    }
    let mut words = line.split_ascii_whitespace().peekable();
    while let Some(word) = words.next() {
        let is_number = word.bytes().all(|byte| byte.is_ascii_digit());
        let next = words
            .peek()
            .map(|next| next.trim_matches(|sign: char| !sign.is_alphanumeric()));
        if is_number && next.is_some_and(|next| COUNTED.contains(&next)) {
            return true;
        }
    }
    false
}

/// `10:00:01` near the beginning.
pub(super) fn has_time(line: &str) -> bool {
    let start = &line.as_bytes()[..line.len().min(40)];
    start.windows(8).any(|part| {
        part.iter().enumerate().all(|(at, byte)| match at {
            2 | 5 => *byte == b':',
            _ => byte.is_ascii_digit(),
        })
    })
}
