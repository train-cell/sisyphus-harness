//! `node --test`. It has no format of its own, because its failures are stack traces. Only the names of its checks are missing
//! there: `✖ adds two numbers (0.406667ms)`, once where the check ran and once above its trace.

use crate::filters::sheet::{Kind, Sheet, weight};

pub(in crate::filters) fn mark(sheet: &mut Sheet<'_>) {
    for at in 0..sheet.len() {
        let line = sheet.lines.get(at).trim();
        if !line.ends_with("ms)") {
            continue;
        }
        if line.starts_with("✖ ") {
            sheet.set(at, weight::NAME, Kind::Failure);
        } else if line.starts_with("✔ ") {
            sheet.set(at, weight::NOISE, Kind::Passed);
        }
    }
}
