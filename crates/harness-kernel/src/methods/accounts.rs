//! `promotion.accounts` and `promotion.go_on`: what the changes of the harness have cost and saved, and the word of the owner after a month
//! that has cost more than it saved (plan §10.5).

use super::{Context, decode, write};
use crate::errors::KernelError;
use crate::rollout::refused;
use crate::troubles::Trouble;
use harness_ledger::evolution::accounts::{self, Damage};
use harness_ledger::{Ledger, LedgerError, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const CORRUPT: &str = "ERR_LEDGER_CORRUPT";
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
    // The word of the owner is for the next trial of this case, also when nothing waits now. Left over, it would let one through in a pause of
    // which they had not heard yet.
    let is_wanted = accounts::take_wish_in(tx, cluster_id)?;
    let Some(pause) = accounts::open_pause(tx)?.filter(|_| !is_wanted) else {
        return Ok(());
    };
    // A pause whose record does not read holds as well.
    let when = pause.month.map_or_else(
        || "in a month whose record does not read".to_owned(),
        |month| format!("from {} to {}", month.from_utc, month.to_utc),
    );
    Err(refused(
        -32005,
        "ERR_MONTH_NEGATIVE",
        format!(
            "the changes have cost more than they saved {when}, and no trial begins by itself until the owner says so or they have paid for themselves"
        ),
    ))
}

/// What of the accounts does not read now, for `kernel.health` and the doctor. It is asked anew each time, because the owner can put it in order.
pub fn damaged(ledger: &Ledger) -> Vec<Trouble> {
    let trouble = |code, artifact_id, candidate_id, detail| Trouble {
        code,
        artifact_id,
        candidate_id,
        detail,
    };
    let found = match accounts::damage(ledger) {
        Ok(found) => found,
        Err(error) => {
            let detail = "the accounts of the changes could not be read";
            return vec![trouble(error.code(), None, None, detail)];
        }
    };
    let told = found.into_iter().map(|one| match one {
        Damage::Pause => trouble(
            CORRUPT,
            None,
            None,
            "the record of the pause after a bad month does not read, and `evolve go-on` ends the pause",
        ),
        Damage::Tokens {
            artifact_id,
            candidate_id,
        } => {
            let detail = if candidate_id.is_some() {
                "a request of a conversation with this change has a number of tokens that does not read, so the conversation is left out"
            } else {
                "a request has a number of tokens that does not read, so the accounts count it as nothing"
            };
            trouble(CORRUPT, artifact_id, candidate_id, detail)
        }
    });
    told.collect()
}

/// Looks at the month before a trial.
pub fn judge_month(ledger: &Ledger) -> harness_ledger::Result<()> {
    accounts::judge(ledger).map(drop)
}
