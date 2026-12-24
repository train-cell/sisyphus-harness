//! Budget: reserve before a call, settle after it, refund what was not used, and keep uncertain charges
//! until they are reconciled (plan H8 "Accounting", Appendix A "Spend and schedule").
//!
//! One entry is one attempt of one run. Its state changes in place, so a day boundary never creates a
//! second entry. An unknown count or cost is `NULL`, and it is never counted as zero.

mod sent;

pub use sent::{Sending, use_once};

use crate::clock::{day_text, utc_text};
use crate::codec::{check_word, enum_of, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use crate::runs::{self, RunRecord, is_terminal};
use harness_protocol::contracts_generated::run_generated::BudgetEntryKind;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

/// A reservation for one attempt of a run, sized by the high estimate.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Reservation {
    /// The run that makes the call.
    pub run_id: String,
    /// The attempt number. One attempt has at most one entry.
    pub attempt: i64,
    /// The provider that will be charged.
    pub provider_id: String,
    /// The highest expected number of tokens.
    pub tokens_high: i64,
    /// The highest expected cost. `None` when the price is unknown, which is not zero.
    pub cost_usd_high: Option<f64>,
    /// The turn of the run that the attempt belongs to. The attempts of one turn count together.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn: Option<i64>,
    /// The model that the attempt asks. The kernel sends a request only for a reservation of its own model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
}

/// One budget entry.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BudgetEntry {
    /// The entry.
    pub entry_id: String,
    /// The run.
    pub run_id: String,
    /// The attempt.
    pub attempt: i64,
    /// The provider.
    pub provider_id: String,
    /// The UTC day of the reservation. It does not change afterwards.
    pub day_utc: String,
    /// The state of the entry.
    pub kind: BudgetEntryKind,
    /// Tokens: the estimate while reserved, the measured count once settled.
    pub tokens: i64,
    /// Cost in US dollars. `None` means unknown.
    pub cost_usd: Option<f64>,
    /// The turn of the run, when somebody said it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn: Option<i64>,
    /// The model that the attempt asks, when somebody said it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    /// When the entry was reserved.
    pub created_at: String,
}

/// Sums over a set of entries. Counts that nobody reported are kept apart from known sums.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Totals {
    /// Tokens of entries still reserved.
    pub reserved_tokens: i64,
    /// Tokens of settled entries.
    pub settled_tokens: i64,
    /// Estimated tokens of entries whose use is not yet known.
    pub uncertain_tokens: i64,
    /// Sum of the costs that are known.
    pub cost_known_usd: f64,
    /// Entries whose cost is unknown.
    pub unknown_cost_entries: i64,
    /// Entries that were refunded. They count nothing.
    pub refunded_entries: i64,
}

/// The highest cost of one attempt that is believed, in US dollars.
const MAX_COST_USD: f64 = 100_000.0;

/// Refuses numbers that no call can have: a negative count, or a cost that is negative, absurd or not a number. The
/// sums of the limits count every stored number, so a wrong one would free budget that was used.
fn check_numbers(tokens: (&str, Option<i64>), cost: (&str, Option<f64>)) -> Result<()> {
    let wrong = |path: &str, message: &str| {
        Err(LedgerError::Schema {
            code: "ERR_SCHEMA_RANGE",
            path: path.into(),
            message: message.into(),
        })
    };
    if tokens.1.is_some_and(|count| count < 0) {
        return wrong(tokens.0, "a token count is zero or more");
    }
    if cost
        .1
        .is_some_and(|cost| !(0.0..=MAX_COST_USD).contains(&cost))
    {
        return wrong(cost.0, "a cost is a number in range");
    }
    Ok(())
}

/// The size of a call that is about to be made. Every question about a budget asks this first: a negative size would fit into every limit.
pub fn check_size(tokens_high: i64, cost_usd_high: Option<f64>) -> Result<()> {
    check_numbers(
        ("/tokens_high", Some(tokens_high)),
        ("/cost_usd_high", cost_usd_high),
    )
}

/// A run and what its tree has used.
#[derive(Debug, Clone, PartialEq)]
pub struct Level {
    pub run: RunRecord,
    pub used: Totals,
}

/// What all runs together have used. The limits of the owner stand against it.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Days {
    /// Everything of the provider today.
    pub provider_day: Totals,
    /// Everything today.
    pub day: Totals,
    /// Everything of this month.
    pub month: Totals,
}

/// What stands against the limits at the moment when an attempt asks for budget.
#[derive(Debug, Clone, PartialEq)]
pub struct Use {
    /// The run that asks, then each run above it. The last one is the root.
    pub tree: Vec<Level>,
    pub days: Days,
    /// The attempts of the turn that asks, without the new one. Nothing when it names no turn.
    pub turn: Totals,
    pub now_ms: i64,
}

/// Reserves budget for an attempt. Every limit of the run and of each parent must still hold, counted over
/// the whole run tree (child runs count under their root). A run that has ended reserves nothing.
pub fn reserve(ledger: &Ledger, request: &Reservation) -> Result<BudgetEntry> {
    ledger.write(|tx| reserve_in(ledger, tx, request, |_| Ok(())))
}

/// `reserve` in the transaction of a command. `rule` adds limits that the ledger does not know, for example of a day. It is
/// asked in the same transaction, so of two callers for the last unit one gets it.
pub fn reserve_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    request: &Reservation,
    rule: impl FnOnce(&Use) -> Result<()>,
) -> Result<BudgetEntry> {
    check_size(request.tokens_high, request.cost_usd_high)?;
    if let Some(model) = &request.model_id {
        check_word("ModelId", "/model_id", model)?;
    }
    let now_ms = ledger.now_ms();
    let used = use_on(
        tx,
        &request.run_id,
        &request.provider_id,
        request.turn,
        now_ms,
    )?;
    let run = &used.tree[0].run;
    if is_terminal(run.state) {
        return Err(LedgerError::InvalidTransition {
            from: text_of(&run.state)?,
            to: "reserved".into(),
        });
    }
    let duplicate: i64 = tx.query_row(
        "SELECT count(*) FROM budget_entries WHERE run_id = ?1 AND attempt = ?2",
        params![request.run_id, request.attempt],
        |row| row.get(0),
    )?;
    if duplicate > 0 {
        return Err(LedgerError::CommandConflict);
    }
    fits_the_runs(&used, request)?;
    rule(&used)?;
    let entry_id = ledger.new_id("budget");
    tx.execute(
        "INSERT INTO budget_entries (entry_id, run_id, attempt, provider_id, day_utc, kind, tokens, cost_usd, created_at, turn,
                                     model_id)
         VALUES (?1, ?2, ?3, ?4, ?5, 'reserved', ?6, ?7, ?8, ?9, ?10)",
        params![
            entry_id,
            request.run_id,
            request.attempt,
            request.provider_id,
            day_text(now_ms),
            request.tokens_high,
            request.cost_usd_high,
            utc_text(now_ms),
            request.turn,
            request.model_id
        ],
    )?;
    entry(tx, &entry_id)
}

/// What stands against the limits now, for a question that reserves nothing.
pub fn use_of(ledger: &Ledger, run_id: &str, provider_id: &str, turn: Option<i64>) -> Result<Use> {
    let now_ms = ledger.now_ms();
    ledger.read(|connection| use_on(connection, run_id, provider_id, turn, now_ms))
}

/// What all runs have used today and in this month, for a question that belongs to no run.
pub fn days_of(ledger: &Ledger, provider_id: &str) -> Result<Days> {
    let now_ms = ledger.now_ms();
    ledger.read(|connection| days_on(connection, provider_id, now_ms))
}

/// A place in the list of entries. What comes after it is newer, whatever the clock says.
///
/// It is a `rowid`, and the table has no integer key, so it holds only while nobody deletes entries: SQLite gives the number of a
/// deleted last row again, and `VACUUM` in place may number the rows anew. The trigger `budget_entries_stay` refuses every
/// delete, and without holes `VACUUM` changes no number. A place is kept in memory only and ends with the kernel, so a
/// backup that is put back never meets an old one.
pub fn place(ledger: &Ledger) -> Result<i64> {
    ledger.read(|connection| {
        Ok(connection.query_row(
            "SELECT COALESCE(max(rowid), 0) FROM budget_entries",
            [],
            |row| row.get(0),
        )?)
    })
}

/// Everything that was reserved after a place.
pub fn totals_after(connection: &Connection, place: i64) -> Result<Totals> {
    let mut statement =
        connection.prepare("SELECT kind, tokens, cost_usd FROM budget_entries WHERE rowid > ?1")?;
    totals_of(&mut statement, params![place])
}

fn use_on(
    connection: &Connection,
    run_id: &str,
    provider_id: &str,
    turn: Option<i64>,
    now_ms: i64,
) -> Result<Use> {
    if turn.is_some_and(|turn| turn < 0) {
        return Err(LedgerError::Schema {
            code: "ERR_SCHEMA_RANGE",
            path: "/turn".into(),
            message: "a turn is zero or more".into(),
        });
    }
    let run = runs::load(connection, run_id)?;
    let tree = chain(connection, run)?
        .into_iter()
        .map(|run| {
            let used = totals_on(connection, &run.run_id)?;
            Ok(Level { run, used })
        })
        .collect::<Result<_>>()?;
    let turn = match turn {
        None => Totals::default(),
        Some(turn) => {
            let mut statement = connection.prepare(
                "SELECT kind, tokens, cost_usd FROM budget_entries WHERE run_id = ?1 AND turn = ?2",
            )?;
            totals_of(&mut statement, params![run_id, turn])?
        }
    };
    Ok(Use {
        tree,
        days: days_on(connection, provider_id, now_ms)?,
        turn,
        now_ms,
    })
}

fn days_on(connection: &Connection, provider_id: &str, now_ms: i64) -> Result<Days> {
    // Later days count too: when the clock was set back, what they used is used all the same.
    let today = day_text(now_ms);
    let mut statement = connection.prepare(
        "SELECT kind, tokens, cost_usd FROM budget_entries
         WHERE day_utc >= ?1 AND (?2 IS NULL OR provider_id = ?2)",
    )?;
    let provider_day = totals_of(&mut statement, params![today, provider_id])?;
    let day = totals_of(&mut statement, params![today, None::<&str>])?;
    let first_of_month = format!("{}-01", &today[..7]);
    let month = totals_of(&mut statement, params![first_of_month, None::<&str>])?;
    Ok(Days {
        provider_day,
        day,
        month,
    })
}

/// Settles a reserved or uncertain entry with what was measured. A number that is not known keeps the entry
/// uncertain, counted at its estimate, until a later settle brings it: the token count always, the cost when the
/// reservation had an estimate of it. (An entry that never had a price settles without one.) The caller holds the
/// run's lease epoch: a worker that lost the lease cannot change the budget of the run.
pub fn settle(
    ledger: &Ledger,
    entry_id: &str,
    lease_epoch: i64,
    tokens: Option<i64>,
    cost_usd: Option<f64>,
) -> Result<BudgetEntry> {
    // The call was made before this, so it may use the reserve on low disk. Here and in the next two.
    ledger.write_with(Space::Reserve, |tx| {
        let at_most = AtMost::default();
        settle_in(tx, entry_id, lease_epoch, tokens, cost_usd, at_most)
    })
}

/// `settle` in the transaction of a command.
pub fn settle_in(
    tx: &Transaction<'_>,
    entry_id: &str,
    lease_epoch: i64,
    tokens: Option<i64>,
    cost_usd: Option<f64>,
    at_most: AtMost,
) -> Result<BudgetEntry> {
    check_numbers(("/tokens", tokens), ("/cost_usd", cost_usd))?;
    at_most.check()?;
    change(
        tx,
        entry_id,
        lease_epoch,
        &[BudgetEntryKind::Reserved, BudgetEntryKind::Uncertain],
        "settled",
        |tx, current| {
            at_most.lower(tx, entry_id)?;
            tx.execute(
                "UPDATE budget_entries SET tokens = COALESCE(?2, tokens), cost_usd = COALESCE(?3, cost_usd)
                 WHERE entry_id = ?1",
                params![entry_id, tokens, cost_usd],
            )?;
            let cost_is_known = cost_usd.is_some() || current.cost_usd.is_none();
            Ok(if tokens.is_some() && cost_is_known {
                BudgetEntryKind::Settled
            } else {
                BudgetEntryKind::Uncertain
            })
        },
    )
}

/// Marks the reservations that a worker left open as uncertain: it may have made the call before it died or lost the
/// lease, so nobody may release them as unused. `None` is every run, for a start after a crash. The charges stay
/// counted until somebody settles them.
pub(crate) fn abandon_reservations(tx: &Transaction<'_>, run_id: Option<&str>) -> Result<()> {
    tx.execute(
        "UPDATE budget_entries SET kind = 'uncertain'
         WHERE kind = 'reserved' AND (?1 IS NULL OR run_id = ?1)",
        [run_id],
    )?;
    Ok(())
}

/// Releases a reservation that was not used at all. Only the lease holder of its run may release it.
pub fn refund(ledger: &Ledger, entry_id: &str, lease_epoch: i64) -> Result<BudgetEntry> {
    ledger.write_with(Space::Reserve, |tx| refund_in(tx, entry_id, lease_epoch))
}

/// `refund` in the transaction of a command.
pub fn refund_in(tx: &Transaction<'_>, entry_id: &str, lease_epoch: i64) -> Result<BudgetEntry> {
    change(
        tx,
        entry_id,
        lease_epoch,
        &[BudgetEntryKind::Reserved],
        "refunded",
        |_, _| Ok(BudgetEntryKind::Refunded),
    )
}

/// What a call can have used at most, when somebody knows more than at its reservation: a whole answer came, and the provider has not
/// counted everything. It is no measurement, so the charge stays uncertain, and it only lowers what is counted.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct AtMost {
    pub tokens: Option<i64>,
    pub cost_usd: Option<f64>,
}

impl AtMost {
    fn check(self) -> Result<()> {
        check_numbers(
            ("/at_most_tokens", self.tokens),
            ("/at_most_cost_usd", self.cost_usd),
        )
    }

    /// A cost that nobody could estimate stays unknown: `min` of nothing and a number is nothing.
    fn lower(self, tx: &Transaction<'_>, entry_id: &str) -> Result<()> {
        tx.execute(
            "UPDATE budget_entries SET tokens = min(tokens, COALESCE(?2, tokens)),
                                       cost_usd = min(cost_usd, COALESCE(?3, cost_usd))
             WHERE entry_id = ?1",
            params![entry_id, self.tokens, self.cost_usd],
        )?;
        Ok(())
    }
}

/// Keeps a charge as uncertain, for example after a timeout. It stays counted until it is settled.
pub fn mark_uncertain(
    ledger: &Ledger,
    entry_id: &str,
    lease_epoch: i64,
    at_most: AtMost,
) -> Result<BudgetEntry> {
    ledger.write_with(Space::Reserve, |tx| {
        mark_uncertain_in(tx, entry_id, lease_epoch, at_most)
    })
}

/// `mark_uncertain` in the transaction of a command. A start of the kernel makes a charge uncertain while its worker still waits for the
/// answer, and what that worker then says about it counts too.
pub fn mark_uncertain_in(
    tx: &Transaction<'_>,
    entry_id: &str,
    lease_epoch: i64,
    at_most: AtMost,
) -> Result<BudgetEntry> {
    at_most.check()?;
    change(
        tx,
        entry_id,
        lease_epoch,
        &[BudgetEntryKind::Reserved, BudgetEntryKind::Uncertain],
        "uncertain",
        |tx, _| {
            at_most.lower(tx, entry_id)?;
            Ok(BudgetEntryKind::Uncertain)
        },
    )
}

/// Totals over a run and every run below it.
pub fn totals_for_tree(ledger: &Ledger, run_id: &str) -> Result<Totals> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "WITH RECURSIVE tree(run_id) AS (
               SELECT ?1 UNION ALL
               SELECT r.run_id FROM runs r JOIN tree t ON r.parent_run_id = t.run_id)
             SELECT b.kind, b.tokens, b.cost_usd FROM budget_entries b
             WHERE b.run_id IN (SELECT run_id FROM tree)",
        )?;
        totals_of(&mut statement, [run_id])
    })
}

/// Totals of one provider on one UTC day.
pub fn totals_for_provider_day(
    ledger: &Ledger,
    provider_id: &str,
    day_utc: &str,
) -> Result<Totals> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT kind, tokens, cost_usd FROM budget_entries WHERE provider_id = ?1 AND day_utc = ?2",
        )?;
        totals_of(&mut statement, [provider_id, day_utc])
    })
}

/// Reads one entry.
pub fn get(ledger: &Ledger, entry_id: &str) -> Result<BudgetEntry> {
    ledger.read(|connection| entry_on(connection, entry_id))
}

/// The runs above `run`, from the run itself to its root: each one has its own limits.
fn chain(connection: &Connection, run: RunRecord) -> Result<Vec<RunRecord>> {
    let mut parent = run.parent_run_id.clone();
    let mut found = vec![run];
    while let Some(id) = parent {
        let record = runs::load(connection, &id)?;
        parent = record.parent_run_id.clone();
        found.push(record);
    }
    Ok(found)
}

/// A thousandth of a millionth of a dollar. Sums of decimal fractions are off by far less, and no price is that small.
const COST_STEP_USD: f64 = 1e-9;

/// True when a sum of costs is above a limit, and not only because a computer cannot write 0.1 exactly: three times 0.1 is
/// 0.30000000000000004 for it, and the third call of a limit of 0.3 is allowed.
#[must_use]
pub fn cost_is_over(limit: f64, needed: f64) -> bool {
    needed > limit + COST_STEP_USD
}

impl Totals {
    /// Every token that counts: reserved, measured and uncertain.
    #[must_use]
    pub const fn tokens(&self) -> i64 {
        self.reserved_tokens
            .saturating_add(self.settled_tokens)
            .saturating_add(self.uncertain_tokens)
    }
}

/// Refuses a reservation that would pass a limit of tokens or money of the run or of a run above it.
pub fn fits_the_runs(used: &Use, request: &Reservation) -> Result<()> {
    used.tree
        .iter()
        .try_for_each(|level| check_limits(level, request))
}

fn check_limits(level: &Level, request: &Reservation) -> Result<()> {
    let caps = &level.run.contract.caps;
    if let Some(limit) = caps.max_tokens {
        let needed = level.used.tokens().saturating_add(request.tokens_high);
        if needed > limit {
            return Err(LedgerError::BudgetExhausted(format!(
                "run {} allows {limit} tokens, {needed} would be used",
                level.run.run_id
            )));
        }
    }
    if let (Some(limit), Some(cost)) = (caps.max_cost_usd, request.cost_usd_high) {
        let needed = level.used.cost_known_usd + cost;
        if cost_is_over(limit, needed) {
            return Err(LedgerError::BudgetExhausted(format!(
                "run {} allows {limit} US dollars, {needed} would be used",
                level.run.run_id
            )));
        }
    }
    Ok(())
}

/// The totals of the tree of one run, read inside a transaction.
fn totals_on(connection: &Connection, run_id: &str) -> Result<Totals> {
    let mut statement = connection.prepare(
        "WITH RECURSIVE tree(run_id) AS (
           SELECT ?1 UNION ALL
           SELECT r.run_id FROM runs r JOIN tree t ON r.parent_run_id = t.run_id)
         SELECT b.kind, b.tokens, b.cost_usd FROM budget_entries b
         WHERE b.run_id IN (SELECT run_id FROM tree)",
    )?;
    totals_of(&mut statement, [run_id])
}

/// Adds up rows of (kind, tokens, cost). Refunded rows are only counted as refunded.
fn totals_of<P: rusqlite::Params>(
    statement: &mut rusqlite::Statement<'_>,
    parameters: P,
) -> Result<Totals> {
    let rows = statement.query_map(parameters, |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, Option<i64>>(1)?,
            row.get::<_, Option<f64>>(2)?,
        ))
    })?;
    let mut totals = Totals::default();
    for row in rows {
        let (kind, tokens, cost) = row?;
        let tokens = tokens.unwrap_or(0);
        let sum = match enum_of::<BudgetEntryKind>(&kind)? {
            BudgetEntryKind::Reserved => &mut totals.reserved_tokens,
            BudgetEntryKind::Settled => &mut totals.settled_tokens,
            BudgetEntryKind::Uncertain => &mut totals.uncertain_tokens,
            BudgetEntryKind::Refunded => {
                totals.refunded_entries += 1;
                continue;
            }
        };
        // A sum that turned around at its end would be below every limit.
        *sum = sum.saturating_add(tokens);
        match cost {
            Some(value) => totals.cost_known_usd += value,
            None => totals.unknown_cost_entries += 1,
        }
    }
    Ok(totals)
}

/// Moves an entry to the state that `decide` gives, if its current state is one of the allowed ones.
fn change(
    tx: &Transaction<'_>,
    entry_id: &str,
    lease_epoch: i64,
    from: &[BudgetEntryKind],
    wanted: &str,
    decide: impl FnOnce(&Transaction<'_>, &BudgetEntry) -> Result<BudgetEntryKind>,
) -> Result<BudgetEntry> {
    let current = entry(tx, entry_id)?;
    if runs::load(tx, &current.run_id)?.lease_epoch != lease_epoch {
        return Err(LedgerError::StaleLease);
    }
    if !from.contains(&current.kind) {
        return Err(LedgerError::InvalidTransition {
            from: text_of(&current.kind)?,
            to: wanted.into(),
        });
    }
    let to = decide(tx, &current)?;
    tx.execute(
        "UPDATE budget_entries SET kind = ?2 WHERE entry_id = ?1",
        params![entry_id, text_of(&to)?],
    )?;
    entry(tx, entry_id)
}

fn entry(tx: &Transaction<'_>, entry_id: &str) -> Result<BudgetEntry> {
    entry_on(tx, entry_id)
}

fn entry_on(connection: &Connection, entry_id: &str) -> Result<BudgetEntry> {
    let row = connection
        .query_row(
            "SELECT run_id, attempt, provider_id, day_utc, kind, tokens, cost_usd, created_at, turn, model_id
             FROM budget_entries WHERE entry_id = ?1",
            [entry_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                    row.get::<_, Option<f64>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, Option<i64>>(8)?,
                    row.get::<_, Option<String>>(9)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("budget entry {entry_id}")))?;
    Ok(BudgetEntry {
        entry_id: entry_id.to_owned(),
        run_id: row.0,
        attempt: row.1,
        provider_id: row.2,
        day_utc: row.3,
        kind: enum_of(&row.4)?,
        tokens: row.5.unwrap_or(0),
        cost_usd: row.6,
        turn: row.8,
        model_id: row.9,
        created_at: row.7,
    })
}
