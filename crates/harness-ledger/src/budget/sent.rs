//! One reservation pays for one request (plan §8.5, H8 "reserve before a call"). Whoever sends asks here first, so nothing leaves that
//! no limit has seen.

use super::{BudgetEntry, entry};
use crate::clock::utc_text;
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::runs;
use harness_protocol::contracts_generated::run_generated::BudgetEntryKind;
use rusqlite::params;

/// A request that is about to leave.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sending<'a> {
    pub entry_id: &'a str,
    pub run_id: &'a str,
    pub lease_epoch: i64,
    pub provider_id: &'a str,
    /// The model that the body names, or nothing for a request that asks no model.
    pub model_id: Option<&'a str>,
}

fn refused(message: impl Into<String>) -> LedgerError {
    LedgerError::Refused {
        code: "ERR_NOT_RESERVED",
        rpc: -32001,
        message: message.into(),
    }
}

/// Takes a reservation for its one request. Of two callers in the same moment one gets it, because this is one write. A reservation
/// that is older than the lease is not open any more: whoever takes a run over, and every start of the kernel, makes it uncertain.
pub fn use_once(ledger: &Ledger, wish: &Sending<'_>) -> Result<BudgetEntry> {
    ledger.write(|tx| {
        if runs::load(tx, wish.run_id)?.lease_epoch != wish.lease_epoch {
            return Err(LedgerError::StaleLease);
        }
        let found = match entry(tx, wish.entry_id) {
            Ok(found) if found.run_id == wish.run_id => found,
            // A run learns nothing about the budget of another run.
            Ok(_) | Err(LedgerError::NotFound(_)) => {
                return Err(refused("this run has no such reservation"));
            }
            Err(error) => return Err(error),
        };
        if found.kind != BudgetEntryKind::Reserved {
            return Err(refused("this reservation is not open any more"));
        }
        if found.provider_id != wish.provider_id {
            return Err(refused("this reservation is for another provider"));
        }
        if wish.model_id.is_some() && found.model_id.as_deref() != wish.model_id {
            return Err(refused(
                "this reservation is for another model, or names none",
            ));
        }
        let changed = tx.execute(
            "UPDATE budget_entries SET sent_utc = ?2 WHERE entry_id = ?1 AND sent_utc IS NULL",
            params![wish.entry_id, utc_text(ledger.now_ms())],
        )?;
        if changed == 0 {
            return Err(refused(
                "this reservation was used already. Each request needs its own",
            ));
        }
        Ok(found)
    })
}
