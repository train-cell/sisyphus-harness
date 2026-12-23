//! Organ metrics: how much each plugin or part is used, what it costs, and whether it is still needed. A
//! pinned organ is never archived or disabled by homeostasis (plan §12 and §10.6).

use crate::clock::utc_input;
use crate::codec::{enum_of, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

/// The states of an organ.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OrganState {
    /// In use.
    Active,
    /// Rarely used.
    Lazy,
    /// Not used for a long time.
    Stale,
    /// Kept but not loaded.
    Archived,
    /// Turned off.
    Disabled,
}

/// The metrics of one organ.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OrganMetrics {
    /// The organ.
    pub organ_id: String,
    /// Its kind.
    pub organ_kind: String,
    /// Where it came from.
    pub provenance: String,
    /// Its state.
    pub state: OrganState,
    /// Pinned organs are kept.
    pub pinned: bool,
    /// Invocations in 30 days.
    pub invocations_30d: i64,
    /// Errors in 30 days.
    pub errors_30d: i64,
    /// Average prompt tokens.
    pub avg_prompt_tokens: i64,
    /// Average wall time.
    pub avg_wall_ms: i64,
    /// When it was last used.
    pub last_used_utc: Option<String>,
    /// The digest of what is installed.
    pub installed_sha256: String,
}

/// Creates or updates the metrics of an organ.
pub fn upsert(ledger: &Ledger, metrics: &OrganMetrics) -> Result<()> {
    let last_used_utc = metrics
        .last_used_utc
        .as_deref()
        .map(|time| utc_input("/last_used_utc", time))
        .transpose()?;
    ledger.write(|tx| {
        tx.execute(
            "INSERT INTO organ_metrics (organ_id, organ_kind, provenance, state, pinned, invocations_30d, errors_30d,
                 avg_prompt_tokens, avg_wall_ms, last_used_utc, installed_sha256)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(organ_id) DO UPDATE SET organ_kind = excluded.organ_kind, provenance = excluded.provenance,
                 state = excluded.state, pinned = excluded.pinned, invocations_30d = excluded.invocations_30d,
                 errors_30d = excluded.errors_30d, avg_prompt_tokens = excluded.avg_prompt_tokens,
                 avg_wall_ms = excluded.avg_wall_ms, last_used_utc = excluded.last_used_utc,
                 installed_sha256 = excluded.installed_sha256",
            params![
                metrics.organ_id,
                metrics.organ_kind,
                metrics.provenance,
                text_of(&metrics.state)?,
                i64::from(metrics.pinned),
                metrics.invocations_30d,
                metrics.errors_30d,
                metrics.avg_prompt_tokens,
                metrics.avg_wall_ms,
                last_used_utc,
                metrics.installed_sha256
            ],
        )?;
        Ok(())
    })
}

/// Moves an organ to a new state. A pinned organ cannot be archived or disabled.
pub fn set_state(ledger: &Ledger, organ_id: &str, to: OrganState) -> Result<OrganMetrics> {
    ledger.write(|tx| {
        let current = load(tx, organ_id)?;
        if current.pinned && matches!(to, OrganState::Archived | OrganState::Disabled) {
            return Err(LedgerError::ContractRule {
                path: "/state".into(),
                message: "a pinned organ is kept".into(),
            });
        }
        tx.execute(
            "UPDATE organ_metrics SET state = ?2 WHERE organ_id = ?1",
            params![organ_id, text_of(&to)?],
        )?;
        load(tx, organ_id)
    })
}

/// Reads the metrics of one organ.
pub fn get(ledger: &Ledger, organ_id: &str) -> Result<OrganMetrics> {
    ledger.read(|connection| load_on(connection, organ_id))
}

fn load(tx: &rusqlite::Transaction<'_>, id: &str) -> Result<OrganMetrics> {
    load_on(tx, id)
}

fn load_on(connection: &rusqlite::Connection, id: &str) -> Result<OrganMetrics> {
    let row = connection
        .query_row(
            "SELECT organ_id, organ_kind, provenance, state, pinned, invocations_30d, errors_30d, avg_prompt_tokens,
                    avg_wall_ms, last_used_utc, installed_sha256
             FROM organ_metrics WHERE organ_id = ?1",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, i64>(7)?,
                    row.get::<_, i64>(8)?,
                    row.get::<_, Option<String>>(9)?,
                    row.get::<_, String>(10)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("organ {id}")))?;
    Ok(OrganMetrics {
        organ_id: row.0,
        organ_kind: row.1,
        provenance: row.2,
        state: enum_of(&row.3)?,
        pinned: row.4 == 1,
        invocations_30d: row.5,
        errors_30d: row.6,
        avg_prompt_tokens: row.7,
        avg_wall_ms: row.8,
        last_used_utc: row.9,
        installed_sha256: row.10,
    })
}
