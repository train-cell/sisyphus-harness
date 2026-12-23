//! Economics of a candidate: what its trial cost, what it is expected to save and what it actually saved over
//! 30 days. Promotion needs either an exempt reason (safety or correctness) or measured savings that cover the
//! trial cost (plan §10.5).

use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

/// The reasons that exempt a change from the savings test.
pub const EXEMPT_REASONS: [&str; 2] = ["safety", "correctness"];

/// The economics of one candidate.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Economics {
    /// The candidate.
    pub candidate_id: String,
    /// The cost of the trial, in US dollars.
    pub trial_cost_usd: f64,
    /// The expected saving over 30 days.
    pub expected_saving_30d_usd: Option<f64>,
    /// The measured saving over 30 days.
    pub measured_saving_30d_usd: Option<f64>,
    /// The exempt reason, if any.
    pub exempt_reason: Option<String>,
}

/// Sets the economics of a candidate. A reason outside the exempt list is refused.
pub fn set(ledger: &Ledger, input: &Economics) -> Result<()> {
    if let Some(reason) = &input.exempt_reason
        && !EXEMPT_REASONS.contains(&reason.as_str())
    {
        return Err(LedgerError::ContractRule {
            path: "/exempt_reason".into(),
            message: "an exemption is safety or correctness".into(),
        });
    }
    if input.trial_cost_usd < 0.0 {
        return Err(LedgerError::ContractRule {
            path: "/trial_cost_usd".into(),
            message: "a trial cost is zero or more".into(),
        });
    }
    ledger.write(|tx| {
        let exists: Option<String> = tx
            .query_row(
                "SELECT candidate_id FROM evolution_candidates WHERE candidate_id = ?1",
                [&input.candidate_id],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(LedgerError::NotFound(format!(
                "candidate {}",
                input.candidate_id
            )));
        }
        tx.execute(
            "INSERT INTO evolution_economics (candidate_id, trial_cost_usd, expected_saving_30d_usd,
                 measured_saving_30d_usd, exempt_reason)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(candidate_id) DO UPDATE SET trial_cost_usd = excluded.trial_cost_usd,
                 expected_saving_30d_usd = excluded.expected_saving_30d_usd,
                 measured_saving_30d_usd = excluded.measured_saving_30d_usd,
                 exempt_reason = excluded.exempt_reason",
            params![
                input.candidate_id,
                input.trial_cost_usd,
                input.expected_saving_30d_usd,
                input.measured_saving_30d_usd,
                input.exempt_reason
            ],
        )?;
        Ok(())
    })
}

/// Reads the economics of a candidate.
pub fn get(ledger: &Ledger, candidate_id: &str) -> Result<Option<Economics>> {
    ledger.read(|connection| {
        Ok(connection
            .query_row(
                "SELECT trial_cost_usd, expected_saving_30d_usd, measured_saving_30d_usd, exempt_reason
                 FROM evolution_economics WHERE candidate_id = ?1",
                [candidate_id],
                |row| {
                    Ok(Economics {
                        candidate_id: candidate_id.to_owned(),
                        trial_cost_usd: row.get(0)?,
                        expected_saving_30d_usd: row.get(1)?,
                        measured_saving_30d_usd: row.get(2)?,
                        exempt_reason: row.get(3)?,
                    })
                },
            )
            .optional()?)
    })
}
