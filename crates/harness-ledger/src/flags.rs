//! Feature flags. The record is the contract type `FeatureFlag`: a value and a default, each a switch, a number or a
//! text. Every flag is off unless its value says on. Claiming a proven benefit needs the run that proved it (plan
//! Appendix A "Model Profiles & Feature Flags").
//!
//! `updated_at` is the revision of a flag: every change gives it a later time than the one before, so a base read
//! earlier is stale after any change (decision 0002, "Repeats").

use crate::clock::revision_after;
use crate::codec::{canonical, fitting, parse_stored};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The wildcard model: a flag row for every model.
pub const ANY_MODEL: &str = "*";

/// Whether only the owner may turn this flag on or off. It gives away a right of the owner (`trust.`), records what is on the screen
/// (`record.`) or lets other programs in (`gateway.`), so the harness never changes it by itself, whatever it has measured (plan §6.2,
/// §11.4, H9).
#[must_use]
pub fn is_owners(flag_id: &str) -> bool {
    ["trust.", "record.", "gateway."]
        .iter()
        .any(|group| flag_id.starts_with(group))
}

/// One stored flag, as the contract `FeatureFlag` has it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FlagRecord {
    /// The flag.
    pub flag_id: String,
    /// The model, or `*` for every model.
    pub model_id: String,
    /// The value, a `FlagValue`.
    pub value: Value,
    /// The default, a `FlagValue`.
    pub default_value: Value,
    /// Whether a run proved that the flag helps.
    pub proven_benefit: bool,
    /// The run that proved it. Required with `proven_benefit`.
    pub evidence_run_id: Option<String>,
    /// How often the flag fired in the last 30 days.
    pub times_fired_30d: i64,
    /// When it last changed. This is its revision.
    pub updated_at: String,
}

/// A flag to set: the client's members of the contract, and the revision it saw, when it names one.
#[derive(Debug, Clone, PartialEq)]
pub struct FlagSetting {
    /// The flag.
    pub flag_id: String,
    /// The model, or `*` for every model.
    pub model_id: String,
    /// The value, a `FlagValue`.
    pub value: Value,
    /// The default, a `FlagValue`.
    pub default_value: Value,
    /// Whether a run proved that the flag helps.
    pub proven_benefit: bool,
    /// The run that proved it. Required with `proven_benefit`.
    pub evidence_run_id: Option<String>,
    /// The `updated_at` the caller read. A different revision now is `ERR_STALE_BASE`.
    pub expected: Option<String>,
}

/// Sets a flag for a model and returns the stored record. A proven benefit without evidence is refused.
pub fn set(ledger: &Ledger, setting: &FlagSetting) -> Result<FlagRecord> {
    ledger.write(|tx| set_in(ledger, tx, setting))
}

/// The change of `set`, inside a transaction that the caller holds (decision 0002, "Repeats").
pub fn set_in(ledger: &Ledger, tx: &Transaction<'_>, setting: &FlagSetting) -> Result<FlagRecord> {
    if setting.proven_benefit && setting.evidence_run_id.is_none() {
        return Err(LedgerError::ContractRule {
            path: "/evidence_run_id".into(),
            message: "a proven benefit names the run that proved it".into(),
        });
    }
    let current = load_optional(tx, &setting.flag_id, &setting.model_id)?;
    // A caller that read a revision read a record: one that is gone, or was never there, is stale too.
    let revision_now = current.as_ref().map(|record| record.updated_at.as_str());
    if setting.expected.is_some() && setting.expected.as_deref() != revision_now {
        return Err(LedgerError::StaleBase);
    }
    let revision = revision_after(
        current.as_ref().map(|record| record.updated_at.as_str()),
        ledger.now_ms(),
    );
    tx.execute(
        "INSERT INTO feature_flags (flag_id, model_id, value_json, default_value_json, proven_benefit, evidence_run_id, times_fired_30d, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)
         ON CONFLICT(flag_id, model_id) DO UPDATE SET value_json = excluded.value_json,
             default_value_json = excluded.default_value_json, proven_benefit = excluded.proven_benefit,
             evidence_run_id = excluded.evidence_run_id, updated_at = excluded.updated_at",
        params![
            setting.flag_id,
            setting.model_id,
            canonical(&setting.value),
            canonical(&setting.default_value),
            i64::from(setting.proven_benefit),
            setting.evidence_run_id,
            revision
        ],
    )?;
    fitting(
        "FeatureFlag",
        load(tx, &setting.flag_id, &setting.model_id)?,
    )
}

/// Reads the row that applies to one model: its own row, or else the row for every model. The record names the model
/// of the row it returns.
pub fn get(ledger: &Ledger, flag_id: &str, model_id: &str) -> Result<FlagRecord> {
    ledger.read(|connection| {
        let model: String = connection
            .query_row(
                "SELECT model_id FROM feature_flags WHERE flag_id = ?1 AND model_id IN (?2, ?3)
                 ORDER BY model_id = ?2 DESC LIMIT 1",
                params![flag_id, model_id, ANY_MODEL],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| LedgerError::NotFound(format!("flag {flag_id} for {model_id}")))?;
        load_on(connection, flag_id, &model)
    })
}

/// Whether a flag is on for a model. The model's own row wins over `*`; with no row the flag is off. A flag is on
/// when its value is the switch `on`.
pub fn enabled(ledger: &Ledger, flag_id: &str, model_id: &str) -> Result<bool> {
    ledger.read(|connection| {
        let value: Option<String> = connection
            .query_row(
                "SELECT value_json FROM feature_flags WHERE flag_id = ?1 AND model_id IN (?2, ?3)
                 ORDER BY model_id = ?2 DESC LIMIT 1",
                params![flag_id, model_id, ANY_MODEL],
                |row| row.get(0),
            )
            .optional()?;
        let Some(text) = value else {
            return Ok(false);
        };
        let value = parse_stored(&text)?;
        Ok(value.get("kind").and_then(Value::as_str) == Some("switch")
            && value.get("value").and_then(Value::as_bool) == Some(true))
    })
}

/// Counts one use of a flag on a model, for the 30-day figure.
pub fn record_fire(ledger: &Ledger, flag_id: &str, model_id: &str) -> Result<()> {
    ledger.write(|tx| {
        tx.execute(
            "UPDATE feature_flags SET times_fired_30d = times_fired_30d + 1 WHERE flag_id = ?1 AND model_id = ?2",
            params![flag_id, model_id],
        )?;
        Ok(())
    })
}

/// The times a flag fired on a model.
pub fn times_fired(ledger: &Ledger, flag_id: &str, model_id: &str) -> Result<i64> {
    ledger.read(|connection| {
        Ok(connection
            .query_row(
                "SELECT times_fired_30d FROM feature_flags WHERE flag_id = ?1 AND model_id = ?2",
                params![flag_id, model_id],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or(0))
    })
}

fn load(tx: &Transaction<'_>, flag_id: &str, model_id: &str) -> Result<FlagRecord> {
    load_on(tx, flag_id, model_id)
}

fn load_optional(
    tx: &Transaction<'_>,
    flag_id: &str,
    model_id: &str,
) -> Result<Option<FlagRecord>> {
    match load_on(tx, flag_id, model_id) {
        Ok(record) => Ok(Some(record)),
        Err(LedgerError::NotFound(_)) => Ok(None),
        Err(error) => Err(error),
    }
}

fn load_on(connection: &Connection, flag_id: &str, model_id: &str) -> Result<FlagRecord> {
    let row = connection
        .query_row(
            "SELECT flag_id, model_id, value_json, default_value_json, proven_benefit, evidence_run_id, times_fired_30d, updated_at
             FROM feature_flags WHERE flag_id = ?1 AND model_id = ?2",
            params![flag_id, model_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, String>(7)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("flag {flag_id} for {model_id}")))?;
    Ok(FlagRecord {
        flag_id: row.0,
        model_id: row.1,
        value: parse_stored(&row.2)?,
        default_value: parse_stored(&row.3)?,
        proven_benefit: row.4 == 1,
        evidence_run_id: row.5,
        times_fired_30d: row.6,
        updated_at: row.7,
    })
}
