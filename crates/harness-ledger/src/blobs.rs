//! Blob rows: the index of content-addressed files kept under the store (plan Appendix A "Blobs" and the
//! storage limits). The ledger holds rows and references; the bytes are in `harness-store`. Every lookup by
//! digest checks the project, and a blob with no references is reclaimed only after a grace period.

use crate::clock::{is_utc_text, utc_before};
use crate::codec::is_sha256_hex;
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

/// Seconds an unreferenced blob is kept before it may be reclaimed: 14 days.
pub const GRACE_SECONDS: i64 = 14 * 24 * 60 * 60;

/// The owners that may reference a blob.
pub const OWNER_KINDS: [&str; 5] = ["run", "snapshot", "fork", "artifact", "evidence"];

/// One blob row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlobRecord {
    /// The digest.
    pub sha256: String,
    /// The project it belongs to. Checked on every read.
    pub project_id: Option<String>,
    /// Its size in bytes.
    pub bytes: i64,
    /// How long it is kept.
    pub retention_class: String,
    /// When it was added.
    pub created_at: String,
}

/// Adds a blob row. The same digest in the same project returns the row; another project is refused.
pub fn put(ledger: &Ledger, sha256: &str, project_id: Option<&str>, bytes: i64, retention_class: &str) -> Result<BlobRecord> {
    if !is_sha256_hex(sha256) {
        return Err(LedgerError::ContractRule {
            path: "/sha256".into(),
            message: "a blob is named by its SHA-256".into(),
        });
    }
    if bytes < 0 {
        return Err(LedgerError::ContractRule {
            path: "/bytes".into(),
            message: "a blob has zero or more bytes".into(),
        });
    }
    let now = ledger.now();
    ledger.write(|tx| {
        let existing = tx
            .query_row(
                "SELECT project_id FROM blobs WHERE sha256 = ?1",
                [sha256],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?;
        if let Some(owner) = existing {
            return if owner.as_deref() == project_id {
                load(tx, sha256)
            } else {
                Err(LedgerError::NotFound(format!("blob {sha256}")))
            };
        }
        tx.execute(
            "INSERT INTO blobs (sha256, project_id, bytes, retention_class, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![sha256, project_id, bytes, retention_class, now],
        )?;
        load(tx, sha256)
    })
}

/// Looks a blob up by digest. A caller from another project gets `NotFound`, which does not confirm that the
/// blob exists.
pub fn get(ledger: &Ledger, sha256: &str, project_id: Option<&str>) -> Result<BlobRecord> {
    ledger.read(|connection| {
        let row = load_on(connection, sha256)?;
        if row.project_id.as_deref() == project_id {
            Ok(row)
        } else {
            Err(LedgerError::NotFound(format!("blob {sha256}")))
        }
    })
}

/// Adds a reference from an owner. The blob must exist.
pub fn add_ref(ledger: &Ledger, sha256: &str, owner_kind: &str, owner_id: &str) -> Result<()> {
    if !OWNER_KINDS.contains(&owner_kind) {
        return Err(LedgerError::ContractRule {
            path: "/owner_kind".into(),
            message: "the owner is run, snapshot, fork, artifact or evidence".into(),
        });
    }
    ledger.write(|tx| {
        load(tx, sha256)?;
        tx.execute(
            "INSERT INTO blob_refs (sha256, owner_kind, owner_id) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING",
            params![sha256, owner_kind, owner_id],
        )?;
        Ok(())
    })
}

/// Removes a reference. Returns how many references remain for the blob.
pub fn remove_ref(ledger: &Ledger, sha256: &str, owner_kind: &str, owner_id: &str) -> Result<i64> {
    ledger.write(|tx| {
        tx.execute(
            "DELETE FROM blob_refs WHERE sha256 = ?1 AND owner_kind = ?2 AND owner_id = ?3",
            params![sha256, owner_kind, owner_id],
        )?;
        Ok(tx.query_row(
            "SELECT count(*) FROM blob_refs WHERE sha256 = ?1",
            [sha256],
            |row| row.get(0),
        )?)
    })
}

/// Deletes the rows of unreferenced blobs that are older than the grace period. Returns their digests, so
/// that the store can delete the files. A blob that a fork or snapshot still references is kept.
pub fn reclaim(ledger: &Ledger, grace_seconds: i64) -> Result<Vec<String>> {
    let cutoff = utc_before(ledger.now_ms(), grace_seconds);
    if !is_utc_text(&cutoff) {
        return Err(LedgerError::Internal("the cutoff is not a UTC time".into()));
    }
    ledger.write(|tx| {
        let digests: Vec<String> = {
            let mut statement = tx.prepare(
                "SELECT sha256 FROM blobs b WHERE b.created_at < ?1
                   AND NOT EXISTS (SELECT 1 FROM blob_refs r WHERE r.sha256 = b.sha256)
                 ORDER BY sha256",
            )?;
            statement
                .query_map([&cutoff], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?
        };
        for digest in &digests {
            tx.execute("DELETE FROM blobs WHERE sha256 = ?1", [digest])?;
        }
        Ok(digests)
    })
}

fn load(tx: &rusqlite::Transaction<'_>, sha256: &str) -> Result<BlobRecord> {
    load_on(tx, sha256)
}

fn load_on(connection: &rusqlite::Connection, sha256: &str) -> Result<BlobRecord> {
    connection
        .query_row(
            "SELECT sha256, project_id, bytes, retention_class, created_at FROM blobs WHERE sha256 = ?1",
            [sha256],
            |row| {
                Ok(BlobRecord {
                    sha256: row.get(0)?,
                    project_id: row.get(1)?,
                    bytes: row.get(2)?,
                    retention_class: row.get(3)?,
                    created_at: row.get(4)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("blob {sha256}")))
}
