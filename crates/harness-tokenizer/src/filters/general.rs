//! What holds for every output of a program: an error weighs more than a warning. A total says how it went, but it names no fault,
//! so whatever does comes before it. The filters of the test programs know their own totals, and those weigh most.

use super::sheet::{Kind, Sheet, weight};
use super::signs::{Level, is_total, level, place};

/// A program with more totals than this counts while it works, as `make` does with one `1 warning generated.` for each file. Then
/// a total weighs what its words say.
const MOST_TOTALS: usize = 20;

pub(super) fn mark(sheet: &mut Sheet<'_>) {
    let lines = sheet.lines;
    let totals = (0..lines.len()).filter(|at| is_total(lines.get(*at)));
    let has_few = totals.take(MOST_TOTALS + 1).count() <= MOST_TOTALS;
    for at in 0..lines.len() {
        let line = lines.get(at);
        let (weight, kind) = if has_few && is_total(line) {
            (weight::DETAIL - 1, Kind::Other)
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
