//! What all runs together have used today and in this month.
//!
//! The clock of the computer can be changed, and nobody can tell the kernel what the right time is. So the sum of a day or a month begins
//! at the first used entry whose day is not before the beginning of it, and everything that was reserved after that entry counts, whatever day
//! it has. A new budget therefore comes only with a day, or a month, that is later than every one in which something was reserved.
//!
//! The price: when the clock has once stood far in the future, no sum begins anew until that day comes. The sums name the day, and
//! the owner can say that it was wrong. No sum begins at a wrong day, and what was used in it counts in every sum that had begun before it.

use super::{Totals, add};
use crate::clock::day_text;
use crate::error::{LedgerError, Result};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

/// What all runs together have used. The limits of the owner stand against it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Days {
    /// Everything of the provider today.
    pub provider_day: Totals,
    /// Everything today.
    pub day: Totals,
    /// Everything of this month.
    pub month: Totals,
    /// The clock has said this day before today, and it is later than today. The sums of today begin there.
    pub later_day: Option<String>,
    /// The same for the sum of the month, when the day is of a later month.
    pub later_month: Option<String>,
}

/// Where a sum begins: the place of an entry, and its day.
type Begin = Option<(i64, String)>;

pub(super) fn days_on(
    connection: &Connection,
    provider_id: &str,
    now_ms: i64,
    wrong_days: &[String],
) -> Result<Days> {
    let today = day_text(now_ms);
    let month = &today[..7];
    let begin = |first: &str| begin_on(connection, first, &today, wrong_days);
    let (of_day, of_month) = (begin(&today)?, begin(&format!("{month}-01"))?);
    let mut days = Days {
        provider_day: Totals::default(),
        day: Totals::default(),
        month: Totals::default(),
        later_day: later(of_day.as_ref(), |day| day > today.as_str()),
        later_month: later(of_month.as_ref(), |day| &day[..7] > month),
    };
    let Some((first_of_month, _)) = of_month else {
        return Ok(days);
    };
    let first_of_day = of_day.map_or(i64::MAX, |(place, _)| place);
    let mut statement = connection.prepare_cached(
        "SELECT rowid, provider_id = ?2, kind, tokens, cost_usd FROM budget_entries WHERE rowid >= ?1",
    )?;
    let mut rows = statement.query(params![first_of_month, provider_id])?;
    while let Some(row) = rows.next()? {
        add(&mut days.month, row, 2)?;
        if row.get::<_, i64>(0)? < first_of_day {
            continue;
        }
        add(&mut days.day, row, 2)?;
        if row.get(1)? {
            add(&mut days.provider_day, row, 2)?;
        }
    }
    Ok(days)
}

fn later(begin: Option<&(i64, String)>, is_later: impl Fn(&str) -> bool) -> Option<String> {
    begin
        .map(|(_, day)| day)
        .filter(|day| is_later(day))
        .cloned()
}

/// The first entry of which the day is `first` or later. One that was given back has used nothing and begins nothing. A wrong day is passed over while it is still to come. Once it is there, it is a
/// day like every other, so nobody can take today out of the count.
fn begin_on(
    connection: &Connection,
    first: &str,
    today: &str,
    wrong_days: &[String],
) -> Result<Begin> {
    let wrong = serde_json::to_string(wrong_days)
        .map_err(|error| LedgerError::Internal(error.to_string()))?;
    // Without the index SQLite would walk through the whole table to the first place that fits.
    let mut statement = connection.prepare_cached(
        "SELECT rowid, day_utc FROM budget_entries WHERE rowid = (
           SELECT min(rowid) FROM budget_entries INDEXED BY idx_budget_day
           WHERE day_utc >= ?1 AND kind != 'refunded'
             AND (day_utc <= ?2 OR day_utc NOT IN (SELECT value FROM json_each(?3))))",
    )?;
    Ok(statement
        .query_row(params![first, today, wrong], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .optional()?)
}
