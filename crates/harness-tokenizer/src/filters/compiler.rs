//! Compilers, type checkers and linters. A message is a head with its severity or its code, a place, and then code with a sign
//! below it. Heads and places of errors come first, then what the sign says, then the code.

use super::lines::Lines;
use super::sheet::{Kind, Sheet, weight};
use super::signs::{Level, Severity, head, is_code, level, place, severity};

/// The words with which a build tells what it does. They matter only while somebody waits.
const STEPS: [&str; 12] = [
    "Compiling ",
    "Checking ",
    "Downloading ",
    "Downloaded ",
    "Building ",
    "Fresh ",
    "Finished ",
    "Updating ",
    "Locking ",
    "Blocking ",
    "Installing ",
    "Linking ",
];

/// The severity of the message that begins with this line. A message has a place, so a sentence about an error is none.
pub(super) fn diagnostic(lines: &Lines<'_>, at: usize) -> Option<Severity> {
    let line = head(lines.get(at));
    let word = line.split([' ', '\t']).next().unwrap_or("");
    // `error[E0308]: mismatched types` and `D103 Missing docstring`, with their place in the next line.
    if arrow(lines.get(at + 1)).is_some() {
        return if is_code(word) {
            Some(Severity::Error)
        } else {
            severity(line)
        };
    }
    if let Some((path, rest)) = place(line) {
        // The compiler of Go names no severity: everything it says is an error.
        let is_go = path.ends_with(".go") && !path.ends_with("_test.go");
        let is_said = is_go && !line.starts_with([' ', '\t']) && rest.starts_with(' ');
        return of_place(rest).or(is_said.then_some(Severity::Error));
    }
    // `  12:4  error  'y' is not defined  no-undef`, below the name of its file.
    let row = line.strip_prefix("  ")?.trim_start();
    let rest = row.trim_start_matches(|sign: char| sign.is_ascii_digit() || sign == ':');
    let is_row = row.len() > rest.len() + 2 && row[..row.len() - rest.len()].contains(':');
    if is_row && rest.starts_with("  ") {
        severity(rest)
    } else {
        None
    }
}

/// What stands behind a place: a severity, a code or the name of a rule.
fn of_place(rest: &str) -> Option<Severity> {
    let text = rest.trim_start_matches([':', ' ', '-']);
    if let Some(severity) = severity(text) {
        return Some(severity);
    }
    let word = text.split([' ', ':']).next().unwrap_or("");
    let is_rule = word.starts_with("lint/") || word.starts_with("assist/");
    (is_code(word) || is_rule || word == "parse").then_some(Severity::Error)
}

/// The place behind `-->`.
fn arrow(line: &str) -> Option<&str> {
    let line = head(line).trim_start();
    let line = line
        .strip_prefix("--> ")
        .or_else(|| line.strip_prefix("::: "))?;
    place(line).map(|(path, _)| path)
}

/// `12 | let a = 1;` and `   |     ^ expected`, also with a sign that marks the line. Gives what stands behind the bar.
fn behind_bar(line: &str) -> Option<&str> {
    let line = line
        .trim_start()
        .trim_start_matches(['>', '×'])
        .trim_start();
    let line = line.trim_start_matches(|sign: char| sign.is_ascii_digit() || sign == ' ');
    line.strip_prefix('|').or_else(|| line.strip_prefix('│'))
}

/// `    ^^^^ expected String`: the text beside the sign, or nothing when there is only a sign.
fn pointer(text: &str) -> Option<&str> {
    let text = text.trim_start();
    let rest = text.trim_start_matches(['^', '~', '-', '+', '━', '╰', '─']);
    (rest.len() < text.len()).then(|| rest.trim())
}

pub(super) fn mark(sheet: &mut Sheet<'_>) {
    let mut within: Option<Severity> = None;
    let mut file = None;
    for at in 0..sheet.len() {
        let line = sheet.lines.get(at);
        let is_row = line.starts_with("  ") && place(line).is_none();
        // `error: could not compile` has no place, and beside other messages it is one of them.
        let found = diagnostic(sheet.lines, at)
            .or_else(|| line.starts_with("error: ").then_some(Severity::Error));
        if let Some(found) = found {
            within = Some(found);
            let (weight, kind) = of_head(found);
            sheet.set(at, weight, kind);
            if is_row && let Some(file) = file {
                sheet.set(file, weight, Kind::Detail);
            }
            continue;
        }
        if !line.starts_with([' ', '\t']) {
            file = Some(at);
        }
        if is_step(line) {
            sheet.set(at, weight::NOISE, Kind::Step);
        } else if let Some(severity) = within {
            if let Some((weight, kind)) = of_body(line, severity) {
                sheet.set(at, weight, kind);
            } else if sheet.lines.begins_block(at) || !line.starts_with(' ') {
                within = None;
            }
        }
    }
}

fn of_head(severity: Severity) -> (u8, Kind) {
    match severity {
        Severity::Error => (weight::FAULT, Kind::Error),
        Severity::Warning => (weight::WARNING, Kind::Warning),
        Severity::Note => (weight::PRINTED, Kind::Detail),
    }
}

/// A line below the head of a message.
fn of_body(line: &str, severity: Severity) -> Option<(u8, Kind)> {
    let line = head(line);
    let is_error = severity == Severity::Error;
    let text = line.trim_start();
    if arrow(line).is_some() {
        let weight = if is_error {
            weight::FAULT
        } else {
            weight::WARNING
        };
        return Some((weight, Kind::Detail));
    }
    // What a linter says stands behind one sign.
    if let Some(said) = text.strip_prefix(['!', '×', '✖']) {
        let weight = if is_error {
            weight::DETAIL
        } else {
            weight::WARNING
        };
        return said.starts_with(' ').then_some((weight, Kind::Detail));
    }
    let light = (weight::PRINTED, Kind::Detail);
    if text.starts_with("= ") || text.starts_with("i ") || super::signs::severity(text).is_some() {
        return Some(light);
    }
    let code = behind_bar(line).or_else(|| pointer(text).map(|_| text))?;
    let weight = match pointer(code) {
        _ if !is_error => weight::PRINTED,
        Some("") => weight::PRINTED + 1,
        Some(_) => weight::CODE + 1,
        None if code.trim().is_empty() => weight::FAINT,
        None => weight::CODE,
    };
    Some((weight, Kind::Code))
}

/// `Linking CXX executable app failed: ...` is what somebody looks for, and no step.
fn is_step(line: &str) -> bool {
    let text = line.trim_start();
    STEPS.iter().any(|step| text.starts_with(step)) && level(line) < Level::Trouble
}
