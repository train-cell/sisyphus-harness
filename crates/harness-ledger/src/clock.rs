//! Time for the ledger. Tests use a fixed clock, so their times and days never change.

use crate::error::{LedgerError, Result};
use harness_protocol::rules::is_date_time;
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use time::OffsetDateTime;
use time::macros::format_description;

/// Source of the current time, in milliseconds since the Unix epoch.
pub trait Clock: Send + Sync {
    /// The current time in UTC milliseconds.
    fn now_ms(&self) -> i64;
}

/// The operating system clock.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> i64 {
        // A clock before 1970 or after the year 292 million is not a real case; the ledger
        // would then store 0 or the largest value, and both sort before real times.
        let elapsed = SystemTime::now().duration_since(UNIX_EPOCH);
        elapsed.map_or(0, |span| {
            i64::try_from(span.as_millis()).unwrap_or(i64::MAX)
        })
    }
}

/// A clock that stands still until a test moves it.
#[derive(Debug)]
pub struct FixedClock {
    millis: AtomicI64,
}

impl FixedClock {
    /// A clock that shows `millis` until it is moved.
    #[must_use]
    pub const fn new(millis: i64) -> Self {
        Self {
            millis: AtomicI64::new(millis),
        }
    }

    /// Sets the time to `millis`.
    pub fn set(&self, millis: i64) {
        self.millis.store(millis, Ordering::SeqCst);
    }

    /// Moves the time forward by `millis`.
    pub fn advance(&self, millis: i64) {
        self.millis.fetch_add(millis, Ordering::SeqCst);
    }
}

impl Clock for FixedClock {
    fn now_ms(&self) -> i64 {
        self.millis.load(Ordering::SeqCst)
    }
}

/// Formats milliseconds as `YYYY-MM-DDTHH:MM:SS.mmmZ`, the UTC form of the protocol.
#[must_use]
pub fn utc_text(millis: i64) -> String {
    let format =
        format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]");
    let text = to_datetime(millis).and_then(|moment| moment.format(&format).ok());
    // The clock never produces a time that cannot be formatted; the fallback keeps the text valid.
    text.map_or_else(
        || "1970-01-01T00:00:00.000".to_owned(),
        |body| format!("{body}Z"),
    )
}

/// The milliseconds of a UTC text made by `utc_text`, or `None` when the text is not one.
#[must_use]
pub fn utc_millis(text: &str) -> Option<i64> {
    let body = text.strip_suffix('Z')?;
    let format =
        format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]");
    let moment = time::PrimitiveDateTime::parse(body, &format)
        .ok()?
        .assume_utc();
    i64::try_from(moment.unix_timestamp_nanos() / 1_000_000).ok()
}

/// The milliseconds of any UTC time that a contract allows, also one without a fraction, as somebody else wrote it.
#[must_use]
pub fn contract_millis(text: &str) -> Option<i64> {
    utc_millis(&utc_input("", text).ok()?)
}

/// The revision that a change gives a row whose `updated_at` is its revision (decision 0002, "Repeats"): the clock's
/// time, or one millisecond after the row's own revision when the clock has not moved past it. A revision never
/// repeats, so a base that was read before a change is stale after it, even within one millisecond.
#[must_use]
pub fn revision_after(current: Option<&str>, now_ms: i64) -> String {
    let floor = current
        .and_then(utc_millis)
        .map_or(i64::MIN, |millis| millis + 1);
    utc_text(now_ms.max(floor))
}

/// The UTC day of the milliseconds, as `YYYY-MM-DD`.
#[must_use]
pub fn day_text(millis: i64) -> String {
    let format = format_description!("[year]-[month]-[day]");
    to_datetime(millis)
        .and_then(|moment| moment.format(&format).ok())
        .unwrap_or_else(|| "1970-01-01".to_owned())
}

fn to_datetime(millis: i64) -> Option<OffsetDateTime> {
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(millis) * 1_000_000).ok()
}

/// True when the text has the form the ledger stores, `YYYY-MM-DDTHH:MM:SS.mmmZ`, and is a time that exists.
/// Comparing two such texts as strings orders them by time.
#[must_use]
pub fn is_utc_text(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() == 24
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            4 | 7 => *byte == b'-',
            10 => *byte == b'T',
            13 | 16 => *byte == b':',
            19 => *byte == b'.',
            23 => *byte == b'Z',
            _ => byte.is_ascii_digit(),
        })
        && time::OffsetDateTime::parse(text, &time::format_description::well_known::Rfc3339).is_ok()
}

/// The form that the ledger stores of a time that a caller gave. The contract type `UtcTime` allows no fraction or 1 to
/// 9 digits of it; the ledger compares times as text, so it keeps one form, cut to milliseconds. `path` names the member
/// in the refusal of a text that is no UTC time.
pub(crate) fn utc_input(path: &str, text: &str) -> Result<String> {
    if !is_date_time(text) {
        return Err(LedgerError::ContractRule {
            path: path.into(),
            message: "a UTC time is expected, for example 2026-12-23T10:00:00.000Z".into(),
        });
    }
    let (seconds, rest) = text.split_at(19);
    let fraction: String = rest
        .chars()
        .filter(char::is_ascii_digit)
        .chain(std::iter::repeat('0'))
        .take(3)
        .collect();
    Ok(format!("{seconds}.{fraction}Z"))
}

/// The UTC text that comes `seconds` before a stored time, for cutoffs.
#[must_use]
pub fn utc_before(now_ms: i64, seconds: i64) -> String {
    utc_text(now_ms - seconds * 1000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utc_text_has_milliseconds_and_the_z_suffix() {
        // 2026-12-23T18:00:00.250Z
        assert_eq!(utc_text(1_798_048_800_250), "2026-12-23T18:00:00.250Z");
    }

    #[test]
    fn day_text_is_the_utc_day_even_just_before_midnight() {
        assert_eq!(day_text(1_798_048_800_250), "2026-12-23");
        // One millisecond before midnight UTC is still the old day.
        assert_eq!(day_text(1_798_761_599_999), "2026-12-31");
        assert_eq!(day_text(1_798_761_600_000), "2027-01-01");
    }

    #[test]
    fn fixed_clock_moves_only_when_told() {
        let clock = FixedClock::new(1_000);
        assert_eq!(clock.now_ms(), 1_000);
        clock.advance(250);
        assert_eq!(clock.now_ms(), 1_250);
        clock.set(5);
        assert_eq!(clock.now_ms(), 5);
    }

    #[test]
    fn system_clock_is_after_2020() {
        assert!(SystemClock.now_ms() > 1_577_836_800_000);
    }
}
