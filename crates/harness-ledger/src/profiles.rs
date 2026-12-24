//! Model profiles. A profile starts unverified; it becomes verified only with the run that verified it
//! (plan §8.1 and Appendix A "Model Profiles"). The record is the contract type `ModelProfile`.
//!
//! `updated_at` is the revision of a profile: every change gives it a later time than the one before, so a base
//! read earlier is stale after any change (decision 0002, "Repeats").

use crate::clock::revision_after;
use crate::codec::{canonical, enum_of, fitting, parse_stored, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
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

/// One stored profile, as the contract `ModelProfile` has it.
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
    /// Its settings, which are the contract `ProfileSettings`.
    pub settings: Value,
    /// The run that verified it.
    pub evidence_run_id: Option<String>,
    /// When it last changed. This is its revision.
    pub updated_at: String,
}

/// A profile to stage: the client's members of the contract, and the revision it saw, when it names one.
#[derive(Debug, Clone, PartialEq)]
pub struct Staging {
    /// The profile.
    pub profile_id: String,
    /// The model.
    pub model_id: String,
    /// The model version.
    pub model_version: String,
    /// The settings, a `ProfileSettings`.
    pub settings: Value,
    /// The `updated_at` the caller read. A different revision now is `ERR_STALE_BASE`.
    pub expected: Option<String>,
}

/// Stages a profile as unverified, with its settings. A retired profile cannot be staged again.
pub fn stage(ledger: &Ledger, staging: &Staging) -> Result<ProfileRecord> {
    ledger.write(|tx| stage_in(ledger, tx, staging))
}

/// The change of `stage`, inside a transaction that the caller holds (decision 0002, "Repeats").
pub fn stage_in(ledger: &Ledger, tx: &Transaction<'_>, staging: &Staging) -> Result<ProfileRecord> {
    let current = load_optional(tx, &staging.profile_id)?;
    if let Some(current) = &current
        && current.status == ProfileStatus::Retired
    {
        return Err(LedgerError::InvalidTransition {
            from: "retired".into(),
            to: "unverified".into(),
        });
    }
    // A caller that read a revision read a record: one that is gone, or was never there, is stale too.
    let revision_now = current.as_ref().map(|record| record.updated_at.as_str());
    if staging.expected.is_some() && staging.expected.as_deref() != revision_now {
        return Err(LedgerError::StaleBase);
    }
    let revision = revision_after(
        current.as_ref().map(|record| record.updated_at.as_str()),
        ledger.now_ms(),
    );
    let settings = canonical(&staging.settings);
    tx.execute(
        "INSERT INTO model_profiles (profile_id, model_id, model_version, status, settings_json, evidence_run_id, updated_at)
         VALUES (?1, ?2, ?3, 'unverified', ?4, NULL, ?5)
         ON CONFLICT(profile_id) DO UPDATE SET model_id = excluded.model_id,
             model_version = excluded.model_version, status = 'unverified',
             settings_json = excluded.settings_json, evidence_run_id = NULL, updated_at = excluded.updated_at",
        params![
            staging.profile_id,
            staging.model_id,
            staging.model_version,
            settings,
            revision
        ],
    )?;
    fitting("ModelProfile", load(tx, &staging.profile_id)?)
}

/// Marks a profile verified. Verification needs the run that proved it.
pub fn verify(ledger: &Ledger, profile_id: &str, evidence_run_id: &str) -> Result<ProfileRecord> {
    ledger.write(|tx| verify_in(ledger, tx, profile_id, evidence_run_id))
}

/// The change of `verify`, inside a transaction that the caller holds.
pub fn verify_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    profile_id: &str,
    evidence_run_id: &str,
) -> Result<ProfileRecord> {
    if evidence_run_id.trim().is_empty() {
        return Err(LedgerError::ContractRule {
            path: "/evidence_run_id".into(),
            message: "a profile is verified by a run".into(),
        });
    }
    let current = load(tx, profile_id)?;
    if current.status == ProfileStatus::Retired {
        return Err(LedgerError::InvalidTransition {
            from: text_of(&current.status)?,
            to: "verified".into(),
        });
    }
    let revision = revision_after(Some(&current.updated_at), ledger.now_ms());
    tx.execute(
        "UPDATE model_profiles SET status = 'verified', evidence_run_id = ?2, updated_at = ?3 WHERE profile_id = ?1",
        params![profile_id, evidence_run_id, revision],
    )?;
    fitting("ModelProfile", load(tx, profile_id)?)
}

/// Retires a profile. Retiring is final.
pub fn retire(ledger: &Ledger, profile_id: &str) -> Result<ProfileRecord> {
    ledger.write(|tx| retire_in(ledger, tx, profile_id))
}

/// The change of `retire`, inside a transaction that the caller holds.
pub fn retire_in(ledger: &Ledger, tx: &Transaction<'_>, profile_id: &str) -> Result<ProfileRecord> {
    let current = load(tx, profile_id)?;
    if current.status == ProfileStatus::Retired {
        return Err(LedgerError::InvalidTransition {
            from: "retired".into(),
            to: "retired".into(),
        });
    }
    let revision = revision_after(Some(&current.updated_at), ledger.now_ms());
    tx.execute(
        "UPDATE model_profiles SET status = 'retired', updated_at = ?2 WHERE profile_id = ?1",
        params![profile_id, revision],
    )?;
    fitting("ModelProfile", load(tx, profile_id)?)
}

/// Reads one profile.
pub fn get(ledger: &Ledger, profile_id: &str) -> Result<ProfileRecord> {
    ledger.read(|connection| load_on(connection, profile_id))
}

/// `get`, in a transaction that the caller holds.
pub fn get_in(tx: &Transaction<'_>, profile_id: &str) -> Result<ProfileRecord> {
    load(tx, profile_id)
}

fn load(tx: &Transaction<'_>, id: &str) -> Result<ProfileRecord> {
    load_on(tx, id)
}

fn load_optional(tx: &Transaction<'_>, id: &str) -> Result<Option<ProfileRecord>> {
    match load_on(tx, id) {
        Ok(record) => Ok(Some(record)),
        Err(LedgerError::NotFound(_)) => Ok(None),
        Err(error) => Err(error),
    }
}

fn load_on(connection: &Connection, id: &str) -> Result<ProfileRecord> {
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
