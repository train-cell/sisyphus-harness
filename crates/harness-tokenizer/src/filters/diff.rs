//! Diffs. Every file and every place is named before many lines of one place are shown, and changed lines come before the
//! unchanged ones around them. The lines of generated files are only counted.

use super::lines::Lines;
use super::sheet::{Kind, Sheet, weight};

/// The text of a commit can stand before its diff.
const LOOKED_AT: usize = 300;
/// So many changed lines of each place come first, and so many come second.
const FIRST: u32 = 6;
const SECOND: u32 = 40;
const PLACE: u8 = weight::DIFFERENCE + 1;
/// Files that a program has written from another file.
const GENERATED: [&str; 12] = [
    "Cargo.lock",
    "Gemfile.lock",
    "Pipfile.lock",
    "composer.lock",
    "go.sum",
    "package-lock.json",
    "pnpm-lock.yaml",
    "poetry.lock",
    "uv.lock",
    "yarn.lock",
    ".min.js",
    ".min.css",
];

pub(super) fn is_diff(lines: &Lines<'_>) -> bool {
    (0..lines.len().min(LOOKED_AT)).any(|at| {
        let line = lines.get(at);
        line.starts_with("diff --git ") || line.starts_with("diff --cc ") || {
            line.starts_with("--- ")
                && lines.get(at + 1).starts_with("+++ ")
                && lines.get(at + 2).starts_with("@@ -")
        }
    })
}

/// How many lines of the old and of the new file a place still has. So a removed line `-- a` is no name of a file.
#[derive(Default)]
struct Rest {
    old: u32,
    new: u32,
}

impl Rest {
    /// `@@ -10,7 +10,9 @@`
    fn of(line: &str) -> Option<Self> {
        let mut words = line.strip_prefix("@@ ")?.split(' ');
        let mut size = |sign: char| {
            let range = words.next()?.strip_prefix(sign)?;
            range
                .split_once(',')
                .map_or(Some(1), |(_, size)| size.parse().ok())
        };
        Some(Self {
            old: size('-')?,
            new: size('+')?,
        })
    }

    fn is_over(&self) -> bool {
        self.old == 0 && self.new == 0
    }

    fn take(&mut self, old: u32, new: u32) {
        self.old = self.old.saturating_sub(old);
        self.new = self.new.saturating_sub(new);
    }
}

pub(super) fn mark(sheet: &mut Sheet<'_>) {
    let mut rest = Rest::default();
    let mut is_generated = false;
    // The line `diff --git`, until a better name of the file comes.
    let mut header = None;
    let mut changes = 0;
    for at in 0..sheet.len() {
        let line = sheet.lines.get(at);
        if !rest.is_over() {
            // Empty lines are not on the sheet, but they count in both files.
            let empty = sheet.lines.number(at) - sheet.lines.number(at - 1) - 1;
            rest.take(empty, empty);
        }
        if !rest.is_over() && !line.starts_with("diff --git ") {
            let is_change = line.starts_with(['+', '-']);
            changes += u32::from(is_change);
            match line.as_bytes().first() {
                Some(b'+') => rest.take(0, 1),
                Some(b'-') => rest.take(1, 0),
                Some(b'\\') => {}
                _ => rest.take(1, 1),
            }
            let (weight, kind) = match (is_generated, is_change) {
                (true, _) => (weight::NOISE, Kind::Generated),
                (false, false) => (weight::PLAIN, Kind::Unchanged),
                (false, true) if changes <= FIRST => (weight::DIFFERENCE, Kind::Changed),
                (false, true) if changes <= SECOND => (weight::DETAIL, Kind::Changed),
                (false, true) => (weight::CODE, Kind::Changed),
            };
            sheet.set(at, weight, kind);
            continue;
        }
        if let Some(size) = Rest::of(line) {
            rest = size;
            changes = 0;
            let weight = if is_generated { weight::FAINT } else { PLACE };
            sheet.set(at, weight, Kind::Other);
        } else if line.starts_with("diff --") {
            header = Some(at);
            is_generated = is_generated_file(line);
            sheet.set(at, weight::NAME, Kind::File);
        } else if let Some(name) = line.strip_prefix("+++ ") {
            // One name of a file is enough, and this one is short. A file that is gone has it only in the first line.
            let is_gone = name.starts_with("/dev/null");
            is_generated = is_generated || is_generated_file(name);
            if let Some(header) = header.take_if(|_| !is_gone) {
                sheet.set(header, weight::FAINT, Kind::Other);
            }
            let is_named = header.is_some();
            let weight = if is_named {
                weight::FAINT
            } else {
                weight::NAME
            };
            sheet.set(at, weight, if is_named { Kind::Other } else { Kind::File });
        } else if line.starts_with("--- ") {
            sheet.set(at, weight::FAINT, Kind::Other);
        } else if line.starts_with("index ") || line.starts_with("\\ ") {
            sheet.set(at, weight::NOISE, Kind::Other);
        } else if is_change_of_file(line) {
            sheet.set(at, weight::FAULT, Kind::Other);
        } else {
            header = None;
            sheet.set(at, weight::DETAIL, Kind::Other);
        }
    }
}

fn is_change_of_file(line: &str) -> bool {
    const WORDS: [&str; 8] = [
        "new file",
        "deleted file",
        "rename ",
        "copy ",
        "similarity ",
        "old mode",
        "new mode",
        "Binary files",
    ];
    WORDS.iter().any(|word| line.starts_with(word))
}

fn is_generated_file(name: &str) -> bool {
    let name = name.trim_end_matches(['\t', '"']);
    GENERATED.iter().any(|ending| name.ends_with(ending))
}
