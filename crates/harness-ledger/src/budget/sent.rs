//! One reservation pays for one request (plan §8.5, H8 "reserve before a call"). Whoever sends asks here first, so nothing leaves that
//! no limit has seen.

use super::{BudgetEntry, entry_on};
use crate::clock::{day_text, utc_text};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::runs;
use harness_protocol::contracts_generated::run_generated::BudgetEntryKind;
use rusqlite::{Connection, params};
use serde::Serialize;

/// A request that is about to leave.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sending<'a> {
    pub entry_id: &'a str,
    pub run_id: &'a str,
    pub lease_epoch: i64,
    pub provider_id: &'a str,
    /// The model that the body names, or nothing for a request that asks no model.
    pub model_id: Option<&'a str>,
    /// The name of the stored key that goes with it. Nothing for a provider that wants none.
    pub key: Option<&'a str>,
}

fn refused(message: impl Into<String>) -> LedgerError {
    LedgerError::Refused {
        code: "ERR_NOT_RESERVED",
        rpc: -32001,
        message: message.into(),
    }
}

/// The reservation that stands open for this request.
fn open_one(connection: &Connection, wish: &Sending<'_>) -> Result<BudgetEntry> {
    let found = match entry_on(connection, wish.entry_id) {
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
    Ok(found)
}

/// Whether this request has a reservation that is open, and that no request has taken which went through the kernel.
pub fn is_unsent(ledger: &Ledger, wish: &Sending<'_>) -> Result<bool> {
    let found = ledger.read(|connection| {
        open_one(connection, wish)?;
        Ok(connection
            .prepare_cached("SELECT sent_utc IS NULL FROM budget_entries WHERE entry_id = ?1")?
            .query_row([wish.entry_id], |row| row.get(0))?)
    });
    match found {
        Err(LedgerError::Refused { .. }) => Ok(false),
        found => found,
    }
}

/// Takes a reservation for its one request. Of two callers in the same moment one gets it, because this is one write. A reservation
/// that is older than the lease is not open any more: whoever takes a run over, and every start of the kernel, makes it uncertain.
pub fn use_once(ledger: &Ledger, wish: &Sending<'_>) -> Result<BudgetEntry> {
    ledger.write(|tx| {
        if runs::load(tx, wish.run_id)?.lease_epoch != wish.lease_epoch {
            return Err(LedgerError::StaleLease);
        }
        let found = open_one(tx, wish)?;
        let changed = tx.execute(
            "UPDATE budget_entries SET sent_utc = ?2, key_name = ?3 WHERE entry_id = ?1 AND sent_utc IS NULL",
            params![wish.entry_id, utc_text(ledger.now_ms()), wish.key],
        )?;
        if changed == 0 {
            return Err(refused(
                "this reservation was used already. Each request needs its own",
            ));
        }
        Ok(found)
    })
}

/// How many requests went out with one stored key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct KeyUse {
    pub provider_id: String,
    /// Its name.
    pub key: String,
    pub requests: i64,
}

/// The requests of this month by the key that went with them. It is no limit: the money and the use are those of the provider.
pub fn keys_of_month(ledger: &Ledger) -> Result<Vec<KeyUse>> {
    let today = day_text(ledger.now_ms());
    let month = &today[..7];
    ledger.read(|connection| {
        let mut statement = connection.prepare_cached(
            "SELECT provider_id, key_name, count(*) FROM budget_entries
             WHERE day_utc >= ?1 AND day_utc <= ?2 AND key_name IS NOT NULL
             GROUP BY provider_id, key_name ORDER BY provider_id, key_name",
        )?;
        let rows = statement.query_map([format!("{month}-01"), format!("{month}-31")], |row| {
            Ok(KeyUse {
                provider_id: row.get(0)?,
                key: row.get(1)?,
                requests: row.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })
}
