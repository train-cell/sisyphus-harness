//! What the records of a measurement share, whether it is of a computer or of a model: its time, its age, and what a row that
//! does not read means.

use crate::clock::{utc_input, utc_millis};
use crate::error::{LedgerError, Result};
use serde_json::Value;

/// How far the time of a measurement may lie ahead. The program that measures and the kernel read the same clock, so more
/// than this is a wrong time, and a wrong time would make an old measurement look new for ever.
const AHEAD_MS: i64 = 5 * 60 * 1000;

/// `measured_utc` of a record in the stored form. A time that has not come yet is refused.
pub(crate) fn time_of(record: &Value, now_ms: i64) -> Result<String> {
    let given = record["measured_utc"].as_str().unwrap_or_default();
    let measured = utc_input("/measured_utc", given)?;
    if utc_millis(&measured).is_none_or(|millis| millis > now_ms + AHEAD_MS) {
        return Err(LedgerError::ContractRule {
            path: "/measured_utc".into(),
            message: "this time has not come yet; look at the clock of this computer".into(),
        });
    }
    Ok(measured)
}

/// Seconds since the measurement; 0 for one that lies a little ahead. `None` when it lies further ahead: the clock was wrong
/// then, or it is wrong now.
pub(crate) fn age_seconds(measured_utc: &str, now_ms: i64) -> Option<i64> {
    let measured = utc_millis(measured_utc)?;
    (measured <= now_ms + AHEAD_MS).then(|| ((now_ms - measured) / 1000).max(0))
}

/// One wrong bit makes a text that is no text. SQLite does not notice it, so it is an error of the value and not of the file.
pub(crate) fn unreadable(error: rusqlite::Error) -> LedgerError {
    use rusqlite::Error::{
        FromSqlConversionFailure, IntegralValueOutOfRange, InvalidColumnType, Utf8Error,
    };
    match error {
        FromSqlConversionFailure(..)
        | InvalidColumnType(..)
        | IntegralValueOutOfRange(..)
        | Utf8Error(..) => {
            LedgerError::Corrupt(format!("the stored measurement does not read: {error}"))
        }
        other => other.into(),
    }
}
