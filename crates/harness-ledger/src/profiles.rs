//! Model profiles. A profile starts unverified; it becomes verified only with the run that verified it
//! (plan §8.1 and Appendix A "Model Profiles").

use crate::codec::{canonical, enum_of, parse_stored, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The states of a profile.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProfileStatus {
    /// Not yet proven.
    Unverified,
    /// Proven by a run.
    Verified,
    /// No longer used. Final.
    Retired,
}

/// One stored profile.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProfileRecord {
    /// The profile.
    pub profile_id: String,
    /// The model.
    pub model_id: String,
    /// The model version.
    pub model_version: String,
    /// Its status.
    pub status: ProfileStatus,
    /// Its settings.
    pub settings: Value,
    /// The run that verified it.
    pub evidence_run_id: Option<String>,
    /// When it last changed.
    pub updated_at: String,
}

/// Registers a profile as unverified. The same model version and profile cannot be registered twice.
pub fn register(
    ledger: &Ledger,
    profile_id: &str,
    model_id: &str,
    model_version: &str,
    settings: &Value,
) -> Result<ProfileRecord> {
    let now = ledger.now();
    ledger.write(|tx| {
        let taken = tx
            .query_row(
                "SELECT profile_id FROM model_profiles WHERE profile_id = ?1",
                [profile_id],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        if taken.is_some() {
            return Err(LedgerError::CommandConflict);
        }
        tx.execute(
            "INSERT INTO model_profiles (profile_id, model_id, model_version, status, settings_json, updated_at)
             VALUES (?1, ?2, ?3, 'unverified', ?4, ?5)",
            params![profile_id, model_id, model_version, canonical(settings), now],
        )?;
        load(tx, profile_id)
    })
}

/// Marks a profile verified. Verification needs the run that proved it.
pub fn verify(ledger: &Ledger, profile_id: &str, evidence_run_id: &str) -> Result<ProfileRecord> {
    if evidence_run_id.trim().is_empty() {
        return Err(LedgerError::ContractRule {
            path: "/evidence_run_id".into(),
            message: "a profile is verified by a run".into(),
        });
    }
    let now = ledger.now();
    ledger.write(|tx| {
        let current = load(tx, profile_id)?;
        if current.status == ProfileStatus::Retired {
            return Err(LedgerError::InvalidTransition {
                from: text_of(&current.status)?,
                to: "verified".into(),
            });
        }
        tx.execute(
            "UPDATE model_profiles SET status = 'verified', evidence_run_id = ?2, updated_at = ?3 WHERE profile_id = ?1",
            params![profile_id, evidence_run_id, now],
        )?;
        load(tx, profile_id)
    })
}

/// Retires a profile. Retiring is final.
pub fn retire(ledger: &Ledger, profile_id: &str) -> Result<ProfileRecord> {
    let now = ledger.now();
    ledger.write(|tx| {
        let current = load(tx, profile_id)?;
        if current.status == ProfileStatus::Retired {
            return Err(LedgerError::InvalidTransition {
                from: "retired".into(),
                to: "retired".into(),
            });
        }
        tx.execute(
            "UPDATE model_profiles SET status = 'retired', updated_at = ?2 WHERE profile_id = ?1",
            params![profile_id, now],
        )?;
        load(tx, profile_id)
    })
}

/// Reads one profile.
pub fn get(ledger: &Ledger, profile_id: &str) -> Result<ProfileRecord> {
    ledger.read(|connection| load_on(connection, profile_id))
}

fn load(tx: &rusqlite::Transaction<'_>, id: &str) -> Result<ProfileRecord> {
    load_on(tx, id)
}

fn load_on(connection: &rusqlite::Connection, id: &str) -> Result<ProfileRecord> {
    let row = connection
        .query_row(
            "SELECT profile_id, model_id, model_version, status, settings_json, evidence_run_id, updated_at
             FROM model_profiles WHERE profile_id = ?1",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, String>(6)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("profile {id}")))?;
    Ok(ProfileRecord {
        profile_id: row.0,
        model_id: row.1,
        model_version: row.2,
        status: enum_of(&row.3)?,
        settings: parse_stored(&row.4)?,
        evidence_run_id: row.5,
        updated_at: row.6,
    })
}
