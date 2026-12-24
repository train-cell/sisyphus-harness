//! Plain logs. Errors come first, then warnings. A line that comes again and again, but for its numbers and its time, is shown
//! twice and then counted. One that speaks of trouble is shown more often while there is room.

use super::sheet::{Kind, Sheet, weight};
use super::signs::{Level, has_time, head, level};
use std::collections::HashMap;

/// So often a line with the same words is shown.
const SAME: u32 = 2;
/// More different lines than this are not told apart. It bounds the memory for a text that never repeats itself.
const MOST_SHAPES: usize = 100_000;
/// A part of so many lines has to look like a log.
const LOG_SHARE: usize = 3;
/// So many lines from the beginning are looked at.
const LOOKED_AT: usize = 300;

pub(super) fn is_log(sheet_lines: impl Iterator<Item = impl AsRef<str>>) -> bool {
    let (mut all, mut like) = (0, 0);
    for line in sheet_lines.take(LOOKED_AT) {
        let line = line.as_ref();
        all += 1;
        let start = line
            .trim_start()
            .split_ascii_whitespace()
            .next()
            .unwrap_or("");
        let has_level = level(start) != Level::None || is_record(line);
        if has_time(line) || has_level {
            like += 1;
        }
    }
    all > 0 && like * LOG_SHARE >= all
}

/// One JSON object in a line, with a level in it.
fn is_record(line: &str) -> bool {
    line.starts_with('{') && head(line).contains("\"level\"")
}

pub(super) fn mark(sheet: &mut Sheet<'_>) {
    let mut shapes: HashMap<u64, u32> = HashMap::new();
    for at in 0..sheet.len() {
        let line = sheet.lines.get(at);
        let (weight, kind) = match level(line) {
            Level::Error => (weight::FAULT, Kind::Error),
            Level::Trouble => (weight::DETAIL, Kind::Other),
            Level::Warning => (weight::WARNING, Kind::Warning),
            Level::Info | Level::None => (weight::PLAIN, Kind::Other),
        };
        sheet.set(at, weight, kind);
        let shape = shape_of(line);
        if shapes.len() >= MOST_SHAPES && !shapes.contains_key(&shape) {
            continue;
        }
        let times = shapes.entry(shape).or_default();
        *times += 1;
        if *times > SAME {
            // The numbers of an error can be the place where it happened.
            let is_trouble = weight >= weight::DETAIL;
            let weight = if is_trouble {
                weight::PRINTED
            } else {
                weight::NOISE
            };
            sheet.set(at, weight, Kind::Repeated);
        }
    }
}

/// A digest of a line in which every word with a digit counts as the same word: times, numbers and IDs change, the sentence
/// stays. Two different lines with one digest would cost a line of a log, and nothing else.
fn shape_of(line: &str) -> u64 {
    const START: u64 = 0xcbf2_9ce4_8422_2325;
    const STEP: u64 = 0x0100_0000_01b3;
    let mix = |digest: u64, byte: u8| (digest ^ u64::from(byte)).wrapping_mul(STEP);
    let mut digest = START;
    for word in head(line).split_inclusive(|sign: char| !sign.is_alphanumeric()) {
        let has_digit = word.bytes().any(|byte| byte.is_ascii_digit());
        let known = if has_digit { "0" } else { word };
        digest = known.bytes().fold(digest, mix);
    }
    digest
}
