//! Small rules shared by the validator and the typed models: time, text length and equality.

use crate::canonical::canonical_json;
use serde_json::{Number, Value};
use std::collections::HashSet;

/// The largest integer that a double holds exactly (ADR 0001).
pub const SAFE_MAX: f64 = 9_007_199_254_740_991.0;

/// The length of a text in code points, which is how the schemas count text.
#[must_use]
pub fn code_points(text: &str) -> usize {
    text.chars().count()
}

/// UTC only: `YYYY-MM-DDTHH:MM:SS`, an optional fraction of 1 to 9 digits, then `Z`. The date must exist.
#[must_use]
pub fn is_date_time(text: &str) -> bool {
    let Some(body) = text.strip_suffix('Z') else {
        return false;
    };
    let bytes = body.as_bytes();
    if bytes.len() < 19 {
        return false;
    }
    let (head, rest) = bytes.split_at(19);
    let separators_ok = head[4] == b'-'
        && head[7] == b'-'
        && head[10] == b'T'
        && head[13] == b':'
        && head[16] == b':';
    if !separators_ok {
        return false;
    }
    let fraction_ok = match rest {
        [] => true,
        [b'.', digits @ ..] => (1..=9).contains(&digits.len()) && all_digits(digits),
        _ => false,
    };
    let parts = (
        all_digit_value(&head[0..4]),
        all_digit_value(&head[5..7]),
        all_digit_value(&head[8..10]),
        all_digit_value(&head[11..13]),
        all_digit_value(&head[14..16]),
        all_digit_value(&head[17..19]),
    );
    let (Some(year), Some(month), Some(day), Some(hour), Some(minute), Some(second)) = parts else {
        return false;
    };
    fraction_ok
        && (1..=12).contains(&month)
        && (1..=days_in_month(year, month)).contains(&day)
        && hour <= 23
        && minute <= 59
        && second <= 59
}

/// The number of days in a month. February counts the leap years of the Gregorian calendar.
#[must_use]
pub fn days_in_month(year: u32, month: u32) -> u32 {
    match month {
        2 => {
            let leap =
                year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
            if leap { 29 } else { 28 }
        }
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn all_digits(bytes: &[u8]) -> bool {
    bytes.iter().all(u8::is_ascii_digit)
}

fn all_digit_value(bytes: &[u8]) -> Option<u32> {
    if bytes.is_empty() || !all_digits(bytes) {
        return None;
    }
    bytes.iter().try_fold(0u32, |total, byte| {
        Some(total * 10 + u32::from(byte - b'0'))
    })
}

/// A JSON number as a double. Every number that the reader makes fits, so the result is exact.
#[must_use]
pub fn number_value(number: &Number) -> f64 {
    number.as_f64().unwrap_or(f64::NAN)
}

/// Equality of two JSON values as the schemas read it: numbers by value, booleans only with booleans.
#[must_use]
pub fn deep_equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::Number(a), Value::Number(b)) => number_value(a) == number_value(b),
        (Value::String(a), Value::String(b)) => a == b,
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(x, y)| deep_equal(x, y))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, value)| b.get(key).is_some_and(|other| deep_equal(value, other)))
        }
        _ => false,
    }
}

/// The place of the first item that is equal to an earlier one. Two JSON values are equal exactly when
/// their canonical texts are, so a set of texts finds a repetition in one pass over a long list.
#[must_use]
pub fn first_repeated(items: &[Value]) -> Option<usize> {
    let mut seen = HashSet::with_capacity(items.len());
    items
        .iter()
        .position(|item| !seen.insert(canonical_json(item)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn date_times_follow_the_dialect() {
        assert!(is_date_time("2026-02-28T23:59:59Z"));
        assert!(is_date_time("2024-02-29T00:00:00.123456789Z"));
        assert!(!is_date_time("2026-02-29T00:00:00Z"));
        assert!(!is_date_time("2026-13-01T00:00:00Z"));
        assert!(!is_date_time("2026-01-01T24:00:00Z"));
        assert!(!is_date_time("2026-01-01T00:00:00+01:00"));
        assert!(!is_date_time("2026-01-01T00:00:00.Z"));
        assert!(!is_date_time("2026-01-01T00:00:00.1234567890Z"));
        assert!(!is_date_time("2026-01-01 00:00:00Z"));
    }

    #[test]
    fn equality_is_by_value_for_numbers() {
        assert!(deep_equal(&serde_json::json!(1), &serde_json::json!(1.0)));
        assert!(!deep_equal(&serde_json::json!(true), &serde_json::json!(1)));
    }
}
