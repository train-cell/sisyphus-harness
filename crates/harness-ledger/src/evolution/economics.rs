//! Economics of a candidate: what its trial costs, what it is expected to save and what it has saved over 30 days, in dollars, in tokens
//! and in minutes of a person. The three stand side by side: they are never added and never converted. A change on which nobody decides
//! needs either an exempt reason (safety or correctness) or an expected saving that is more than the cost (plan §10.5, H10 "Rank"). What it
//! has really saved is measured later, and stands beside it.

use crate::codec::{check_contract, to_json};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

/// The economics of one candidate, which is the contract `EvolutionEconomics`. `None` is unknown and never zero.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Economics {
    pub candidate_id: String,
    /// The cost of the trial, the review and 30 days of upkeep.
    pub trial_cost_usd: Option<f64>,
    pub expected_saving_30d_usd: Option<f64>,
    pub measured_saving_30d_usd: Option<f64>,
    pub trial_cost_tokens: Option<i64>,
    pub expected_saving_30d_tokens: Option<i64>,
    pub measured_saving_30d_tokens: Option<i64>,
    pub trial_cost_minutes: Option<f64>,
    pub expected_saving_30d_minutes: Option<f64>,
    pub measured_saving_30d_minutes: Option<f64>,
    /// `safety` or `correctness`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exempt_reason: Option<String>,
}

impl Economics {
    /// Whether the saving that is expected is more than the cost (plan §10.5). Money decides when some was spent. Tokens decide when the
    /// price is not known or nothing was paid, as with a model on this computer.
    #[must_use]
    pub fn expects_to_pay(&self) -> bool {
        self.pays(
            self.expected_saving_30d_usd,
            self.expected_saving_30d_tokens,
        )
    }

    /// Whether the saving that was measured is more than the cost.
    #[must_use]
    pub fn has_paid_back(&self) -> bool {
        self.pays(
            self.measured_saving_30d_usd,
            self.measured_saving_30d_tokens,
        )
    }

    fn pays(&self, saving_usd: Option<f64>, saving_tokens: Option<i64>) -> bool {
        match self.trial_cost_usd {
            Some(cost) if cost > 0.0 => saving_usd.is_some_and(|saving| saving > cost),
            _ => saving_tokens
                .zip(self.trial_cost_tokens)
                .is_some_and(|(saving, cost)| saving > cost),
        }
    }
}

/// Sets the economics of a candidate.
pub fn set(ledger: &Ledger, input: &Economics) -> Result<()> {
    ledger.write(|tx| set_in(tx, input))
}

/// The change of `set`, inside a transaction that the caller holds.
pub fn set_in(tx: &Transaction<'_>, input: &Economics) -> Result<()> {
    check_contract("EvolutionEconomics", &to_json(input)?)?;
    let is_known: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM evolution_candidates WHERE candidate_id = ?1)",
        [&input.candidate_id],
        |row| row.get(0),
    )?;
    if !is_known {
        return Err(LedgerError::NotFound(format!(
            "candidate {}",
            input.candidate_id
        )));
    }
    tx.execute(
        "INSERT OR REPLACE INTO evolution_economics (candidate_id, trial_cost_usd, expected_saving_30d_usd, measured_saving_30d_usd,
             trial_cost_tokens, expected_saving_30d_tokens, measured_saving_30d_tokens,
             trial_cost_minutes, expected_saving_30d_minutes, measured_saving_30d_minutes, exempt_reason)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            input.candidate_id,
            input.trial_cost_usd,
            input.expected_saving_30d_usd,
            input.measured_saving_30d_usd,
            input.trial_cost_tokens,
            input.expected_saving_30d_tokens,
            input.measured_saving_30d_tokens,
            input.trial_cost_minutes,
            input.expected_saving_30d_minutes,
            input.measured_saving_30d_minutes,
            input.exempt_reason
        ],
    )?;
    Ok(())
}

/// Reads the economics of a candidate.
pub fn get(ledger: &Ledger, candidate_id: &str) -> Result<Option<Economics>> {
    ledger.read(|connection| get_on(connection, candidate_id))
}

/// `get`, on a connection that the caller holds.
pub(super) fn get_on(connection: &Connection, candidate_id: &str) -> Result<Option<Economics>> {
    let found = connection.query_row(
        "SELECT trial_cost_usd, expected_saving_30d_usd, measured_saving_30d_usd,
                trial_cost_tokens, expected_saving_30d_tokens, measured_saving_30d_tokens,
                trial_cost_minutes, expected_saving_30d_minutes, measured_saving_30d_minutes, exempt_reason
         FROM evolution_economics WHERE candidate_id = ?1",
        [candidate_id],
        |row| {
            Ok(Economics {
                candidate_id: candidate_id.to_owned(),
                trial_cost_usd: row.get(0)?,
                expected_saving_30d_usd: row.get(1)?,
                measured_saving_30d_usd: row.get(2)?,
                trial_cost_tokens: row.get(3)?,
                expected_saving_30d_tokens: row.get(4)?,
                measured_saving_30d_tokens: row.get(5)?,
                trial_cost_minutes: row.get(6)?,
                expected_saving_30d_minutes: row.get(7)?,
                measured_saving_30d_minutes: row.get(8)?,
                exempt_reason: row.get(9)?,
            })
        },
    );
    Ok(found.optional()?)
}
