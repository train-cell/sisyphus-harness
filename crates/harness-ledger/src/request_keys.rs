//! The first answer of a write whose repeat rule is a same key (decision 0002, "Repeats"). The kernel decides
//! whether a call is a repeat; this module keeps the answers, one per method and key, in the ledger.

use crate::error::Result;
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, params};

/// The stored first answer of one key of one method.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stored {
    /// The digest of the request that was answered.
    pub request_sha256: String,
    /// The answer, as JSON text.
    pub answer_json: String,
}

/// The stored answer for `key` of `method`, if a call with that key was answered.
pub fn lookup(ledger: &Ledger, method: &str, key: &str) -> Result<Option<Stored>> {
    ledger.read(|connection| {
        let stored = connection
            .query_row(
                "SELECT request_sha256, answer_json FROM request_keys WHERE method = ?1 AND request_key = ?2",
                params![method, key],
                |row| {
                    Ok(Stored {
                        request_sha256: row.get(0)?,
                        answer_json: row.get(1)?,
                    })
                },
            )
            .optional()?;
        Ok(stored)
    })
}

/// Keeps the first answer of `key` of `method`. A key that is already stored keeps its first answer.
pub fn store(
    ledger: &Ledger,
    method: &str,
    key: &str,
    request_sha256: &str,
    answer_json: &str,
) -> Result<()> {
    let now = ledger.now();
    ledger.write(|tx| {
        tx.execute(
            "INSERT OR IGNORE INTO request_keys (method, request_key, request_sha256, answer_json, recorded_utc)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![method, key, request_sha256, answer_json, now],
        )?;
        Ok(())
    })
}
