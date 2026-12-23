//! Feature flags. Every flag is off unless a row turns it on. Claiming a proven benefit needs the run that
//! proved it (plan Appendix A "Model Profiles & Feature Flags").

use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

/// The wildcard model: a flag row for every model.
pub const ANY_MODEL: &str = "*";

/// A flag row to set.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FlagSetting {
    /// The flag.
    pub flag_id: String,
    /// The model, or `*` for every model.
    pub model_id: String,
    /// Whether it is on.
    pub enabled: bool,
    /// Whether a run proved it helps.
    pub proven_benefit: bool,
    /// The run that proved it. Required with `proven_benefit`.
    pub evidence_run_id: Option<String>,
}

/// Sets a flag for a model. A proven benefit without evidence is refused.
pub fn set(ledger: &Ledger, setting: &FlagSetting) -> Result<()> {
    if setting.proven_benefit && setting.evidence_run_id.is_none() {
        return Err(LedgerError::ContractRule {
            path: "/evidence_run_id".into(),
            message: "a proven benefit names the run that proved it".into(),
        });
    }
    let now = ledger.now();
    ledger.write(|tx| {
        tx.execute(
            "INSERT INTO feature_flags (flag_id, model_id, value_json, proven_benefit, evidence_run_id, times_fired_30d, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)
             ON CONFLICT(flag_id, model_id) DO UPDATE SET value_json = excluded.value_json,
                 proven_benefit = excluded.proven_benefit, evidence_run_id = excluded.evidence_run_id,
                 updated_at = excluded.updated_at",
            params![
                setting.flag_id,
                setting.model_id,
                if setting.enabled { "true" } else { "false" },
                i64::from(setting.proven_benefit),
                setting.evidence_run_id,
                now
            ],
        )?;
        Ok(())
    })
}

/// Whether a flag is on for a model. The model's own row wins over `*`; with no row the flag is off.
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
        Ok(value.as_deref() == Some("true"))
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
