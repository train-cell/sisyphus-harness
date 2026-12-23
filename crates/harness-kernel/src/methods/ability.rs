//! `ability.record_hardware` and `ability.hardware` (plan Appendix J1): what this computer can do, as it was measured.

use super::{Context, only_keys, write};
use crate::errors::KernelError;
use crate::room;
use harness_guards::at_once::Machine;
use harness_ledger::{LedgerError, hardware};
use serde_json::{Value, json};

/// `ability.record_hardware`: keeps a measurement of this computer. One of another computer, or of another version of its system,
/// says nothing about this one, so it is refused.
pub fn record_hardware(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    harness_protocol::validate("HardwareProfile", params)
        .map_err(|error| KernelError::params(&error))?;
    let reading = context.app.guards.reading();
    if let Some(name) = room::differences(params, &reading).first() {
        return Err(KernelError::contract_rule(
            &format!("/machine/{name}"),
            "this was not measured on this computer with this system",
        ));
    }
    // The other limits are lowered when they are used. This one is only shown, so a number that cannot be true is refused here, and so is
    // each one while nobody knows how much memory there is.
    let model = params["limits"]["local_model_bytes"].as_u64();
    let most = Machine::of(&reading).most_model_bytes();
    if model.is_some_and(|model| most.is_none_or(|most| model > most)) {
        return Err(KernelError::contract_rule(
            "/limits/local_model_bytes",
            "this computer cannot hold a model of this size",
        ));
    }
    write(
        context,
        "ability.record_hardware",
        params,
        |ledger, tx, profile: Value| {
            let recorded = hardware::record_in(ledger, tx, &profile)?;
            serde_json::to_value(recorded).map_err(|error| LedgerError::Internal(error.to_string()))
        },
    )
}

/// `ability.hardware`: the newest measurement with its age, or null, the limits that follow from it, and how much of them there is room for
/// now. A measurement that does not read is named, and the numbers are careful then.
pub fn hardware(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    let app = context.app;
    let (newest, is_damaged) = match hardware::newest(&app.ledger) {
        Ok(newest) => (newest, false),
        Err(LedgerError::Corrupt(_)) => (None, true),
        Err(error) => return Err(error.into()),
    };
    let reading = app.guards.reading();
    let limits = room::limits(newest.as_ref(), &reading)?;
    let at_once = room::with(app, newest.as_ref())?;
    let shown = newest.map(|newest| {
        json!({
            "age_seconds": newest.age_seconds(app.ledger.now_ms()),
            "changed": room::differences(&newest.profile, &reading),
            "recorded_at": newest.recorded_at,
            "profile": newest.profile,
        })
    });
    Ok(json!({
        "newest": shown,
        "is_damaged": is_damaged,
        "limits": limits,
        "at_once": at_once,
    }))
}
