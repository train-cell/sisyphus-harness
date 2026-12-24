//! What holds for every output of a program: an error weighs more than a warning, and a total weighs most.

use super::sheet::{Kind, Sheet, weight};
use super::signs::{Level, is_total, level, place};

pub(super) fn mark(sheet: &mut Sheet<'_>) {
    for at in 0..sheet.len() {
        let line = sheet.lines.get(at);
        let (weight, kind) = if is_total(line) {
            (weight::TOTAL, Kind::Other)
        } else {
            match level(line) {
                Level::Error => (weight::DETAIL, Kind::Error),
                Level::Trouble => (weight::CODE, Kind::Other),
                Level::Warning => (weight::WARNING, Kind::Warning),
                Level::Info => (weight::PLAIN, Kind::Other),
                Level::None if place(line).is_some() => (weight::PRINTED, Kind::Detail),
                Level::None => continue,
            }
        };
        sheet.set(at, weight, kind);
    }
}
