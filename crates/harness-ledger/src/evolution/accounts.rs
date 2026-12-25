//! What the changes of the harness have cost and what they have saved, and the pause when a month has cost more (plan §10.5, H8
//! "Accounting", H11 "Payback example").
//!
//! Everything is worked out from the records: the costs from the budget entries of the trials, also of those that failed or were stopped, and
//! the savings from real sessions. The engine cannot send any of it. Dollars, tokens and minutes of a person stand side by side. They are
//! never added to each other, and what nobody knows is never zero.
//!
//! A change that repairs something wrong or unsafe does not have to pay for itself. It is shown, and the month does not count it.

use crate::clock::{utc_millis, utc_text};
use crate::codec::{canonical, check_id, enum_of, from_stored, to_json};
use crate::error::Result;
use crate::evolution::candidates::CandidateStatus;
use crate::evolution::look::{self, Heard, Session, Steps};
use crate::ledger::Ledger;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use time::OffsetDateTime;

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// A month needs a month: nothing is judged before.
const A_MONTH_MS: i64 = 30 * DAY_MS;
/// The one-sided 95 % point of the normal distribution.
const Z: f64 = 1.644_853_626_951_472_2;
/// The newest sessions of each version are enough, and all pairs of them are compared.
const MOST_SESSIONS: usize = 2_000;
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
    /// Tasks with the new version, from the canary on.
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

/// The harness begins no trial by itself.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Pause {
    pub began_at: String,
    pub month: Month,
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
}

/// From this moment on, and before that one.
#[derive(Clone, Copy)]
struct Window {
    from_ms: i64,
    to_ms: i64,
}

impl Window {
    const ALL: Self = Self {
        from_ms: 0,
        to_ms: i64::MAX,
    };

    fn texts(self) -> (String, String) {
        // A moment that no calendar has sorts behind all others.
        let to = if self.to_ms == i64::MAX {
            "9999-12-31T23:59:59.999Z".to_owned()
        } else {
            utc_text(self.to_ms)
        };
        (utc_text(self.from_ms), to)
    }
}

/// The accounts of the newest trials, the two months, and the pause as it stands.
pub fn read(ledger: &Ledger, limit: i64) -> Result<Accounts> {
    let now_ms = ledger.now_ms();
    ledger.read(|connection| {
        let since_ms = counted_since(connection)?;
        Ok(Accounts {
            accounts: newest(connection, limit)?,
            last_30_days: month_on(connection, last_30_days(now_ms, since_ms))?,
            since_last_costs: since_last_costs(connection, now_ms, since_ms)?,
            judged_from: first_cost(connection, since_ms)?
                .map(|first| utc_text(first.saturating_add(A_MONTH_MS))),
            pause: open_pause(connection)?,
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
    record_in(ledger, tx)?;
    let now_ms = ledger.now_ms();
    let since_ms = counted_since(tx)?;
    let recent = month_on(tx, last_30_days(now_ms, since_ms))?;
    let calendar = since_last_costs(tx, now_ms, since_ms)?;
    let is_red = |month: &Month| month.result < 0.0;
    if let Some(pause) = open_pause(tx)? {
        // Zero is not enough. Who never saves anything would otherwise spend every second month.
        if recent.result <= 0.0 || calendar.as_ref().is_some_and(is_red) {
            return Ok(Some(pause));
        }
        end_in(ledger, tx, "paid")?;
        return Ok(None);
    }
    let is_time = first_cost(tx, since_ms)?.is_some_and(|first| now_ms - first >= A_MONTH_MS);
    // One good month does not make up for the other: who spends every 31 days never has the costs among the last 30.
    let Some(bad) = Some(recent).into_iter().chain(calendar).find(is_red) else {
        return Ok(None);
    };
    if !is_time {
        return Ok(None);
    }
    let pause = Pause {
        began_at: utc_text(now_ms),
        month: bad,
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
    let sql = "SELECT candidate_id, canary_at IS NOT NULL FROM evolution_candidates LEFT JOIN rollouts USING (candidate_id)";
    let mut statement = tx.prepare_cached(sql)?;
    let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    let all: Vec<(String, bool)> = rows.collect::<rusqlite::Result<_>>()?;
    let month = last_30_days(ledger.now_ms(), 0);
    for (candidate_id, had_canary) in all {
        record_cost_in(tx, &candidate_id)?;
        if !had_canary {
            continue;
        }
        let Some(saving) = saving_on(tx, &candidate_id, month)? else {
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

/// The cost of one trial, as soon as nothing is put aside for it any more. A trial that has asked nobody keeps the number that it came with.
pub fn record_cost_in(tx: &Transaction<'_>, candidate_id: &str) -> Result<()> {
    let sql = "SELECT t.run_id FROM evolution_candidates c JOIN trials t USING (trial_id) WHERE c.candidate_id = ?1";
    let run_id: Option<String> = tx
        .prepare_cached(sql)?
        .query_row([candidate_id], |row| row.get(0))
        .optional()?;
    let Some(run_id) = run_id else {
        return Ok(());
    };
    let (cost, set_aside_tokens) = cost_of(tx, &run_id)?;
    if cost == Spent::NOTHING || set_aside_tokens > 0 {
        return Ok(());
    }
    tx.execute(
        "UPDATE evolution_economics SET trial_cost_tokens = ?2, trial_cost_usd = ?3 WHERE candidate_id = ?1",
        params![candidate_id, cost.tokens, cost.is_cost_known.then_some(cost.cost_usd)],
    )?;
    Ok(())
}

/// The owner lets the harness go on. What was spent up to now does not count again. The answer is the pause that this has ended.
pub fn go_on_in(ledger: &Ledger, tx: &Transaction<'_>) -> Result<Option<Pause>> {
    let pause = open_pause(tx)?;
    if pause.is_some() {
        end_in(ledger, tx, "owner")?;
    }
    Ok(pause)
}

fn end_in(ledger: &Ledger, tx: &Transaction<'_>, by: &str) -> Result<()> {
    tx.execute(
        "UPDATE economy_pauses SET ended_at = ?1, ended_by = ?2 WHERE ended_at IS NULL",
        params![ledger.now(), by],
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
    let found: Option<(String, String)> = connection
        .query_row(sql, [], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?;
    found
        .map(|(began_at, month)| {
            let month = from_stored(&month)?;
            Ok(Pause { began_at, month })
        })
        .transpose()
}

/// The last word of the owner. What was spent before it does not count.
fn counted_since(connection: &Connection) -> Result<i64> {
    let sql = "SELECT max(ended_at) FROM economy_pauses WHERE ended_by = 'owner'";
    let last: Option<String> = connection.query_row(sql, [], |row| row.get(0))?;
    Ok(last.as_deref().and_then(utc_millis).unwrap_or(0))
}

fn last_30_days(now_ms: i64, since_ms: i64) -> Window {
    Window {
        from_ms: (now_ms - A_MONTH_MS).max(since_ms),
        to_ms: now_ms.saturating_add(1),
    }
}

/// The first moment of the month of the calendar, in UTC.
fn month_begin(moment_ms: i64) -> i64 {
    let moment = OffsetDateTime::from_unix_timestamp(moment_ms.div_euclid(1000))
        .unwrap_or(OffsetDateTime::UNIX_EPOCH);
    let day = moment.date();
    let first = day.replace_day(1).unwrap_or(day).midnight().assume_utc();
    first.unix_timestamp().saturating_mul(1000)
}

fn since_last_costs(connection: &Connection, now_ms: i64, since_ms: i64) -> Result<Option<Month>> {
    let sql = format!(
        "WITH RECURSIVE {EXEMPT} SELECT max(b.created_at) FROM {FOR_ITSELF} AND b.created_at >= ?1 AND b.created_at < ?2"
    );
    let last: Option<String> = connection.query_row(
        &sql,
        [utc_text(since_ms), utc_text(month_begin(now_ms))],
        |row| row.get(0),
    )?;
    let Some(last_ms) = last.as_deref().and_then(utc_millis) else {
        return Ok(None);
    };
    let window = Window {
        from_ms: month_begin(last_ms).max(since_ms),
        to_ms: now_ms.saturating_add(1),
    };
    month_on(connection, window).map(Some)
}

/// The runs of trials that do not have to pay for themselves.
const EXEMPT: &str = "exempt(run_id) AS (
   SELECT t.run_id FROM trials t JOIN evolution_candidates c USING (trial_id) JOIN evolution_economics e USING (candidate_id)
   WHERE e.exempt_reason IS NOT NULL
   UNION SELECT r.run_id FROM runs r JOIN exempt x ON r.parent_run_id = x.run_id)";
/// Money that the harness has spent for its own changes. What is only put aside is not spent.
const FOR_ITSELF: &str = "budget_entries b JOIN run_origins o USING (run_id)
   WHERE o.origin_id IN ('evolve_trial', 'growth_trial') AND b.kind IN ('settled', 'uncertain') AND b.run_id NOT IN (SELECT run_id FROM exempt)";
const SUMS: &str =
    "coalesce(sum(b.tokens), 0), coalesce(sum(b.cost_usd), 0.0), count(*) = count(b.cost_usd)";

fn spent(row: &rusqlite::Row<'_>) -> rusqlite::Result<Spent> {
    Ok(Spent {
        tokens: row.get(0)?,
        cost_usd: row.get(1)?,
        is_cost_known: row.get(2)?,
    })
}

/// When the harness has first spent something that counts.
fn first_cost(connection: &Connection, since_ms: i64) -> Result<Option<i64>> {
    let sql = format!(
        "WITH RECURSIVE {EXEMPT} SELECT min(b.created_at) FROM {FOR_ITSELF} AND b.created_at >= ?1"
    );
    let first: Option<String> =
        connection.query_row(&sql, [utc_text(since_ms)], |row| row.get(0))?;
    Ok(first.as_deref().and_then(utc_millis))
}

fn month_on(connection: &Connection, window: Window) -> Result<Month> {
    let (from_utc, to_utc) = window.texts();
    let sql = format!(
        "WITH RECURSIVE {EXEMPT} SELECT {SUMS} FROM {FOR_ITSELF} AND b.created_at >= ?1 AND b.created_at < ?2"
    );
    let cost = connection.query_row(&sql, [&from_utc, &to_utc], spent)?;
    let saved = saved_in(connection, window)?;
    let (measure, result) = outcome(cost, saved);
    Ok(Month {
        from_utc,
        to_utc,
        spent: cost,
        saved,
        measure,
        result,
    })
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

/// What all changes in use have saved in this time. Two changes for one case claim the same saving, so the larger one counts alone. A case
/// whose name does not read any more is taken for one of its own: one damaged record holds up nobody else.
fn saved_in(connection: &Connection, window: Window) -> Result<Spent> {
    let mut statement = connection.prepare_cached(
        "SELECT r.candidate_id, CASE typeof(c.cluster_id) WHEN 'text' THEN c.cluster_id ELSE r.candidate_id END
         FROM rollouts r JOIN evolution_candidates c USING (candidate_id)
         JOIN evolution_economics e USING (candidate_id) WHERE r.canary_at IS NOT NULL AND e.exempt_reason IS NULL ORDER BY r.candidate_id",
    )?;
    let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    let rows: Vec<(String, String)> = rows.collect::<rusqlite::Result<_>>()?;
    let mut of_cluster: BTreeMap<String, Spent> = BTreeMap::new();
    for (candidate_id, cluster_id) in rows {
        let Some(saving) = saving_on(connection, &candidate_id, window)? else {
            continue;
        };
        let best = of_cluster.entry(cluster_id).or_insert(saving.saved);
        if saving.saved.tokens > best.tokens {
            *best = saving.saved;
        }
    }
    Ok(of_cluster.into_values().fold(Spent::NOTHING, Spent::plus))
}

/// What a change has saved in the tasks of this time. `None` when it had no canary, or too few sessions to say anything.
fn saving_on(
    connection: &Connection,
    candidate_id: &str,
    window: Window,
) -> Result<Option<Saving>> {
    let Some(each) = each_task(connection, candidate_id)? else {
        return Ok(None);
    };
    let tasks = tasks_with(connection, candidate_id, window)?;
    #[allow(clippy::cast_precision_loss)] // A number of tasks.
    let many = tasks as f64;
    Ok(Some(Saving {
        each,
        tasks,
        saved: Spent {
            tokens: whole(each.tokens * many),
            cost_usd: each.cost_usd.unwrap_or(0.0) * many,
            // Without a task nothing was saved, and that is known.
            is_cost_known: each.cost_usd.is_some() || tasks == 0,
        },
    }))
}

#[allow(clippy::cast_possible_truncation)] // It is cut to what the type holds.
fn whole(number: f64) -> i64 {
    number.floor() as i64
}

/// The sessions of the canary fell to the two versions by lot, so their difference comes from the change or from chance.
fn each_task(connection: &Connection, candidate_id: &str) -> Result<Option<EachTask>> {
    let mut steps = Steps::default();
    let mut heard = Heard::with(&mut steps);
    let mut newest = |arm: &str| -> Result<Vec<Session>> {
        let mut found = look::sessions(connection, candidate_id, arm, &mut heard)?;
        // Nobody knows yet what the task of an open one will need.
        found.retain(|one| !one.is_open);
        Ok(found.split_off(found.len().saturating_sub(MOST_SESSIONS)))
    };
    let (old, new) = (newest("old")?, newest("new")?);
    let tokens = |sessions: &[Session]| sessions.iter().map(|one| one.tokens).collect::<Vec<_>>();
    let Some(shift) = surely_less(&tokens(&old), &tokens(&new)) else {
        return Ok(None);
    };
    let dollars = |sessions: &[Session]| {
        let all: Option<Vec<f64>> = sessions.iter().map(|one| one.cost_usd).collect();
        all
    };
    let cost_usd = dollars(&old)
        .zip(dollars(&new))
        .and_then(|(was, is)| surely_less(&was, &is));
    let count = |sessions: &[Session]| i64::try_from(sessions.len()).unwrap_or(i64::MAX);
    Ok(Some(EachTask {
        tokens: shift.max(0.0),
        cost_usd: cost_usd.map(|one| one.max(0.0)),
        sessions_old: count(&old),
        sessions_new: count(&new),
    }))
}

/// By how much the new numbers are smaller, at least, with 95 % certainty: the lower end of the interval of Hodges and Lehmann, which looks at
/// the order of all differences. Numbers of tokens have a long tail, and one huge task must not decide. `None` when so few numbers can say
/// nothing.
#[must_use]
pub fn surely_less(old: &[f64], new: &[f64]) -> Option<f64> {
    #[allow(clippy::cast_precision_loss)] // Numbers of sessions.
    let (m, n) = (old.len() as f64, new.len() as f64);
    let place = (m * n / 2.0 - Z * (m * n * (m + n + 1.0) / 12.0).sqrt()).floor();
    if !place.is_finite() || place < 1.0 {
        return None;
    }
    let mut differences: Vec<f64> = old
        .iter()
        .flat_map(|was| new.iter().map(move |is| was - is))
        .collect();
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    // Between 1 and half of all pairs.
    let place = place as usize - 1;
    let (_, found, _) = differences.select_nth_unstable_by(place, f64::total_cmp);
    Some(*found).filter(|one| one.is_finite())
}

/// Tasks of real work that ended with the new version in this time: those of its canary, and those of sessions that began while it was in use.
/// Nothing counts from the moment on in which somebody has taken it back.
/// A task that has asked no model can have saved nothing.
fn tasks_with(connection: &Connection, candidate_id: &str, window: Window) -> Result<i64> {
    let sql = "SELECT count(*) FROM rollouts w
         JOIN runs r JOIN run_origins o USING (run_id) JOIN sessions s ON s.session_id = r.session_id
         WHERE w.candidate_id = ?1 AND r.parent_run_id IS NULL AND o.origin_id IN ('user', 'cron_run')
           AND r.state IN ('succeeded', 'failed', 'budget_exhausted') AND r.updated_at >= ?2 AND r.updated_at < ?3
           AND EXISTS (SELECT 1 FROM budget_entries b WHERE b.run_id = r.run_id AND b.kind != 'refunded')
           AND r.updated_at < coalesce((SELECT CASE WHEN outcome = 'promoted' THEN NULL ELSE ended_at END FROM change_ends
                                        WHERE candidate_id = ?1 ORDER BY end_number DESC LIMIT 1), '9999')
           AND (s.rowid > w.sessions_there OR EXISTS (
             SELECT 1 FROM session_versions v WHERE v.session_id = r.session_id AND v.candidate_id = ?1 AND v.arm = 'new'))";
    let (from, to) = window.texts();
    let mut statement = connection.prepare_cached(sql)?;
    Ok(statement.query_row(params![candidate_id, from, to], |row| row.get(0))?)
}

/// The accounts of the newest trials.
fn newest(connection: &Connection, limit: i64) -> Result<Vec<Account>> {
    let mut statement = connection.prepare_cached(
        "SELECT t.trial_id, t.cluster_id, t.artifact_id, t.begun_at_ms, t.run_id, c.candidate_id, c.status, e.exempt_reason, w.approved_at IS NOT NULL
         FROM trials t LEFT JOIN evolution_candidates c USING (trial_id) LEFT JOIN evolution_economics e USING (candidate_id)
         LEFT JOIN rollouts w USING (candidate_id) ORDER BY t.rowid DESC LIMIT ?1",
    )?;
    let mut rows = statement.query([limit])?;
    let mut found = Vec::new();
    while let Some(row) = rows.next()? {
        let (cost, set_aside_tokens) = cost_of(connection, &row.get::<_, String>(4)?)?;
        let candidate_id: Option<String> = row.get(5)?;
        let status: Option<String> = row.get(6)?;
        let was_read: bool = row.get(8)?;
        let saving = match &candidate_id {
            Some(id) => saving_on(connection, id, Window::ALL)?,
            None => None,
        };
        found.push(Account {
            trial_id: row.get(0)?,
            cluster_id: row.get(1)?,
            artifact_id: row.get(2)?,
            begun_at: utc_text(row.get(3)?),
            candidate_id,
            status: status.as_deref().map(enum_of).transpose()?,
            exempt_reason: row.get(7)?,
            cost,
            set_aside_tokens,
            reading_minutes: if was_read { READING_MINUTES } else { 0.0 },
            saving,
        });
    }
    Ok(found)
}

/// What the run of a trial and all runs below it have used for certain. What is only put aside, or what nobody has reported, is no cost yet.
pub(super) fn used_in(connection: &Connection, run_id: &str) -> Result<Spent> {
    Ok(sums_of(connection, run_id, ["settled", "settled"])?)
}

/// What the run of a trial and all runs below it have used, and what is still put aside for them.
fn cost_of(connection: &Connection, run_id: &str) -> Result<(Spent, i64)> {
    let cost = sums_of(connection, run_id, ["settled", "uncertain"])?;
    let open = sums_of(connection, run_id, ["reserved", "reserved"])?;
    Ok((cost, open.tokens))
}

fn sums_of(connection: &Connection, run_id: &str, kinds: [&str; 2]) -> rusqlite::Result<Spent> {
    let sql = format!(
        "WITH RECURSIVE tree(run_id) AS (SELECT ?1 UNION SELECT r.run_id FROM runs r JOIN tree t ON r.parent_run_id = t.run_id)
         SELECT {SUMS} FROM tree t CROSS JOIN budget_entries b ON b.run_id = t.run_id WHERE b.kind IN (?2, ?3)"
    );
    let mut statement = connection.prepare_cached(&sql)?;
    statement.query_row(params![run_id, kinds[0], kinds[1]], spent)
}
