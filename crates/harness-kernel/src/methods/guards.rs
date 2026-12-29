//! `guards.*`: locks, the admission of trials, budget and the kill switch (plan §10.6, H8, H9).

use super::accounts::{check_month, judge_month};
use super::guarded::{at_once, once};
use super::{Context, command_key, decode, only_keys, write_with};
use crate::errors::KernelError;
use crate::rollout::check_brake;
use crate::session::Principal;
use harness_guards::autopromote::Asker;
use harness_guards::away::Work;
use harness_guards::budget::{self, Outcome, Size, Wish};
use harness_guards::killswitch::{Change, Part};
use harness_guards::limits::Limits;
use harness_guards::locks::{Kind, LockName};
use harness_guards::loops::{self, Ask};
use harness_guards::pressure::Battery;
use harness_ledger::budget::{AtMost, keys_of_month};
use harness_ledger::clock::utc_text;
use harness_ledger::evolution::brake::can_be_lesson;
use harness_ledger::evolution::cases;
use harness_ledger::{LedgerError, Space, Transaction};
use harness_protocol::contracts_generated::rpc_generated::PrincipalKind;
use harness_protocol::error::{Code, ContractError};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct LockRef {
    kind: Kind,
    name: String,
}

/// An experiment that begins with its lock. Where the work comes from is not asked: the ledger knows it.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct TrialAsk {
    cluster_id: String,
    artifact_id: String,
    part: Part,
    run_id: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct LockAsk {
    locks: Vec<LockRef>,
    owner: String,
    #[serde(default)]
    wait_ms: u64,
    #[serde(default)]
    trial: Option<TrialAsk>,
}

#[derive(Debug, Serialize, Deserialize)]
struct LockRelease {
    locks: Vec<LockRef>,
    owner: String,
}

fn names(locks: &[LockRef]) -> Result<Vec<LockName>, KernelError> {
    let named = locks
        .iter()
        .map(|lock| LockName::new(lock.kind, &lock.name));
    Ok(named.collect::<Result<_, _>>()?)
}

/// `guards.acquire_lock`: all the locks or none, for the named owner and for as long as this connection lives. `is_new` is false when this
/// owner held them here already: who asks again and hears true had lost them, for example with a kernel that was started again. With `trial` it is the whole admission of an
/// experiment: the lock, the kill switch, where the work comes from, room on the machine, and the limits, counted once for the command.
/// A refused trial keeps no lock.
pub fn acquire_lock(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: LockAsk = decode(params)?;
    let names = names(&ask.locks)?;
    let guards = &context.app.guards;
    if let Some(trial) = &ask.trial {
        let own = LockName::new(Kind::Artifact, &trial.artifact_id)?;
        if !names.contains(&own) {
            return Err(missing("/locks", "a trial needs the lock of its artifact"));
        }
        if context.command_id.is_none() {
            return Err(missing("/command_id", "a trial is counted by its command"));
        }
    }
    let holder = (context.connection, ask.owner.as_str());
    let wait = Duration::from_millis(ask.wait_ms);
    let taker = (holder.0, holder.1, context.app.ledger.now_ms());
    let is_new = guards.acquire(taker, &names, wait, &|| context.app.stopping())?;
    let trial = ask
        .trial
        .as_ref()
        .map(|trial| begin_trial(context, params, trial));
    let trial = match trial.transpose() {
        Ok(trial) => trial,
        Err(error) => {
            if is_new {
                guards.release(holder, &names);
            }
            return Err(error);
        }
    };
    Ok(json!({"locks": ask.locks, "is_new": is_new, "trial": trial}))
}

fn missing(path: &str, why: &str) -> KernelError {
    KernelError::params(&ContractError::new(Code::SchemaRequired, path, why))
}

fn begin_trial(
    context: &Context<'_>,
    params: &Value,
    trial: &TrialAsk,
) -> Result<Value, KernelError> {
    let (app, command_id) = (context.app, context.command_id.as_deref());
    let key = command_key(
        context,
        "guards.acquire_lock",
        params,
        command_id.unwrap_or_default(),
    );
    // A trial that has begun goes on, whatever has changed since.
    if let Some(begun) = app.ledger.command_replay(&key, params)? {
        return Ok(begun);
    }
    let mut limits = Limits::read(app.home.root())?.trials;
    let ask = Ask {
        cluster_id: trial.cluster_id.clone(),
        artifact_id: trial.artifact_id.clone(),
        part: trial.part,
        run_id: trial.run_id.clone(),
    };
    // What a person teaches is held by neither the brake nor the month, and it waits neither for a quiet computer nor for the next day: it was
    // tried already, and a second correction on the same day is the last word of the person (decision D250). There is no version yet, only its
    // names, and `promotion.propose` asks again when the files are there. A trial costs whether anything is proposed or not, so for all but the
    // brake the name is not enough: the ledger has to know that a person has taught it.
    let (case, part) = (&trial.cluster_id, &trial.artifact_id);
    let is_like_a_lesson = can_be_lesson(case, part);
    let is_taught = is_like_a_lesson
        && app
            .ledger
            .read(|connection| cases::is_taught_on(connection, case, part))?;
    if is_taught {
        limits.cooldown_hours = 0;
    } else {
        app.guards.allow_background(&app.ledger, Work::Trials)?;
        judge_month(&app.ledger)?;
    }
    let begun = app.ledger.command_with(Space::Normal, &key, params, |tx| {
        if !is_like_a_lesson {
            check_brake(tx)?;
        }
        if !is_taught {
            check_month(tx, case)?;
        }
        let begun = loops::begin_in(&app.ledger, tx, &app.guards.kill_switch, &limits, &ask)?;
        to_value(&begun)
    })?;
    Ok(begun.value)
}

fn to_value(value: &impl Serialize) -> Result<Value, LedgerError> {
    serde_json::to_value(value).map_err(|error| LedgerError::Internal(error.to_string()))
}

/// `guards.lock_holder`: who holds a lock now, or null. It takes nothing and waits for nobody, so a program that asks whether another one works
/// never stands in its way. The answer is only for people: whoever wants the lock asks for the lock.
pub fn lock_holder(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: LockRef = decode(params)?;
    let holder = context
        .app
        .guards
        .holder(&LockName::new(ask.kind, &ask.name)?);
    Ok(json!({"holder": holder.map(|holder| json!({
        "owner": holder.owner,
        "since_utc": utc_text(holder.since_ms),
    }))}))
}

/// `guards.release_lock`: the locks that this owner took together on this connection.
pub fn release_lock(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: LockRelease = decode(params)?;
    let released = context
        .app
        .guards
        .release((context.connection, &ask.owner), &names(&ask.locks)?);
    Ok(json!({"released": released}))
}

/// The limit of away mode, when it is on, for everything that was reserved since it began. A reservation asks it in its transaction. The
/// battery is read before that, because the machine may take its time to answer.
fn check_away(
    context: &Context<'_>,
    battery: Battery,
    tx: &Transaction<'_>,
    call: Size,
) -> Result<(), LedgerError> {
    let guards = &context.app.guards;
    let moment = guards.moment(&context.app.ledger);
    match guards.away.limit(moment, battery) {
        Some((place, cap)) => budget::check_since(tx, place, &cap, call),
        None => Ok(()),
    }
}

/// Only a limit is an answer to the question whether a call fits. Everything else is a question that cannot be asked.
fn refusal_in(checked: Result<(), LedgerError>) -> Result<Option<Value>, KernelError> {
    let Err(error) = checked else {
        return Ok(None);
    };
    let error = KernelError::from(error);
    if error.rpc != -32004 {
        return Err(error);
    }
    Ok(Some(json!({"code": error.code, "message": error.message})))
}

/// `guards.check_budget`: would this call fit now? Nothing is reserved. The answer shows every limit and who set it.
pub fn check_budget(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let wish: Wish = decode(params)?;
    let ledger = &context.app.ledger;
    let (limits, shown) = Limits::read_shown(context.app.home.root())?;
    let call = &wish.call;
    let used = budget::use_of(ledger, &limits, &wish)?;
    let battery = context.app.guards.reading().battery;
    let checked = budget::check(ledger, &limits, &wish).and_then(|_| {
        ledger.write_with(Space::Reserve, |tx| {
            check_away(context, battery, tx, Size::of(call))
        })
    });
    let refusal = refusal_in(checked)?;
    Ok(json!({
        "fits": refusal.is_none(),
        "refusal": refusal,
        "run": used.tree.first().map(|level| level.used),
        "provider_day": used.days.provider_day,
        "day": used.days.day,
        "month": used.days.month,
        "turn": used.turn,
        "later_day": used.days.later_day,
        "later_month": used.days.later_month,
        "limits": shown,
    }))
}

#[derive(Debug, Serialize, Deserialize)]
struct OwnerWish {
    provider_id: String,
    tokens_high: i64,
    #[serde(default)]
    cost_usd_high: Option<f64>,
}

/// `guards.owner_budget`: what all runs have used today and this month, and whether the limits of the owner and of away mode would let
/// such a call through now. A run does not have to be there yet: whoever chooses a model asks this before.
pub fn owner_budget(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: OwnerWish = decode(params)?;
    let size = Size {
        tokens_high: ask.tokens_high,
        cost_usd_high: ask.cost_usd_high,
    };
    let (limits, shown) = Limits::read_shown(context.app.home.root())?;
    let ledger = &context.app.ledger;
    let battery = context.app.guards.reading().battery;
    let (days, judged) = budget::check_owner(ledger, &limits, &ask.provider_id, size)?;
    let checked = judged.map_err(LedgerError::from).and_then(|()| {
        ledger.write_with(Space::Reserve, |tx| check_away(context, battery, tx, size))
    });
    let refusal = refusal_in(checked)?;
    Ok(json!({
        "fits": refusal.is_none(),
        "refusal": refusal,
        "provider_day": days.provider_day,
        "day": days.day,
        "month": days.month,
        "later_day": days.later_day,
        "later_month": days.later_month,
        "limits": shown,
        "keys": keys_of_month(ledger)?,
    }))
}

/// `guards.reserve`: takes budget for a call before it is made.
pub fn reserve(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let battery = context.app.guards.reading().battery;
    write_with(
        Space::Normal,
        context,
        "guards.reserve",
        params,
        |ledger, tx, wish: Wish| {
            let limits = Limits::read(context.app.home.root())?;
            let entry = budget::reserve_in(ledger, tx, &limits, &wish, || {
                check_away(context, battery, tx, Size::of(&wish.call))
            })?;
            to_value(&entry)
        },
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Ending {
    Used,
    NotMade,
    Unknown,
}

#[derive(Debug, Serialize, Deserialize)]
struct Settle {
    run_id: String,
    lease_epoch: i64,
    entry_id: String,
    outcome: Ending,
    #[serde(default)]
    tokens: Option<i64>,
    #[serde(default)]
    cost_usd: Option<f64>,
    /// The whole input of the call as the provider has reported it, when the answer came to its end. It changes nothing about the money.
    #[serde(default)]
    input_tokens: Option<i64>,
    #[serde(default)]
    at_most_tokens: Option<i64>,
    #[serde(default)]
    at_most_cost_usd: Option<f64>,
}

/// `guards.settle`: how a call ended for which budget was reserved. It may use the last space of a full disk, because the call was made.
pub fn settle(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: Settle = decode(params)?;
    let misfit = |why: &str| {
        let error = ContractError::new(Code::SchemaUnknownField, "/outcome", why);
        Err(KernelError::params(&error))
    };
    let has_number = ask.tokens.is_some() || ask.cost_usd.is_some() || ask.input_tokens.is_some();
    if ask.outcome != Ending::Used && has_number {
        return misfit("only a call that was made has tokens and a cost");
    }
    let at_most = AtMost {
        tokens: ask.at_most_tokens,
        cost_usd: ask.at_most_cost_usd,
    };
    if ask.outcome == Ending::NotMade && at_most != AtMost::default() {
        return misfit("a call that was not made has used nothing");
    }
    let outcome = match ask.outcome {
        Ending::Used => Outcome::Used {
            tokens: ask.tokens,
            cost_usd: ask.cost_usd,
            at_most,
        },
        Ending::NotMade => Outcome::NotMade,
        Ending::Unknown => Outcome::Unknown(at_most),
    };
    let entry_id = ask.entry_id;
    let settled = write_with(
        Space::Reserve,
        context,
        "guards.settle",
        params,
        |ledger, tx, ask: Settle| {
            let entry = budget::settle_in(tx, &ask.entry_id, ask.lease_epoch, outcome)?;
            // The change is undone with the transaction.
            if entry.run_id != ask.run_id {
                return Err(LedgerError::NotFound(format!(
                    "budget entry {} of run {}",
                    ask.entry_id, ask.run_id
                )));
            }
            let growth = &context.app.growth;
            let was_made = ask.outcome != Ending::NotMade;
            let whose = (ask.run_id.as_str(), ask.entry_id.as_str());
            growth.is_settled(ledger, tx, whose, ask.input_tokens, was_made);
            to_value(&entry)
        },
    )?;
    context.app.flights.settled(&entry_id);
    Ok(settled)
}

fn switches(context: &Context<'_>) -> Value {
    let guards = &context.app.guards;
    let (kill, auto) = (guards.kill_switch.status(), guards.auto_promote.status());
    json!({
        "evolution_enabled": kill.evolution_enabled,
        "growth_enabled": kill.growth_enabled,
        "fault": kill.fault,
        "autopromote": {
            "switched_on": auto.switched_on,
            "may_promote": auto.may_promote,
            "unsealed": auto.unsealed,
            "fault": auto.fault,
        },
    })
}

/// `guards.killswitch_status`: the switches as they count now. Automatic promotion is shown beside them (`guards.set_autopromote`).
pub fn killswitch_status(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    Ok(switches(context))
}

/// `guards.set_killswitch`: only the owner allows more. Everybody who works for the owner may stop, and stopping needs no ledger.
pub fn set_killswitch(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["evolution_enabled", "growth_enabled"])?;
    let change = Change::deserialize(params).map_err(|_| {
        KernelError::params(&ContractError::new(
            Code::SchemaType,
            "",
            "a switch is true or false",
        ))
    })?;
    let method = "guards.set_killswitch";
    let act = || {
        context.app.guards.kill_switch.set(&change)?;
        Ok(switches(context))
    };
    if !change.turns_on() {
        return at_once(context, method, params, act);
    }
    if *context.principal != Principal::Owner {
        return Err(KernelError::denied());
    }
    once(context, method, params, || Ok(json!({})), act)
}

/// `guards.set_autopromote`: only the owner turns automatic promotion on, and only while Ring 0 is as it was sealed. Everybody who works for
/// the owner may turn it off (plan §6.3, Appendix B).
pub fn set_autopromote(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["enabled"])?;
    let on = params["enabled"].as_bool().ok_or_else(|| {
        KernelError::params(&ContractError::new(
            Code::SchemaType,
            "/enabled",
            "a switch is true or false",
        ))
    })?;
    let method = "guards.set_autopromote";
    let act = || {
        // Each connection comes over the socket of this computer from the user of this process: `server::accept` closes every other one. So
        // whoever holds the token of the owner is at this computer. A device or a channel has a principal of its own, and never that token.
        let is_owner = *context.principal == Principal::Owner;
        let asker = Asker {
            kind: if is_owner {
                PrincipalKind::Owner
            } else {
                PrincipalKind::System
            },
            is_local: is_owner,
        };
        context.app.guards.auto_promote.set(asker, on)?;
        Ok(switches(context))
    };
    if on {
        once(context, method, params, || Ok(json!({})), act)
    } else {
        at_once(context, method, params, act)
    }
}
