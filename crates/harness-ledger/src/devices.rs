//! Paired home-LAN devices. The ledger stores only the SHA-256 of a bearer token, never the token itself
//! (plan Appendix A "Paired Home-LAN Devices").

use crate::codec::is_sha256_hex;
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use crate::migrate::sha256_hex;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

/// One paired device, without its token.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeviceRecord {
    /// The device.
    pub device_id: String,
    /// Its name, as the person gave it.
    pub device_name: String,
    /// The hash of its bearer token.
    pub token_sha256: String,
    /// When it was paired.
    pub paired_at_utc: String,
    /// When it was last seen.
    pub last_seen_utc: Option<String>,
    /// When it was revoked. A revoked device is refused.
    pub revoked_at_utc: Option<String>,
}

/// Pairs a device with the hash of its token. The token itself is never passed to the ledger.
pub fn pair(
    ledger: &Ledger,
    device_id: &str,
    device_name: &str,
    token_sha256: &str,
) -> Result<DeviceRecord> {
    if !is_sha256_hex(token_sha256) {
        return Err(LedgerError::ContractRule {
            path: "/token_sha256".into(),
            message: "a token is stored as its 64-character SHA-256 hash".into(),
        });
    }
    let now = ledger.now();
    ledger.write(|tx| {
        let taken: i64 = tx.query_row(
            "SELECT count(*) FROM paired_devices WHERE device_id = ?1 OR token_sha256 = ?2",
            params![device_id, token_sha256],
            |row| row.get(0),
        )?;
        if taken > 0 {
            return Err(LedgerError::CommandConflict);
        }
        tx.execute(
            "INSERT INTO paired_devices (device_id, device_name, token_sha256, paired_at_utc)
             VALUES (?1, ?2, ?3, ?4)",
            params![device_id, device_name, token_sha256, now],
        )?;
        load(tx, device_id)
    })
}

/// Checks a presented token. It is hashed here and compared with the stored hash; a revoked or unknown
/// device is `NotFound`, which does not say which of the two it was.
pub fn verify(ledger: &Ledger, token: &str) -> Result<DeviceRecord> {
    let device = by_hash(ledger, &sha256_hex(token))?;
    device.ok_or_else(|| LedgerError::NotFound("device".into()))
}

/// The device with this hash of a token, unless it was revoked. It counts as seen now.
pub fn by_hash(ledger: &Ledger, token_sha256: &str) -> Result<Option<DeviceRecord>> {
    let now = ledger.now();
    // Whoever tries wrong tokens causes no write.
    let is_known: bool = ledger.read(|connection| {
        Ok(connection.query_row(
            "SELECT EXISTS (SELECT 1 FROM paired_devices WHERE token_sha256 = ?1 AND revoked_at_utc IS NULL)",
            [token_sha256],
            |row| row.get(0),
        )?)
    })?;
    if !is_known {
        return Ok(None);
    }
    ledger.write_with(Space::Reserve, |tx| {
        let id: Option<String> = tx
            .query_row(
                "UPDATE paired_devices SET last_seen_utc = ?2
                 WHERE token_sha256 = ?1 AND revoked_at_utc IS NULL RETURNING device_id",
                params![token_sha256, now],
                |row| row.get(0),
            )
            .optional()?;
        id.map(|id| load(tx, &id)).transpose()
    })
}

/// Revokes a device. Revoking twice is refused, so a repeated request is visible.
pub fn revoke(ledger: &Ledger, device_id: &str) -> Result<DeviceRecord> {
    let now = ledger.now();
    // Taking a right away must work on a full disk too.
    ledger.write_with(Space::Reserve, |tx| {
        let current = load(tx, device_id)?;
        if current.revoked_at_utc.is_some() {
            return Err(LedgerError::InvalidTransition {
                from: "revoked".into(),
                to: "revoked".into(),
            });
        }
        tx.execute(
            "UPDATE paired_devices SET revoked_at_utc = ?2 WHERE device_id = ?1",
            params![device_id, now],
        )?;
        load(tx, device_id)
    })
}

/// Reads one device.
pub fn get(ledger: &Ledger, device_id: &str) -> Result<DeviceRecord> {
    ledger.read(|connection| load_on(connection, device_id))
}

fn load(tx: &rusqlite::Transaction<'_>, id: &str) -> Result<DeviceRecord> {
    load_on(tx, id)
}

fn load_on(connection: &rusqlite::Connection, id: &str) -> Result<DeviceRecord> {
    connection
        .query_row(
            "SELECT device_id, device_name, token_sha256, paired_at_utc, last_seen_utc, revoked_at_utc
             FROM paired_devices WHERE device_id = ?1",
            [id],
            |row| {
                Ok(DeviceRecord {
                    device_id: row.get(0)?,
                    device_name: row.get(1)?,
                    token_sha256: row.get(2)?,
                    paired_at_utc: row.get(3)?,
                    last_seen_utc: row.get(4)?,
                    revoked_at_utc: row.get(5)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("device {id}")))
}
