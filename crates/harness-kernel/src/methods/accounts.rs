//! `promotion.accounts` and `promotion.go_on`: what the changes of the harness have cost and saved, and the word of the owner after a month
//! that has cost more than it saved (plan §10.5).

use super::{Context, decode, write};
use crate::errors::KernelError;
use crate::rollout::refused;
use harness_ledger::evolution::accounts;
use harness_ledger::{Ledger, LedgerError, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// The most accounts in one answer.
const MOST: i64 = 200;

#[derive(Deserialize, Serialize)]
struct AccountsRequest {
    limit: i64,
}

/// `promotion.accounts`: the newest trials with their costs and savings, the two months, and the pause.
pub fn accounts(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: AccountsRequest = decode(params)?;
    if !(1..=MOST).contains(&ask.limit) {
        return Err(KernelError::contract_rule(
            "/limit",
            &format!("it has to be from 1 to {MOST}"),
        ));
    }
    let told = accounts::read(&context.app.ledger, ask.limit)?;
    serde_json::to_value(&told).map_err(|error| LedgerError::Internal(error.to_string()).into())
}

#[derive(Deserialize, Serialize)]
struct GoOnRequest {
    /// The case that gets one trial, whatever the month says. Without it the pause ends for everything.
    #[serde(default)]
    cluster_id: Option<String>,
}

/// `promotion.go_on`: only the owner lets the harness spend again after such a month.
pub fn go_on(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "promotion.go_on",
        params,
        |ledger, tx, ask: GoOnRequest| {
            if let Some(cluster_id) = &ask.cluster_id {
                accounts::wish_in(ledger, tx, cluster_id)?;
                return Ok(json!({"ended": null}));
            }
            let ended = accounts::go_on_in(ledger, tx)?;
            Ok(json!({ "ended": ended }))
        },
    )
}

/// Refuses a trial after a month that has cost more than it saved, unless the owner has asked for this one. The pause begins and ends in a
/// transaction of its own before (`accounts::judge`), because a refusal writes nothing.
pub fn check_month(tx: &Transaction<'_>, cluster_id: &str) -> harness_ledger::Result<()> {
    let Some(pause) = accounts::open_pause(tx)? else {
        return Ok(());
    };
    if accounts::take_wish_in(tx, cluster_id)? {
        return Ok(());
    }
    Err(refused(
        -32005,
        "ERR_MONTH_NEGATIVE",
        format!(
            "the changes have cost more than they saved from {} to {}, and no trial begins by itself until the owner says so or they have paid for themselves",
            pause.month.from_utc, pause.month.to_utc
        ),
    ))
}

/// Looks at the month before a trial.
pub fn judge_month(ledger: &Ledger) -> harness_ledger::Result<()> {
    accounts::judge(ledger).map(drop)
}
