//! What the kit for plugins has found about a version (plan §12, H3, decision D50). The kernel starts the kit and writes the receipt.
//! Nobody else can hand one in, and one of another version says nothing.

use super::gate::{latest_on, open_on};
use super::proposals::Proposal;
use crate::codec::{canonical, check_contract, digest, parse_stored};
use crate::error::{LedgerError, Result, is_unreadable};
use crate::ledger::Ledger;
use crate::measured::unreadable;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde_json::Value;

/// The candidate, as long as a check can still tell the gate something. Once the gate has accepted it, its word stands on the receipt of
/// that moment.
pub fn waiting_on(connection: &Connection, candidate_id: &str) -> Result<Proposal> {
    let proposal = open_on(connection, candidate_id)?;
    if latest_on(connection, candidate_id)?.is_some_and(|word| word["decision"] == "accept") {
        return Err(LedgerError::Refused {
            code: "ERR_GATE_HAS_ACCEPTED",
            rpc: -32002,
            message: "the gate has accepted this version, so it is not checked again".into(),
        });
    }
    Ok(proposal)
}

/// `waiting_on`, for whoever holds no connection.
pub fn waiting(ledger: &Ledger, candidate_id: &str) -> Result<Proposal> {
    ledger.read(|connection| waiting_on(connection, candidate_id))
}

/// The receipt on which the gate has accepted a version. `None` as long as it has not, and for a version that needed none.
pub fn accepted(ledger: &Ledger, candidate_id: &str) -> Result<Option<Value>> {
    ledger.read(|connection| {
        let word = latest_on(connection, candidate_id)?;
        if word.is_some_and(|word| word["decision"] == "accept") {
            newest_on(connection, candidate_id)
        } else {
            Ok(None)
        }
    })
}

/// Writes down a receipt about the version of a candidate.
pub fn note_in(ledger: &Ledger, tx: &Transaction<'_>, receipt: &Value) -> Result<()> {
    check_contract("ConformanceReceipt", receipt)?;
    let id = receipt["candidate_id"].as_str().unwrap_or_default();
    let candidate = waiting_on(tx, id)?.candidate;
    if receipt["candidate_sha256"] != candidate.candidate_sha256.as_str() {
        return Err(LedgerError::StaleBase);
    }
    let mark = digest(receipt);
    let now = ledger.now();
    tx.execute(
        "INSERT INTO conformance_receipts (candidate_id, receipt_json, receipt_sha256, checked_at) VALUES (?1, ?2, ?3, ?4)",
        params![id, canonical(receipt), mark, now],
    )?;
    tx.execute(
        "UPDATE evolution_candidates SET conformance_receipt_sha256 = ?2, updated_at = ?3 WHERE candidate_id = ?1",
        params![id, mark, now],
    )?;
    Ok(())
}

/// The newest receipt about a candidate. A damaged one is none, so that the kit can be started again: nothing else hangs on it.
pub fn newest_on(connection: &Connection, candidate_id: &str) -> Result<Option<Value>> {
    let found: std::result::Result<Option<(String, String)>, _> = connection
        .query_row(
            "SELECT receipt_json, receipt_sha256 FROM conformance_receipts WHERE candidate_id = ?1
             ORDER BY receipt_number DESC LIMIT 1",
            [candidate_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(unreadable);
    let read = found.and_then(|found| {
        let Some((text, mark)) = found else {
            return Ok(None);
        };
        let receipt = parse_stored(&text)?;
        // SQLite does not notice a wrong bit, and one of them could make a pass.
        let is_whole = digest(&receipt) == mark && receipt["candidate_id"] == candidate_id;
        Ok(is_whole.then_some(receipt))
    });
    match read {
        Err(error) if is_unreadable(&error) => Ok(None),
        read => read,
    }
}
