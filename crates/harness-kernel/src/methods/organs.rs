//! The account of each organ: `ledger.record_organ`, `ledger.organ_accounts`, `ledger.pin_organ` and `ledger.organ_usage`
//! (plan §9.3 and §10.7, decision 0002 "Skills and other organs").

use super::records::Listing;
use super::{Context, ledger_call, write};
use crate::errors::KernelError;
use harness_ledger::error::LedgerError;
use harness_ledger::evolution::organs::{self, OrganMetrics, OrganReport};
use serde::{Deserialize, Serialize};
use serde_json::Value;

fn stored(organ: &OrganMetrics) -> Result<Value, LedgerError> {
    serde_json::to_value(organ)
        .map_err(|_| LedgerError::Internal("an account does not serialize".into()))
}

/// `ledger.record_organ`: what a curator found out about an organ, and the state that follows from it (system only).
pub fn record_organ(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "ledger.record_organ",
        params,
        |_, tx, report: OrganReport| stored(&organs::record_in(tx, &report)?),
    )
}

/// `ledger.organ_accounts`: the account of every organ, a page at a time.
pub fn organ_accounts(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: Listing| {
        organs::list(ledger, request.limit, request.cursor.as_deref())
    })
}

#[derive(Serialize, Deserialize)]
struct OrganPin {
    organ_id: String,
    pinned: bool,
}

/// `ledger.pin_organ`: what is pinned stays, whatever its use is. Only the owner decides that.
pub fn pin_organ(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "ledger.pin_organ",
        params,
        |_, tx, request: OrganPin| stored(&organs::pin_in(tx, &request.organ_id, request.pinned)?),
    )
}

#[derive(Serialize, Deserialize)]
struct UsageRequest {
    since_utc: String,
}

/// `ledger.organ_usage`: what real work did with each organ since a moment.
pub fn organ_usage(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: UsageRequest| {
        organs::usage(ledger, &request.since_utc)
    })
}
