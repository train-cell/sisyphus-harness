//! What the changes of the harness have cost and what they have saved, and the pause when a month has cost more (plan §10.5, H8
//! "Accounting", H11 "Payback example").
//!
//! Everything is worked out from the records: the costs from the budget entries of the trials, also of those that failed or were stopped, and
//! the savings from real sessions. The engine cannot send any of it. Dollars, tokens and minutes of a person stand side by side. They are
//! never added to each other, and what nobody knows is never zero.
//!
//! A change that repairs something wrong or unsafe does not have to pay for itself. It is shown, and the month does not count it.

mod costs;
mod damage;
mod savings;

use self::costs::{Bill, Costs, asked_by};
pub use self::damage::{Damage, damage};
use self::savings::Savings;
pub use self::savings::surely_less;
use crate::budget;
use crate::clock::{utc_millis, utc_text};
use crate::codec::{canonical, check_id, enum_of, from_stored, to_json};
use crate::error::Result;
use crate::evolution::candidates::CandidateStatus;
use crate::evolution::look;
use crate::ledger::Ledger;
use crate::observe::stored;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// A month needs a month: nothing is judged before.
const A_MONTH_MS: i64 = 30 * DAY_MS;
/// A person needs so long to read a change of text. Nobody has a watch on them, so it is an estimate.
const READING_MINUTES: f64 = 2.0;

/// Tokens and dollars of the same requests. They are two measures of one thing and never a sum.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Spent {
    pub tokens: i64,
    pub cost_usd: f64,
    /// Whether every request has a price. If not, the dollars are "at least".
    pub is_cost_known: bool,
}

impl Spent {
    const NOTHING: Self = Self {
        tokens: 0,
        cost_usd: 0.0,
        is_cost_known: true,
    };

    fn plus(self, other: Self) -> Self {
        Self {
            tokens: self.tokens.saturating_add(other.tokens),
            cost_usd: self.cost_usd + other.cost_usd,
            is_cost_known: self.is_cost_known && other.is_cost_known,
        }
    }
}

/// What one task needs less with the new version. Zero as long as the difference can be chance.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct EachTask {
    pub tokens: f64,
    /// `None` when a request of these sessions had no price.
    pub cost_usd: Option<f64>,
    pub sessions_old: i64,
    pub sessions_new: i64,
}

/// What a change has saved in real work.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Saving {
    pub each: EachTask,
    /// Tasks that ended well with the new version at work, from the canary on.
    pub tasks: i64,
    pub saved: Spent,
}

/// The account of one trial. A trial that has brought no change has costs, too.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Account {
    pub trial_id: String,
    pub cluster_id: String,
    pub artifact_id: String,
    pub begun_at: String,
    pub candidate_id: Option<String>,
    pub status: Option<CandidateStatus>,
    /// `safety` or `correctness`: it does not have to pay for itself.
    pub exempt_reason: Option<String>,
    pub cost: Spent,
    /// Tokens that are put aside for requests which have not ended.
    pub set_aside_tokens: i64,
    /// Estimated, once a person has read the change. Nobody measures a person.
    pub reading_minutes: f64,
    /// `None` until enough sessions had each version.
    pub saving: Option<Saving>,
}

/// What decides whether a month was worth it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Measure {
    /// The known costs are above the known savings, or something was paid and every price is known.
    Usd,
    Tokens,
}

/// One month of all trials together, without those that do not have to pay for themselves.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Month {
    pub from_utc: String,
    pub to_utc: String,
    pub spent: Spent,
    pub saved: Spent,
    pub measure: Measure,
    /// Saved less spent, in that measure. Below zero: the month has cost more than it saved.
    pub result: f64,
}

/// The harness begins no trial by itself. A pause whose record does not read is a pause, too, and what does not read is `None`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Pause {
    pub began_at: Option<String>,
    pub month: Option<Month>,
}

impl Pause {
    #[must_use]
    pub const fn is_damaged(&self) -> bool {
        self.began_at.is_none() || self.month.is_none()
    }
}

/// What the tries of lessons have used (D47). A lesson repairs something wrong, so it does not have to pay for itself: no month counts this.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Lessons {
    pub last_30_days: Spent,
    /// Tokens that are put aside for requests which have not ended.
    pub set_aside_tokens: i64,
}

/// The whole picture for a person.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Accounts {
    /// The newest first.
    pub accounts: Vec<Account>,
    pub last_30_days: Month,
    /// From the beginning of the last month of the calendar in which something was spent, and which is over, until now. So nothing that was
    /// spent on its last day slips through between two months, and what came of it later counts for it.
    pub since_last_costs: Option<Month>,
    /// The first moment at which a month is judged. `None` when nothing was spent.
    pub judged_from: Option<String>,
    pub pause: Option<Pause>,
    pub lessons: Lessons,
}

/// From this moment on, and before that one. And only what is newer than these places in the lists of the ledger, whatever the clock said.
#[derive(Clone, Copy)]
struct Window {
    from_ms: i64,
    to_ms: i64,
    after_entry: i64,
    after_event: i64,
}

impl Window {
    const ALL: Self = Self {
        from_ms: i64::MIN,
        to_ms: i64::MAX,
        after_entry: 0,
        after_event: 0,
    };

    /// Whether a saving of this moment counts, with its last event. A moment that does not read is in no month.
    fn has(self, at_ms: Option<i64>, last_event: i64) -> bool {
        let at_ms = at_ms.unwrap_or(i64::MIN);
        self.from_ms <= at_ms && at_ms < self.to_ms && last_event > self.after_event
    }
}

/// The last word of the owner. What was before it does not count.
struct Word {
    /// For people only.
    at_ms: i64,
    entry: i64,
    event: i64,
}

impl Word {
    /// A place that does not read excludes nothing: then the owner hears of a loss once more.
    fn last(connection: &Connection) -> Result<Self> {
        let sql = "SELECT ended_at, entries_through, events_through FROM economy_pauses
                   WHERE ended_by = 'owner' ORDER BY pause_number DESC LIMIT 1";
        let last = connection.query_row(sql, [], |row| {
            Ok(Self {
                at_ms: stored::text(row, 0)
                    .as_deref()
                    .and_then(utc_millis)
                    .unwrap_or(0),
                entry: stored::number(row, 1).unwrap_or(0),
                event: stored::number(row, 2).unwrap_or(0),
            })
        });
        let never = Self {
            at_ms: 0,
            entry: 0,
            event: 0,
        };
        Ok(last.optional()?.unwrap_or(never))
    }
}

/// Everything that the months are worked out from, read once.
struct Books {
    costs: Costs,
    savings: Savings,
    now_ms: i64,
    word: Word,
}

impl Books {
    /// `is_whole`: with all savings that there ever were, and not only with those of the two months.
    fn open(connection: &Connection, now_ms: i64, is_whole: bool) -> Result<Self> {
        let costs = Costs::all(connection)?;
        let mut books = Self {
            costs,
            savings: Savings::default(),
            now_ms,
            word: Word::last(connection)?,
        };
        let calendar = books.calendar().map_or(now_ms, |window| window.from_ms);
        let from_ms = if is_whole {
            i64::MIN
        } else {
            calendar.min(now_ms - A_MONTH_MS)
        };
        books.savings = Savings::on(connection, from_ms)?;
        Ok(books)
    }

    fn until_now(&self, from_ms: i64) -> Window {
        Window {
            from_ms,
            to_ms: self.now_ms.saturating_add(1),
            after_entry: self.word.entry,
            after_event: self.word.event,
        }
    }

    fn last_30_days(&self) -> Month {
        self.month(self.until_now(self.now_ms - A_MONTH_MS))
    }

    /// From the beginning of the last month of the calendar in which something was used, and which is over.
    fn calendar(&self) -> Option<Window> {
        let begin_ms = month_begin(self.now_ms);
        let before = self.costs.moments(self.word.entry).flatten();
        let last_ms = before.filter(|at| *at < begin_ms).max()?;
        Some(self.until_now(month_begin(last_ms)))
    }

    fn since_last_costs(&self) -> Option<Month> {
        self.calendar().map(|window| self.month(window))
    }

    /// The first moment at which a month is judged: a month after the first cost that counts. `None` when nothing was spent.
    fn judged_from(&self) -> Option<i64> {
        let first = self.costs.moments(self.word.entry).flatten().min();
        // Whoever has made one while the clock was ahead has made it by now.
        let first = first.map(|first| first.min(self.now_ms).saturating_add(A_MONTH_MS));
        // When no date of them reads, nobody can say that it is too early.
        let is_undated = self.costs.moments(self.word.entry).any(|at| at.is_none());
        first.or(is_undated.then_some(self.now_ms))
    }

    fn month(&self, window: Window) -> Month {
        let spent = self.costs.since(window);
        let saved = self.savings.since(window);
        let (measure, result) = outcome(spent, saved);
        // A word that the clock puts into the future was said at some time before now.
        let said_ms = Some(self.word.at_ms).filter(|at| *at <= self.now_ms);
        Month {
            from_utc: utc_text(window.from_ms.max(said_ms.unwrap_or(window.from_ms))),
            to_utc: utc_text(window.to_ms),
            spent,
            saved,
            measure,
            result,
        }
    }
}

/// The accounts of the newest trials, the two months, and the pause as it stands.
pub fn read(ledger: &Ledger, limit: i64) -> Result<Accounts> {
    let now_ms = ledger.now_ms();
    ledger.read(|connection| {
        let mut books = Books::open(connection, now_ms, true)?;
        Ok(Accounts {
            last_30_days: books.last_30_days(),
            since_last_costs: books.since_last_costs(),
            judged_from: books.judged_from().map(utc_text),
            accounts: newest(connection, &mut books, limit)?,
            pause: open_pause(connection)?,
            lessons: Costs::of_lessons(connection, &books.costs)?.shown_from(now_ms - A_MONTH_MS),
        })
    })
}

/// Looks at both months, and begins or ends the pause: it begins when one of them is in the red, and it ends by itself when the last 30 days
/// have saved more than they cost and the other month is not in the red. It is asked before each trial, in a transaction of its own, because a trial that is
/// refused writes nothing.
pub fn judge(ledger: &Ledger) -> Result<Option<Pause>> {
    ledger.write(|tx| judge_in(ledger, tx))
}

/// `judge`, in a transaction that the caller holds.
pub fn judge_in(ledger: &Ledger, tx: &Transaction<'_>) -> Result<Option<Pause>> {
    let now_ms = ledger.now_ms();
    let mut books = Books::open(tx, now_ms, false)?;
    record(tx, &mut books)?;
    let (recent, calendar) = (books.last_30_days(), books.since_last_costs());
    let is_red = |month: &Month| month.result < 0.0;
    if let Some(pause) = open_pause(tx)? {
        // Zero is not enough. Who never saves anything would otherwise spend every second month.
        if recent.result <= 0.0 || calendar.as_ref().is_some_and(is_red) {
            return Ok(Some(pause));
        }
        end_in(ledger, tx, "paid", None)?;
        return Ok(None);
    }
    let is_time = books.judged_from().is_some_and(|from| now_ms >= from);
    // One good month does not make up for the other: who spends every 31 days never has the costs among the last 30.
    let Some(bad) = Some(recent).into_iter().chain(calendar).find(is_red) else {
        return Ok(None);
    };
    if !is_time {
        return Ok(None);
    }
    let pause = Pause {
        began_at: Some(utc_text(now_ms)),
        month: Some(bad),
    };
    tx.execute(
        "INSERT INTO economy_pauses (began_at, month_json) VALUES (?1, ?2)",
        params![pause.began_at, canonical(&to_json(&pause.month)?)],
    )?;
    Ok(Some(pause))
}

/// Writes into the record of each change what its trial has cost and what it has saved in the last 30 days (plan §10.5). What was only
/// expected before the trial makes room for what was counted.
pub fn record_in(ledger: &Ledger, tx: &Transaction<'_>) -> Result<()> {
    record(tx, &mut Books::open(tx, ledger.now_ms(), false)?)
}

fn record(tx: &Transaction<'_>, books: &mut Books) -> Result<()> {
    let sql = "SELECT candidate_id FROM evolution_candidates";
    let mut statement = tx.prepare_cached(sql)?;
    let rows = statement.query_map([], |row| row.get(0))?;
    let all: Vec<String> = rows.collect::<rusqlite::Result<_>>()?;
    // Whatever the owner has said about the pause, the change has saved it.
    let month = Window {
        from_ms: books.now_ms - A_MONTH_MS,
        to_ms: books.now_ms.saturating_add(1),
        ..Window::ALL
    };
    for candidate_id in all {
        if let Some(run_id) = asked_by(tx, &candidate_id)? {
            keep_cost(
                tx,
                &candidate_id,
                books.costs.bill(&run_id, Some(&candidate_id)),
            )?;
        }
        let Some(saving) = books.savings.of(&candidate_id, month) else {
            continue;
        };
        let Spent {
            tokens,
            cost_usd,
            is_cost_known,
        } = saving.saved;
        tx.execute(
            "UPDATE evolution_economics SET measured_saving_30d_tokens = ?2, measured_saving_30d_usd = ?3 WHERE candidate_id = ?1",
            params![candidate_id, tokens, is_cost_known.then_some(cost_usd)],
        )?;
    }
    Ok(())
}

/// The cost of the trial of one change.
pub fn record_cost_in(tx: &Transaction<'_>, candidate_id: &str) -> Result<()> {
    let Some(run_id) = asked_by(tx, candidate_id)? else {
        return Ok(());
    };
    let bill = Costs::of_change(tx, &run_id)?.bill(&run_id, Some(candidate_id));
    keep_cost(tx, candidate_id, bill)
}

/// Writes down what a trial has cost, together with what is still put aside for it, because that can be spent in the next moment. One that has
/// asked nobody keeps the number that it came with.
fn keep_cost(tx: &Transaction<'_>, candidate_id: &str, bill: Bill) -> Result<()> {
    let cost = bill.used.plus(bill.aside);
    if cost == Spent::NOTHING {
        return Ok(());
    }
    tx.execute(
        "UPDATE evolution_economics SET trial_cost_tokens = ?2, trial_cost_usd = ?3 WHERE candidate_id = ?1",
        params![candidate_id, cost.tokens, cost.is_cost_known.then_some(cost.cost_usd)],
    )?;
    Ok(())
}

/// The owner lets the harness go on, also when the record of the pause does not read. What was spent up to now does not count again. The answer
/// is the pause that this has ended.
pub fn go_on_in(ledger: &Ledger, tx: &Transaction<'_>) -> Result<Option<Pause>> {
    let pause = open_pause(tx)?;
    if pause.is_some() {
        let places = (budget::place_on(tx)?, look::newest_event(tx)?);
        end_in(ledger, tx, "owner", Some(places))?;
    }
    Ok(pause)
}

/// `through`: the newest request and the newest event that do not count again.
fn end_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    by: &str,
    through: Option<(i64, i64)>,
) -> Result<()> {
    let (entry, event) = through.unzip();
    tx.execute(
        "UPDATE economy_pauses SET ended_at = ?1, ended_by = ?2, entries_through = ?3, events_through = ?4 WHERE ended_at IS NULL",
        params![ledger.now(), by, entry, event],
    )?;
    Ok(())
}

/// The owner wants a trial for this case, whatever the month says.
pub fn wish_in(ledger: &Ledger, tx: &Transaction<'_>, cluster_id: &str) -> Result<()> {
    check_id("/cluster_id", cluster_id)?;
    tx.execute(
        "INSERT OR REPLACE INTO wished_trials (cluster_id, wished_at) VALUES (?1, ?2)",
        params![cluster_id, ledger.now()],
    )?;
    Ok(())
}

/// Takes the wish of the owner for this case, when there is one. It is good for one trial.
pub fn take_wish_in(tx: &Transaction<'_>, cluster_id: &str) -> Result<bool> {
    let gone = tx.execute(
        "DELETE FROM wished_trials WHERE cluster_id = ?1",
        [cluster_id],
    )?;
    Ok(gone > 0)
}

/// The pause that has no end yet.
pub fn open_pause(connection: &Connection) -> Result<Option<Pause>> {
    let sql = "SELECT began_at, month_json FROM economy_pauses WHERE ended_at IS NULL";
    let found = connection.query_row(sql, [], |row| {
        let month = stored::text(row, 1);
        Ok(Pause {
            began_at: stored::text(row, 0).filter(|text| utc_millis(text).is_some()),
            month: month.and_then(|text| from_stored(&text).ok()),
        })
    });
    Ok(found.optional()?)
}

/// The first moment of the month of the calendar, in UTC.
fn month_begin(moment_ms: i64) -> i64 {
    let moment = OffsetDateTime::from_unix_timestamp(moment_ms.div_euclid(1000))
        .unwrap_or(OffsetDateTime::UNIX_EPOCH);
    let day = moment.date();
    let first = day.replace_day(1).unwrap_or(day).midnight().assume_utc();
    first.unix_timestamp().saturating_mul(1000)
}

/// What a month comes to, and in which measure. Dollars that are gone for certain and that no known saving brings back are a loss, whatever
/// the tokens say: one request without a price must not hide it. Otherwise dollars decide when something was paid and every price is known.
fn outcome(cost: Spent, saved: Spent) -> (Measure, f64) {
    let dollars = saved.cost_usd - cost.cost_usd;
    let is_known = cost.is_cost_known && saved.is_cost_known;
    if dollars < 0.0 || (is_known && cost.cost_usd > 0.0) {
        return (Measure::Usd, dollars);
    }
    #[allow(clippy::cast_precision_loss)] // Only the sign and the size matter.
    let tokens = saved.tokens.saturating_sub(cost.tokens) as f64;
    (Measure::Tokens, tokens)
}

/// The accounts of the newest trials.
fn newest(connection: &Connection, books: &mut Books, limit: i64) -> Result<Vec<Account>> {
    let mut statement = connection.prepare_cached(
        "SELECT t.trial_id, t.cluster_id, t.artifact_id, t.begun_at_ms, t.run_id, c.candidate_id, c.status, e.exempt_reason, w.approved_at IS NOT NULL
         FROM trials t LEFT JOIN evolution_candidates c USING (trial_id) LEFT JOIN evolution_economics e USING (candidate_id)
         LEFT JOIN rollouts w USING (candidate_id) ORDER BY t.rowid DESC LIMIT ?1",
    )?;
    let mut rows = statement.query([limit])?;
    let mut found = Vec::new();
    while let Some(row) = rows.next()? {
        let candidate_id: Option<String> = row.get(5)?;
        // What does not read hides neither its own costs nor the other trials.
        let run_id = stored::text(row, 4).unwrap_or_default();
        let bill = books.costs.bill(&run_id, candidate_id.as_deref());
        let status = stored::text(row, 6);
        let was_read: bool = row.get(8)?;
        let of_change = |id: &str| books.savings.of(id, Window::ALL);
        let saving = candidate_id.as_deref().and_then(of_change);
        found.push(Account {
            trial_id: row.get(0)?,
            cluster_id: stored::text(row, 1).unwrap_or_default(),
            artifact_id: stored::text(row, 2).unwrap_or_default(),
            begun_at: utc_text(stored::number(row, 3).unwrap_or(0)),
            candidate_id,
            status: status.and_then(|status| enum_of(&status).ok()),
            exempt_reason: stored::text(row, 7),
            cost: bill.used,
            set_aside_tokens: bill.aside.tokens,
            reading_minutes: if was_read { READING_MINUTES } else { 0.0 },
            saving,
        });
    }
    Ok(found)
}

/// What the run of a trial and all runs below it have used for certain. What is only put aside, or what nobody has reported, is no cost yet.
pub(super) fn used_in(connection: &Connection, run_id: &str) -> Result<Spent> {
    let mut costs = Costs::below(connection, run_id)?;
    Ok(costs.bill(run_id, None).settled)
}
