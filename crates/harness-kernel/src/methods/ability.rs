//! `ability.record_hardware` and `ability.hardware` (plan Appendix J1): what this computer can do, as it was measured.

use super::{Context, only_keys, write};
use crate::errors::KernelError;
use crate::room;
use harness_ledger::hardware;
use serde_json::{Value, json};

/// `ability.record_hardware`: keeps a measurement of this computer. One of another computer, or of another version of its system,
/// says nothing about this one, so it is refused.
pub fn record_hardware(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    harness_protocol::validate("HardwareProfile", params)
        .map_err(|error| KernelError::params(&error))?;
    let other = room::differences(params, &context.app.guards.reading());
    if let Some(name) = other.first() {
        return Err(KernelError::contract_rule(
            &format!("/machine/{name}"),
            "this was not measured on this computer with this system",
        ));
    }
    write(
        context,
        "ability.record_hardware",
        params,
        |ledger, tx, profile: Value| {
            let recorded = hardware::record_in(ledger, tx, &profile)?;
            serde_json::to_value(recorded)
                .map_err(|error| harness_ledger::LedgerError::Internal(error.to_string()))
        },
    )
}

/// `ability.hardware`: the newest measurement with its age, or null, and how much may work at the same time now.
pub fn hardware(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    let app = context.app;
    let newest = hardware::newest(&app.ledger)?;
    let at_once = room::with(app, newest.as_ref())?;
    let shown = newest.map(|newest| {
        json!({
            "age_seconds": newest.age_seconds(app.ledger.now_ms()),
            "changed": room::differences(&newest.profile, &app.guards.reading()),
            "recorded_at": newest.recorded_at,
            "profile": newest.profile,
        })
    });
    Ok(json!({"newest": shown, "at_once": at_once}))
}
