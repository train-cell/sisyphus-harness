//! Time and random IDs behind traits, so that tests are repeatable (decision 0002).

use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::{StoreError, lock};

/// The current time as whole seconds since the Unix epoch.
pub trait Clock: Send + Sync {
    fn now_unix(&self) -> i64;
}

/// The wall clock of this machine.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_unix(&self) -> i64 {
        match SystemTime::now().duration_since(UNIX_EPOCH) {
            Ok(elapsed) => i64::try_from(elapsed.as_secs()).unwrap_or(i64::MAX),
            // A clock before 1970 is far from any stored time; zero keeps ordering sane.
            Err(_) => 0,
        }
    }
}

/// A clock that stays where the test puts it.
#[derive(Debug)]
pub struct FixedClock {
    now: Mutex<i64>,
}

impl FixedClock {
    #[must_use]
    pub const fn new(now: i64) -> Self {
        Self {
            now: Mutex::new(now),
        }
    }

    /// Moves the clock forward (or back) by `seconds`.
    pub fn advance(&self, seconds: i64) -> Result<(), StoreError> {
        let mut now = lock(&self.now)?;
        *now += seconds;
        Ok(())
    }
}

impl Clock for FixedClock {
    fn now_unix(&self) -> i64 {
        // A poisoned clock cannot happen in tests that do not panic inside `advance`.
        self.now.lock().map_or(0, |now| *now)
    }
}

/// Source of new IDs. Every ID matches the `Id` pattern of the protocol.
pub trait IdSource: Send + Sync {
    /// A new ID that starts with `prefix` (lower-case letters only).
    fn next_id(&self, prefix: &str) -> String;
}

/// Random IDs from the system random generator.
#[derive(Debug, Clone, Copy, Default)]
pub struct RandomIds;

impl IdSource for RandomIds {
    fn next_id(&self, prefix: &str) -> String {
        format!("{prefix}-{:032x}", rand::random::<u128>())
    }
}

/// IDs 1, 2, 3 … with a prefix, for tests.
#[derive(Debug, Default)]
pub struct SequentialIds {
    next: AtomicU64,
}

impl IdSource for SequentialIds {
    fn next_id(&self, prefix: &str) -> String {
        let number = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        format!("{prefix}-{number:08}")
    }
}

/// Formats Unix seconds as `YYYY-MM-DDTHH:MM:SSZ`, the UTC form of the protocol.
#[must_use]
pub fn utc_text(unix_seconds: i64) -> String {
    let days = unix_seconds.div_euclid(86_400);
    let seconds_of_day = unix_seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        seconds_of_day / 3600,
        seconds_of_day % 3600 / 60,
        seconds_of_day % 60
    )
}

/// Days since 1970-01-01 to a proleptic Gregorian date (Howard Hinnant's algorithm).
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::utc_text;

    #[test]
    fn utc_text_matches_known_dates() {
        assert_eq!(utc_text(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc_text(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(utc_text(1_767_225_599), "2025-12-31T23:59:59Z");
    }
}
