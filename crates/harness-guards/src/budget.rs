//! What a call to a model may use (plan H8, "Accounting"). The ledger counts; this module decides. Budget is reserved before
//! the call and settled after it. A charge that nobody can tell stays counted.

use crate::error::{Code, GuardError};
use crate::limits::{Cap, Limits};
use harness_ledger::budget::{
    self, AtMost, BudgetEntry, Days, Level, Reservation, Totals, Use, cost_is_over,
};
use harness_ledger::clock::utc_millis;
use harness_ledger::{Ledger, LedgerError, Transaction};
use serde::{Deserialize, Serialize};

/// A call that is about to be made, sized by its high estimate.
///
/// Its cost is what a provider will bill. A model on this computer bills nothing, so a local call says `cost_usd_high: 0` here and
/// `cost_usd: 0` in [`Outcome::Used`]; `cost_source: local_unpriced` in its usage says why. No cost at all means that nobody
/// knows the price, and such a call fits into no limit of money that the owner has set.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Wish {
    #[serde(flatten)]
    pub call: Reservation,
    /// The lease of the worker that makes the call.
    pub lease_epoch: i64,
}

/// How a call ended.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Outcome {
    /// It was made. What is not known stays an estimate, and the charge stays uncertain: a call that was reserved with a cost
    /// has to end with one, also when that is the 0 of a local model.
    Used {
        tokens: Option<i64>,
        cost_usd: Option<f64>,
        at_most: AtMost,
    },
    /// It was never made.
    NotMade,
    /// Nobody knows whether it was made, or anything about what it has used. What it can have used at most only lowers the estimate.
    Unknown(AtMost),
}

fn exhausted(whose: &str, what: &str) -> GuardError {
    GuardError::new(Code::BudgetExhausted, format!("{whose}: no {what} left"))
}

/// The highest estimate of a call.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Size {
    pub tokens_high: i64,
    /// `None` when nobody knows the price, which is not zero.
    pub cost_usd_high: Option<f64>,
}

impl Size {
    pub const fn of(call: &Reservation) -> Self {
        Self {
            tokens_high: call.tokens_high,
            cost_usd_high: call.cost_usd_high,
        }
    }

    fn check(self) -> Result<(), LedgerError> {
        budget::check_size(self.tokens_high, self.cost_usd_high)
    }
}

fn no_money(whose: &str) -> GuardError {
    GuardError::new(
        Code::PriceUnknown,
        format!("{whose}: nothing may cost money, and the price of this call is unknown"),
    )
}

fn check_cap(whose: &str, cap: &Cap, used: &Totals, call: Size) -> Result<(), GuardError> {
    if let Some(limit) = cap.max_tokens
        && used.tokens().saturating_add(call.tokens_high) > limit
    {
        return Err(exhausted(whose, "tokens are"));
    }
    match (cap.max_cost_usd, call.cost_usd_high) {
        // Nobody can say that a call without a price is free, and no sum would ever show it.
        (Some(limit), None) if limit <= 0.0 => Err(no_money(whose)),
        (Some(_), None) => Err(GuardError::new(
            Code::PriceUnknown,
            format!(
                "{whose}: the price of this call is unknown, so the limit of money cannot hold. Write it into config/models.json"
            ),
        )),
        // A free call is allowed also when the money is used up.
        (Some(limit), Some(cost))
            if cost > 0.0 && cost_is_over(limit, used.cost_known_usd + cost) =>
        {
            Err(exhausted(whose, "money is"))
        }
        _ => Ok(()),
    }
}

/// When the time of a run is over: its own limit of time, or its deadline.
fn ends_ms(level: &Level) -> Option<i64> {
    let run = &level.run;
    let limit = run.contract.caps.max_wall_ms.map(|limit| {
        // A start that cannot be read is long ago.
        utc_millis(&run.created_at).map_or(i64::MIN, |begin| begin.saturating_add(limit))
    });
    let deadline = run
        .deadline_utc
        .as_deref()
        .map(|time| utc_millis(time).unwrap_or(i64::MIN));
    limit.into_iter().chain(deadline).min()
}

/// The rules that the ledger does not know. It is asked inside the transaction that reserves.
fn judge(limits: &Limits, wish: &Wish, used: &Use) -> Result<(), GuardError> {
    let call = &wish.call;
    for level in &used.tree {
        // A clock that was set back does not make a run younger than its last change.
        let now_ms =
            utc_millis(&level.run.updated_at).map_or(used.now_ms, |at| at.max(used.now_ms));
        if ends_ms(level).is_some_and(|end| now_ms >= end) {
            return Err(exhausted(&format!("run {}", level.run.run_id), "time is"));
        }
    }
    if call.cost_usd_high.is_none() {
        // A limit of tokens or time stands in for the price. Without one nothing would ever stop this run.
        let is_bounded = used.tree.iter().any(|level| {
            let caps = &level.run.contract.caps;
            caps.max_tokens.is_some() || ends_ms(level).is_some()
        });
        if !is_bounded {
            return Err(GuardError::new(
                Code::PriceUnknown,
                "the price of this call is unknown, so its run needs a limit of tokens or time",
            ));
        }
        // The money of a run counts only for a model with a price. Without any money it may use none of the others either.
        let mut limits = used.tree.iter().map(|level| {
            let limit = level.run.contract.caps.max_cost_usd;
            (&level.run.run_id, limit)
        });
        if let Some((run, _)) = limits.find(|(_, limit)| limit.is_some_and(|limit| limit <= 0.0)) {
            return Err(no_money(&format!("run {run}")));
        }
    }
    judge_owner(
        limits,
        &call.provider_id,
        Size::of(call),
        &used.days,
        &used.turn,
    )
}

/// The limits that the owner has set for all runs together, and for one turn.
fn judge_owner(
    limits: &Limits,
    provider_id: &str,
    call: Size,
    days: &Days,
    turn: &Totals,
) -> Result<(), GuardError> {
    // What a turn may use holds for the call alone too, when nobody says to which turn it belongs.
    check_cap("this turn", &limits.turn, turn, call)?;
    let whose = format!("provider {provider_id} today");
    let of_provider = limits.of_provider(provider_id);
    check_cap(&whose, &of_provider, &days.provider_day, call)
        .and_then(|()| check_cap("today", &limits.day, &days.day, call))
        .map_err(|error| with_the_clock(error, days.later_day.as_deref()))?;
    check_cap("this month", &limits.month, &days.month, call)
        .map_err(|error| with_the_clock(error, days.later_month.as_deref()))
}

/// A limit that holds because the clock has said a later day before would hold until that day. So the refusal says it, and the way out.
fn with_the_clock(error: GuardError, later: Option<&str>) -> GuardError {
    match later {
        Some(day) if error.code() == Code::BudgetExhausted => GuardError::new(
            error.code(),
            format!(
                "{}. The clock once said {day}, and all use since then counts. If it was wrong, add that day to wrong_days in config/limits.json",
                error.message()
            ),
        ),
        _ => error,
    }
}

/// Whether the limits of the owner would let a call through now, for whoever has no run yet. The limits of a run come on top.
pub fn check_owner(
    ledger: &Ledger,
    limits: &Limits,
    provider_id: &str,
    call: Size,
) -> Result<(Days, Result<(), GuardError>), LedgerError> {
    call.check()?;
    let days = budget::days_of(ledger, provider_id, &limits.wrong_days)?;
    let judged = judge_owner(limits, provider_id, call, &days, &Totals::default());
    Ok((days, judged))
}

fn has_the_lease(wish: &Wish, used: &Use) -> Result<(), LedgerError> {
    let holds = used
        .tree
        .first()
        .is_some_and(|level| level.run.lease_epoch == wish.lease_epoch);
    if holds {
        Ok(())
    } else {
        Err(LedgerError::StaleLease)
    }
}

/// Reserves budget for a call, or says which limit is in the way. `rule` is one more limit that the caller has at this moment,
/// for example that of away mode.
pub fn reserve_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    limits: &Limits,
    wish: &Wish,
    rule: impl FnOnce() -> Result<(), LedgerError>,
) -> Result<BudgetEntry, LedgerError> {
    budget::reserve_in(ledger, tx, &wish.call, &limits.wrong_days, |used| {
        has_the_lease(wish, used)?;
        judge(limits, wish, used)?;
        rule()
    })
}

/// What stands against the limits now.
pub fn use_of(ledger: &Ledger, limits: &Limits, wish: &Wish) -> Result<Use, LedgerError> {
    let call = &wish.call;
    let whose = (call.run_id.as_str(), call.provider_id.as_str());
    budget::use_of(ledger, whose, call.turn, &limits.wrong_days)
}

/// The same question without a reservation. Somebody else may be faster afterwards.
pub fn check(ledger: &Ledger, limits: &Limits, wish: &Wish) -> Result<Use, LedgerError> {
    let call = &wish.call;
    Size::of(call).check()?;
    let used = use_of(ledger, limits, wish)?;
    has_the_lease(wish, &used)?;
    budget::fits_the_runs(&used, &wish.call)?;
    judge(limits, wish, &used)?;
    Ok(used)
}

/// A limit for everything that was reserved after a moment, as away mode has one.
pub fn check_since(
    tx: &Transaction<'_>,
    place: i64,
    cap: &Cap,
    call: Size,
) -> Result<(), LedgerError> {
    let used = budget::totals_after(tx, place)?;
    Ok(check_cap("away mode", cap, &used, call)?)
}

/// Writes down how a call ended. Only the worker with the lease of the run may say it.
pub fn settle_in(
    tx: &Transaction<'_>,
    entry_id: &str,
    lease_epoch: i64,
    outcome: Outcome,
) -> Result<BudgetEntry, LedgerError> {
    match outcome {
        Outcome::Used {
            tokens,
            cost_usd,
            at_most,
        } => budget::settle_in(tx, entry_id, lease_epoch, tokens, cost_usd, at_most),
        Outcome::NotMade => budget::refund_in(tx, entry_id, lease_epoch),
        Outcome::Unknown(at_most) => budget::mark_uncertain_in(tx, entry_id, lease_epoch, at_most),
    }
}
