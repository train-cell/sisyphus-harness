//! `kernel.away_mode_set`, `kernel.away_mode_status` and what `kernel.resource_status` says about the machine (plan §13, H9).

use super::guarded::at_once;
use super::{Context, decode, only_keys, write};
use crate::errors::KernelError;
use crate::guards::Guards;
use harness_guards::away::{Plan, Status, Work};
use harness_guards::limits::Cap;
use harness_guards::pressure::{self, Battery};
use harness_ledger::budget;
use harness_ledger::clock::{utc_millis, utc_text};
use harness_protocol::error::{Code, ContractError};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Serialize, Deserialize)]
struct AwayAsk {
    /// The end, or null to be back now.
    until_utc: Option<String>,
    #[serde(default)]
    may_run: Vec<Work>,
    #[serde(default)]
    max_tokens: Option<i64>,
    #[serde(default)]
    max_cost_usd: Option<f64>,
    #[serde(default)]
    reason: Option<String>,
}

fn shown(status: &Status) -> Value {
    json!({
        "is_on": status.is_on,
        "since_utc": status.since_ms.map(utc_text),
        "until_utc": status.until_ms.map(utc_text),
        "may_run": status.may_run,
        "max_tokens": status.limit.max_tokens,
        "max_cost_usd": status.limit.max_cost_usd,
        "reason": status.reason,
        "keeps_awake": status.keeps_awake,
        "ended": status.ended,
        "ended_utc": status.ended_ms.map(utc_text),
    })
}

fn wrong(path: &str, why: &str) -> KernelError {
    KernelError::params(&ContractError::new(Code::SchemaRange, path, why))
}

/// `kernel.away_mode_set`: begins or changes away mode, or ends it with `until_utc: null`. It lives in this process and ends with it.
pub fn away_mode_set(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let app = context.app;
    let guards = &app.guards;
    if params.get("until_utc").is_none() {
        return Err(wrong("/until_utc", "say until when, or null to end it"));
    }
    let ask: AwayAsk = decode(params)?;
    let method = "kernel.away_mode_set";
    let Some(until) = ask.until_utc.as_deref() else {
        let has_more =
            ask.max_tokens.is_some() || ask.max_cost_usd.is_some() || ask.reason.is_some();
        if has_more || !ask.may_run.is_empty() {
            return Err(wrong("/until_utc", "an end has no other members"));
        }
        return at_once(context, method, params, || {
            Ok(shown(&guards.away.end(guards.moment(&app.ledger))))
        });
    };
    let until_ms = utc_millis(until).ok_or_else(|| wrong("/until_utc", "this is no UTC time"))?;
    let is_sound = ask.max_tokens.is_none_or(|tokens| tokens >= 0)
        && ask
            .max_cost_usd
            .is_none_or(|cost| cost.is_finite() && cost >= 0.0);
    if !is_sound {
        return Err(wrong("", "a limit is not below zero"));
    }
    let battery = guards.reading().battery;
    let plan = Plan {
        until_ms,
        may_run: ask.may_run,
        limit: Cap {
            max_tokens: ask.max_tokens,
            max_cost_usd: ask.max_cost_usd,
        },
        reason: ask.reason,
    };
    let place = budget::place(&app.ledger)?;
    write(context, method, params, |ledger, _, _: AwayAsk| {
        let status = guards
            .away
            .begin(plan, guards.moment(ledger), battery, place)?;
        Ok(shown(&status))
    })
}

fn status(context: &Context<'_>) -> Value {
    let guards = &context.app.guards;
    let moment = guards.moment(&context.app.ledger);
    shown(&guards.away.look(moment, guards.reading().battery))
}

/// `kernel.away_mode_status`.
pub fn away_mode_status(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    Ok(status(context))
}

/// What the machine says, and whether work that nobody waits for may begin.
pub fn machine(context: &Context<'_>) -> Result<Value, KernelError> {
    let app = context.app;
    let reading = app.guards.reading();
    let foreground = Guards::foreground(&app.ledger)?;
    let (power, percent) = match reading.battery {
        Battery::None => ("none", None),
        Battery::Mains { percent } => ("mains", percent),
        Battery::Battery { percent } => ("battery", Some(percent)),
        Battery::Unknown => ("unknown", None),
    };
    Ok(json!({
        "memory": reading.memory,
        "memory_free_percent": reading.memory_free_percent,
        "memory_total_bytes": reading.memory_total_bytes,
        "load_per_core": reading.load_per_core,
        "gpu_busy_percent": reading.gpu_busy_percent,
        "power": power,
        "battery_percent": percent,
        "heat": reading.heat,
        "foreground_runs": foreground,
        "background_waits_for": pressure::reasons(&reading, foreground),
        "away": status(context),
    }))
}
