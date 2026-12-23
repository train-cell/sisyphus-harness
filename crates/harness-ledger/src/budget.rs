//! Budget: reserve before a call, settle after it, refund what was not used, and keep uncertain charges
//! until they are reconciled (plan H8 "Accounting", Appendix A "Spend and schedule").
//!
//! One entry is one attempt of one run. Its state changes in place, so a day boundary never creates a
//! second entry. An unknown count or cost is `NULL`, and it is never counted as zero.

use crate::clock::day_text;
use crate::codec::{enum_of, text_of};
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

/// Reserves budget for an attempt. Every limit of the run and of each parent must still hold, counted over
/// the whole run tree (child runs count under their root). A run that has ended reserves nothing.
pub fn reserve(ledger: &Ledger, request: &Reservation) -> Result<BudgetEntry> {
    check_numbers(
        ("/tokens_high", Some(request.tokens_high)),
        ("/cost_usd_high", request.cost_usd_high),
    )?;
    let now = ledger.now();
    let day = day_text(ledger.now_ms());
    ledger.write(|tx| {
        let run = runs::load(tx, &request.run_id)?;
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
        for ancestor in chain(tx, &run)? {
            check_limits(tx, &ancestor, request)?;
        }
        let entry_id = ledger.new_id("budget");
        tx.execute(
            "INSERT INTO budget_entries (entry_id, run_id, attempt, provider_id, day_utc, kind, tokens, cost_usd, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'reserved', ?6, ?7, ?8)",
            params![
                entry_id,
                request.run_id,
                request.attempt,
                request.provider_id,
                day,
                request.tokens_high,
                request.cost_usd_high,
                now
            ],
        )?;
        entry(tx, &entry_id)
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
    check_numbers(("/tokens", tokens), ("/cost_usd", cost_usd))?;
    change(
        ledger,
        entry_id,
        lease_epoch,
        &[BudgetEntryKind::Reserved, BudgetEntryKind::Uncertain],
        "settled",
        |tx, current| {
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
    change(
        ledger,
        entry_id,
        lease_epoch,
        &[BudgetEntryKind::Reserved],
        "refunded",
        |_, _| Ok(BudgetEntryKind::Refunded),
    )
}

/// Keeps a charge as uncertain, for example after a timeout. It stays counted until it is settled.
pub fn mark_uncertain(ledger: &Ledger, entry_id: &str, lease_epoch: i64) -> Result<BudgetEntry> {
    change(
        ledger,
        entry_id,
        lease_epoch,
        &[BudgetEntryKind::Reserved],
        "uncertain",
        |_, _| Ok(BudgetEntryKind::Uncertain),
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
fn chain(tx: &Transaction<'_>, run: &RunRecord) -> Result<Vec<RunRecord>> {
    let mut found = vec![run.clone()];
    let mut parent = run.parent_run_id.clone();
    while let Some(id) = parent {
        let record = runs::load(tx, &id)?;
        parent = record.parent_run_id.clone();
        found.push(record);
    }
    Ok(found)
}

/// Refuses the reservation when the tree of this run, with it added, would pass a limit of the run.
fn check_limits(tx: &Transaction<'_>, ancestor: &RunRecord, request: &Reservation) -> Result<()> {
    let caps = &ancestor.contract.caps;
    if caps.max_tokens.is_none() && caps.max_cost_usd.is_none() {
        return Ok(());
    }
    let used = totals_on(tx, &ancestor.run_id)?;
    if let Some(limit) = caps.max_tokens {
        let needed = used.reserved_tokens
            + used.settled_tokens
            + used.uncertain_tokens
            + request.tokens_high;
        if needed > limit {
            return Err(LedgerError::BudgetExhausted(format!(
                "run {} allows {limit} tokens, {needed} would be used",
                ancestor.run_id
            )));
        }
    }
    if let (Some(limit), Some(cost)) = (caps.max_cost_usd, request.cost_usd_high) {
        let needed = used.cost_known_usd + cost;
        if needed > limit {
            return Err(LedgerError::BudgetExhausted(format!(
                "run {} allows {limit} US dollars, {needed} would be used",
                ancestor.run_id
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
        match enum_of::<BudgetEntryKind>(&kind)? {
            BudgetEntryKind::Reserved => totals.reserved_tokens += tokens,
            BudgetEntryKind::Settled => totals.settled_tokens += tokens,
            BudgetEntryKind::Uncertain => totals.uncertain_tokens += tokens,
            BudgetEntryKind::Refunded => {
                totals.refunded_entries += 1;
                continue;
            }
        }
        match cost {
            Some(value) => totals.cost_known_usd += value,
            None => totals.unknown_cost_entries += 1,
        }
    }
    Ok(totals)
}

/// Moves an entry to the state that `decide` gives, if its current state is one of the allowed ones. The call was made
/// before this, so the change may use the reserve on low disk.
fn change(
    ledger: &Ledger,
    entry_id: &str,
    lease_epoch: i64,
    from: &[BudgetEntryKind],
    wanted: &str,
    decide: impl FnOnce(&Transaction<'_>, &BudgetEntry) -> Result<BudgetEntryKind>,
) -> Result<BudgetEntry> {
    ledger.write_with(Space::Reserve, |tx| {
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
    })
}

fn entry(tx: &Transaction<'_>, entry_id: &str) -> Result<BudgetEntry> {
    entry_on(tx, entry_id)
}

fn entry_on(connection: &Connection, entry_id: &str) -> Result<BudgetEntry> {
    let row = connection
        .query_row(
            "SELECT run_id, attempt, provider_id, day_utc, kind, tokens, cost_usd, created_at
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
        created_at: row.7,
    })
}
