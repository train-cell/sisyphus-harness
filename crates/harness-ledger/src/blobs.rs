//! Blob rows: the index of content-addressed files kept under the store (plan Appendix A "Blobs" and the
//! storage limits). The ledger holds rows, references and per-project access; the bytes are in `harness-store`.
//!
//! Decision 0002, "Blobs and projects": the same content is one row, and every project that stored it has its
//! own access row. A read needs the caller's access row. Unknown content and content of another project give
//! the same `NotFound`, so nobody learns what another project stored. The longer retention class wins.

use crate::clock::{is_utc_text, utc_before};
use crate::codec::is_sha256_hex;
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;

/// Seconds an unreferenced blob is kept before it may be reclaimed: 14 days.
pub const GRACE_SECONDS: i64 = 14 * 24 * 60 * 60;

/// The owners that may reference a blob.
pub const OWNER_KINDS: [&str; 5] = ["run", "snapshot", "fork", "artifact", "evidence"];

/// The retention classes, shortest first. When content is stored again, the later class in this list wins.
pub const RETENTION_CLASSES: [&str; 4] = ["temporary", "session", "evidence", "permanent"];

/// One blob, as a caller of its project sees it. The first project that stored it is not part of the record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlobRecord {
    /// The digest.
    pub sha256: String,
    /// Its size in bytes.
    pub bytes: i64,
    /// How long it is kept.
    pub retention_class: String,
    /// When it was first added.
    pub created_at: String,
}

/// A blob as the ledger keeps it, for any caller who knows the digest: the row, and the project that stored it
/// first. Access is a different question (`has_access`); this answer does not grant it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoundBlob {
    /// The digest.
    pub sha256: String,
    /// The project that stored the content first.
    pub project_id: String,
    /// Its size in bytes.
    pub bytes: i64,
    /// How long it is kept.
    pub retention_class: String,
    /// When it was first added.
    pub created_at: String,
}

/// Finds a blob row by its digest, or nothing when no project has stored it. The row survives a restart.
pub fn find(ledger: &Ledger, sha256: &str) -> Result<Option<FoundBlob>> {
    if !is_sha256_hex(sha256) {
        return Err(LedgerError::ContractRule {
            path: "/sha256".into(),
            message: "a blob is named by its SHA-256".into(),
        });
    }
    ledger.read(|connection| {
        connection
            .query_row(
                "SELECT sha256, project_id, bytes, retention_class, created_at FROM blobs WHERE sha256 = ?1",
                params![sha256],
                |row| {
                    Ok(FoundBlob {
                        sha256: row.get(0)?,
                        project_id: row.get(1)?,
                        bytes: row.get(2)?,
                        retention_class: row.get(3)?,
                        created_at: row.get(4)?,
                    })
                },
            )
            .optional()
            .map_err(LedgerError::from)
    })
}

/// Stores content for a project. Storing the same digest again is a grant to this project, not a second file;
/// a longer retention class replaces a shorter one. The same digest with another size is refused.
pub fn put(
    ledger: &Ledger,
    sha256: &str,
    project_id: &str,
    bytes: i64,
    retention_class: &str,
) -> Result<BlobRecord> {
    ledger.write(|tx| put_in(ledger, tx, sha256, project_id, bytes, retention_class))
}

/// The change of `put`, inside a transaction that the caller holds: the row of the content and the record that names
/// it are then kept together or not at all.
pub fn put_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    sha256: &str,
    project_id: &str,
    bytes: i64,
    retention_class: &str,
) -> Result<BlobRecord> {
    check_inputs(sha256, project_id, bytes)?;
    rank(retention_class)?;
    let now = ledger.now();
    let existing: Option<(i64, String)> = tx
        .query_row(
            "SELECT bytes, retention_class FROM blobs WHERE sha256 = ?1",
            [sha256],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    match existing {
        Some((stored_bytes, stored_class)) => {
            if stored_bytes != bytes {
                return Err(LedgerError::ContractRule {
                    path: "/bytes".into(),
                    message: "the same digest has another size".into(),
                });
            }
            if rank(retention_class)? > rank(&stored_class)? {
                tx.execute(
                    "UPDATE blobs SET retention_class = ?2 WHERE sha256 = ?1",
                    params![sha256, retention_class],
                )?;
            }
        }
        None => {
            tx.execute(
                    "INSERT INTO blobs (sha256, project_id, bytes, retention_class, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![sha256, project_id, bytes, retention_class, now],
                )?;
        }
    }
    // Storing again renews this project's grace period.
    tx.execute(
        "INSERT INTO blob_access (sha256, project_id, stored_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(sha256, project_id) DO UPDATE SET stored_at = excluded.stored_at",
        params![sha256, project_id, now],
    )?;
    load(tx, sha256)
}

/// Reads a blob for a project. A project without an access row gets the same `NotFound` as for unknown content.
pub fn get(ledger: &Ledger, sha256: &str, project_id: &str) -> Result<BlobRecord> {
    ledger.read(|connection| {
        connection
            .query_row(
                "SELECT b.sha256, b.bytes, b.retention_class, b.created_at FROM blobs b
                 JOIN blob_access a ON a.sha256 = b.sha256
                 WHERE b.sha256 = ?1 AND a.project_id = ?2",
                params![sha256, project_id],
                record_row,
            )
            .optional()?
            .ok_or_else(not_found)
    })
}

/// True when a project has an access row for the content.
pub fn has_access(ledger: &Ledger, sha256: &str, project_id: &str) -> Result<bool> {
    ledger.read(|connection| access_exists(connection, sha256, project_id))
}

/// Lets another project read content that the granting project can read. The granting project must have
/// access itself; otherwise the answer is the same `NotFound` as for unknown content.
pub fn grant_access(
    ledger: &Ledger,
    sha256: &str,
    granting_project: &str,
    project_id: &str,
) -> Result<()> {
    check_project(project_id)?;
    ledger.write(|tx| {
        if !access_exists(tx, sha256, granting_project)? {
            return Err(not_found());
        }
        // A grant is not a store: the new row takes the time of the first store, so it extends nothing.
        tx.execute(
            "INSERT INTO blob_access (sha256, project_id, stored_at)
             SELECT sha256, ?2, created_at FROM blobs WHERE sha256 = ?1
             ON CONFLICT(sha256, project_id) DO NOTHING",
            params![sha256, project_id],
        )?;
        Ok(())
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

/// Keeps the content that a new record names, in the transaction that writes the record. A text names content when it
/// is a digest, or when it has evidence handles whose ID is a digest (`evidence://<sha256>`) anywhere in it. Content
/// that is not in the store has nothing to keep, so such a name is passed over: a record may name what was never stored.
pub(crate) fn refer<'a>(
    tx: &Transaction<'_>,
    owner_kind: &str,
    owner_id: &str,
    texts: impl IntoIterator<Item = &'a str>,
) -> Result<()> {
    let mut digests = BTreeSet::new();
    for text in texts {
        names_in(text, &mut digests);
    }
    keep(tx, owner_kind, owner_id, &digests)
}

/// `refer`, for every text of some JSON values.
pub(crate) fn refer_in<'a>(
    tx: &Transaction<'_>,
    owner_kind: &str,
    owner_id: &str,
    values: impl IntoIterator<Item = &'a Value>,
) -> Result<()> {
    let mut digests = BTreeSet::new();
    let mut open: Vec<&Value> = values.into_iter().collect();
    while let Some(value) = open.pop() {
        match value {
            Value::String(text) => names_in(text, &mut digests),
            Value::Array(items) => open.extend(items),
            Value::Object(members) => open.extend(members.values()),
            Value::Null | Value::Bool(_) | Value::Number(_) => {}
        }
    }
    keep(tx, owner_kind, owner_id, &digests)
}

/// The digests that a text names: itself, or the ID of each handle in it.
fn names_in<'a>(text: &'a str, digests: &mut BTreeSet<&'a str>) {
    if is_sha256_hex(text) {
        digests.insert(text);
        return;
    }
    for (at, scheme) in text.match_indices("evidence://") {
        if let Some(digest) = text.get(at + scheme.len()..at + scheme.len() + 64)
            && is_sha256_hex(digest)
        {
            digests.insert(digest);
        }
    }
}

fn keep(
    tx: &Transaction<'_>,
    owner_kind: &str,
    owner_id: &str,
    digests: &BTreeSet<&str>,
) -> Result<()> {
    for digest in digests {
        tx.execute(
            "INSERT INTO blob_refs (sha256, owner_kind, owner_id)
             SELECT sha256, ?2, ?3 FROM blobs WHERE sha256 = ?1 ON CONFLICT DO NOTHING",
            params![digest, owner_kind, owner_id],
        )?;
    }
    Ok(())
}

/// Removes every reference of an owner, before a record that changes names its content anew.
pub(crate) fn forget(tx: &Transaction<'_>, owner_kind: &str, owner_id: &str) -> Result<()> {
    tx.execute(
        "DELETE FROM blob_refs WHERE owner_kind = ?1 AND owner_id = ?2",
        params![owner_kind, owner_id],
    )?;
    Ok(())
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

/// The cutoff for `reclaim`: the instant that is the grace period before now.
#[must_use]
pub fn grace_cutoff(ledger: &Ledger) -> String {
    utc_before(ledger.now_ms(), GRACE_SECONDS)
}

/// Deletes the rows of blobs that no project has stored since `cutoff` (a UTC text, see `grace_cutoff`), with
/// their access rows in the same transaction. A blob is taken only when it has no reference, is neither `evidence`
/// (a person removes that) nor `permanent`, and no access row of it is at or after the cutoff. Returns the digests, so that the store can delete the files.
/// The store calls this while it holds its own lock, so that a store and a cleanup cannot interleave.
pub fn reclaim(ledger: &Ledger, cutoff: &str) -> Result<Vec<String>> {
    if !is_utc_text(cutoff) {
        return Err(LedgerError::ContractRule {
            path: "/cutoff".into(),
            message: "the cutoff is a UTC time".into(),
        });
    }
    // Nothing to take means nothing to write: a start or a daily pass with no garbage makes no commit, so the
    // ledger file is not touched. The write below asks the same question again, under its own lock.
    if candidates(ledger, cutoff)?.is_empty() {
        return Ok(Vec::new());
    }
    ledger.write_with(Space::Reserve, |tx| {
        let digests = candidates_on(tx, cutoff)?;
        for digest in &digests {
            // Access rows reference the blob, so they go first.
            tx.execute("DELETE FROM blob_access WHERE sha256 = ?1", [digest])?;
            tx.execute("DELETE FROM blobs WHERE sha256 = ?1", [digest])?;
        }
        Ok(digests)
    })
}

/// The digests that a cleanup may take at `cutoff`, read without a write.
fn candidates(ledger: &Ledger, cutoff: &str) -> Result<Vec<String>> {
    ledger.read(|connection| candidates_on(connection, cutoff))
}

fn candidates_on(connection: &rusqlite::Connection, cutoff: &str) -> Result<Vec<String>> {
    let mut statement = connection.prepare(
        "SELECT sha256 FROM blobs b WHERE b.retention_class NOT IN ('evidence', 'permanent')
           AND NOT EXISTS (SELECT 1 FROM blob_refs r WHERE r.sha256 = b.sha256)
           AND NOT EXISTS (SELECT 1 FROM blob_access a WHERE a.sha256 = b.sha256 AND a.stored_at >= ?1)
         ORDER BY sha256",
    )?;
    let digests = statement
        .query_map([cutoff], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(digests)
}

fn check_inputs(sha256: &str, project_id: &str, bytes: i64) -> Result<()> {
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
    check_project(project_id)
}

fn check_project(project_id: &str) -> Result<()> {
    if project_id.trim().is_empty() {
        return Err(LedgerError::ContractRule {
            path: "/project_id".into(),
            message: "content belongs to a project".into(),
        });
    }
    Ok(())
}

fn rank(class: &str) -> Result<usize> {
    RETENTION_CLASSES
        .iter()
        .position(|known| *known == class)
        .ok_or_else(|| LedgerError::ContractRule {
            path: "/retention_class".into(),
            message: "a retention class is temporary, session, evidence or permanent".into(),
        })
}

fn access_exists(
    connection: &rusqlite::Connection,
    sha256: &str,
    project_id: &str,
) -> Result<bool> {
    let count: i64 = connection.query_row(
        "SELECT count(*) FROM blob_access WHERE sha256 = ?1 AND project_id = ?2",
        params![sha256, project_id],
        |row| row.get(0),
    )?;
    Ok(count > 0)
}

fn not_found() -> LedgerError {
    LedgerError::NotFound("blob".into())
}

fn record_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<BlobRecord> {
    Ok(BlobRecord {
        sha256: row.get(0)?,
        bytes: row.get(1)?,
        retention_class: row.get(2)?,
        created_at: row.get(3)?,
    })
}

fn load(tx: &Transaction<'_>, sha256: &str) -> Result<BlobRecord> {
    tx.query_row(
        "SELECT sha256, bytes, retention_class, created_at FROM blobs WHERE sha256 = ?1",
        [sha256],
        record_row,
    )
    .optional()?
    .ok_or_else(not_found)
}
