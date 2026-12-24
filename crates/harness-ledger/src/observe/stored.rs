//! Values out of the store, each one only when it has its type. Somebody else can have changed the file, or a disk can have broken it. The
//! observer asks for the same page until it has kept it, so one bad value must never cost the page.

use rusqlite::Row;
use serde_json::Value;

/// The largest number that every program reads as the same one (`SAFE_MAX` of the contracts). The kernel sends no larger one.
pub(super) const MOST: i64 = 9_007_199_254_740_991;

pub(super) fn text(row: &Row<'_>, at: usize) -> Option<String> {
    let value = row.get_ref(at).ok()?;
    value.as_str().ok().map(str::to_owned)
}

pub(super) fn number(row: &Row<'_>, at: usize) -> Option<i64> {
    row.get_ref(at).ok()?.as_i64().ok()
}

/// `null` when nobody can read it.
pub(crate) fn json(row: &Row<'_>, at: usize) -> Value {
    let value = row.get_ref(at).ok();
    let text = value.and_then(|value| value.as_str().ok());
    text.and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or_default()
}

/// How many, or how long. Less than nothing is no answer.
pub(super) fn amount(value: &Value) -> Option<i64> {
    value.as_i64().filter(|amount| (0..=MOST).contains(amount))
}
