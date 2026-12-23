//! The arena: experiments are registered before their first run, every look at a private split is counted,
//! and a sealed confirmation can be asked once (plan §11 and Appendix A "Arena").

use crate::clock::is_utc_text;
use crate::codec::{canonical, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The splits of tasks that a validation query may look at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Split {
    /// Private tasks used while developing. Each look is counted.
    PrivateValidation,
    /// The sealed set. One confirmation only.
    SealedConfirmation,
}

/// An experiment to register before its first run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewExperiment {
    /// The experiment.
    pub experiment_id: String,
    /// The hypothesis, written before the run.
    pub hypothesis: String,
    /// The outcome that decides.
    pub primary_outcome: String,
    /// The smallest difference that matters.
    pub margin: f64,
    /// How many validation looks are allowed.
    pub max_attempts: i64,
    /// When to stop.
    pub stopping_rule: String,
    /// The digest of the scorer.
    pub scorer_sha256: String,
    /// When it was registered, in UTC.
    pub registered_utc: String,
}

/// A run of the arena.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewArenaRun {
    /// The run.
    pub arena_run_id: String,
    /// The experiment, if this run belongs to one.
    pub experiment_id: Option<String>,
    /// Why it runs: baseline, noise, candidate, drift or release.
    pub purpose: String,
    /// The arm: harness and version.
    pub arm: String,
    /// The model.
    pub model_id: String,
    /// The suite.
    pub suite_id: String,
    /// The digest of the suite.
    pub suite_sha256: String,
    /// When it started, in UTC.
    pub started_utc: String,
}

/// One result of a task in a run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewResult {
    /// The task.
    pub task_id: String,
    /// The repetition.
    pub repetition: i64,
    /// Solved, failed, timeout or crashed.
    pub outcome: String,
    /// The cost, if known. Unknown is not zero.
    pub cost_usd: Option<f64>,
    /// Uncached input tokens, if known.
    pub input_uncached_tokens: Option<i64>,
    /// Cached input tokens, if known.
    pub input_cached_tokens: Option<i64>,
    /// Output tokens, if known.
    pub output_tokens: Option<i64>,
    /// Turns.
    pub turns: Option<i64>,
    /// Tool errors.
    pub tool_errors: Option<i64>,
    /// Wall time.
    pub wall_ms: Option<i64>,
    /// The digest of the evidence.
    pub evidence_sha256: String,
}

/// Registers an experiment. An ID is registered once.
pub fn register(ledger: &Ledger, input: &NewExperiment) -> Result<()> {
    if input.max_attempts < 1 {
        return Err(LedgerError::ContractRule {
            path: "/max_attempts".into(),
            message: "an experiment allows at least one look".into(),
        });
    }
    if !is_utc_text(&input.registered_utc) {
        return Err(LedgerError::ContractRule {
            path: "/registered_utc".into(),
            message: "the registration time is UTC".into(),
        });
    }
    ledger.write(|tx| {
        let taken: i64 = tx.query_row(
            "SELECT count(*) FROM experiments WHERE experiment_id = ?1",
            [&input.experiment_id],
            |row| row.get(0),
        )?;
        if taken > 0 {
            return Err(LedgerError::CommandConflict);
        }
        tx.execute(
            "INSERT INTO experiments (experiment_id, hypothesis, primary_outcome, margin, max_attempts, stopping_rule,
                 scorer_sha256, registered_utc)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                input.experiment_id,
                input.hypothesis,
                input.primary_outcome,
                input.margin,
                input.max_attempts,
                input.stopping_rule,
                input.scorer_sha256,
                input.registered_utc
            ],
        )?;
        Ok(())
    })
}

/// Asks one validation query. Every look is counted; once the split's allowance is used, the look is refused.
/// The sealed confirmation allows one look, whatever the experiment's allowance.
pub fn ask(
    ledger: &Ledger,
    experiment_id: &str,
    split: Split,
    candidate_sha256: &str,
) -> Result<i64> {
    let now = ledger.now();
    let split_text = text_of(&split)?;
    ledger.write(|tx| {
        let (max_attempts, _): (i64, String) = tx
            .query_row(
                "SELECT max_attempts, registered_utc FROM experiments WHERE experiment_id = ?1",
                [experiment_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| LedgerError::NotFound(format!("experiment {experiment_id}")))?;
        let allowance = match split {
            Split::SealedConfirmation => 1,
            Split::PrivateValidation => max_attempts,
        };
        let used: i64 = tx.query_row(
            "SELECT count(*) FROM validation_queries WHERE experiment_id = ?1 AND split = ?2",
            params![experiment_id, split_text],
            |row| row.get(0),
        )?;
        if used >= allowance {
            return Err(LedgerError::BudgetExhausted(format!(
                "the {split_text} allowance of {experiment_id} is used"
            )));
        }
        tx.execute(
            "INSERT INTO validation_queries (experiment_id, split, candidate_sha256, asked_utc) VALUES (?1, ?2, ?3, ?4)",
            params![experiment_id, split_text, candidate_sha256, now],
        )?;
        Ok(tx.last_insert_rowid())
    })
}

/// Starts an arena run. A run that belongs to an experiment must start after the experiment was registered.
pub fn start_run(ledger: &Ledger, input: &NewArenaRun) -> Result<()> {
    if !is_utc_text(&input.started_utc) {
        return Err(LedgerError::ContractRule {
            path: "/started_utc".into(),
            message: "the start is UTC".into(),
        });
    }
    ledger.write(|tx| {
        if let Some(experiment) = &input.experiment_id {
            let registered: Option<String> = tx
                .query_row(
                    "SELECT registered_utc FROM experiments WHERE experiment_id = ?1",
                    [experiment],
                    |row| row.get(0),
                )
                .optional()?;
            match registered {
                None => return Err(LedgerError::NotFound(format!("experiment {experiment}"))),
                Some(time) if input.started_utc < time => {
                    return Err(LedgerError::ContractRule {
                        path: "/started_utc".into(),
                        message: "a run starts after its experiment is registered".into(),
                    });
                }
                Some(_) => {}
            }
        }
        tx.execute(
            "INSERT INTO arena_runs (arena_run_id, experiment_id, purpose, arm, model_id, suite_id, suite_sha256, started_utc)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                input.arena_run_id,
                input.experiment_id,
                input.purpose,
                input.arm,
                input.model_id,
                input.suite_id,
                input.suite_sha256,
                input.started_utc
            ],
        )?;
        Ok(())
    })
}

/// Finishes an arena run with its report.
pub fn finish_run(
    ledger: &Ledger,
    arena_run_id: &str,
    finished_utc: &str,
    report: &Value,
) -> Result<()> {
    ledger.write(|tx| {
        let changed = tx.execute(
            "UPDATE arena_runs SET finished_utc = ?2, report_json = ?3 WHERE arena_run_id = ?1 AND finished_utc IS NULL",
            params![arena_run_id, finished_utc, canonical(report)],
        )?;
        if changed == 1 {
            Ok(())
        } else {
            Err(LedgerError::CommandConflict)
        }
    })
}

/// Stores one result. A task and repetition has one result.
pub fn record_result(ledger: &Ledger, arena_run_id: &str, input: &NewResult) -> Result<()> {
    if !["solved", "failed", "timeout", "crashed"].contains(&input.outcome.as_str()) {
        return Err(LedgerError::ContractRule {
            path: "/outcome".into(),
            message: "an outcome is solved, failed, timeout or crashed".into(),
        });
    }
    ledger.write(|tx| {
        let taken: i64 = tx.query_row(
            "SELECT count(*) FROM arena_results WHERE arena_run_id = ?1 AND task_id = ?2 AND repetition = ?3",
            params![arena_run_id, input.task_id, input.repetition],
            |row| row.get(0),
        )?;
        if taken > 0 {
            return Err(LedgerError::CommandConflict);
        }
        tx.execute(
            "INSERT INTO arena_results (arena_run_id, task_id, repetition, outcome, cost_usd, input_uncached_tokens,
                 input_cached_tokens, output_tokens, turns, tool_errors, wall_ms, evidence_sha256)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                arena_run_id,
                input.task_id,
                input.repetition,
                input.outcome,
                input.cost_usd,
                input.input_uncached_tokens,
                input.input_cached_tokens,
                input.output_tokens,
                input.turns,
                input.tool_errors,
                input.wall_ms,
                input.evidence_sha256
            ],
        )?;
        Ok(())
    })
}

/// Counts outcomes per arm for an experiment. Attempts are counted, failures included.
pub fn outcome_counts(ledger: &Ledger, experiment_id: &str) -> Result<Vec<(String, String, i64)>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT r.arm, res.outcome, count(*) FROM arena_results res
             JOIN arena_runs r ON r.arena_run_id = res.arena_run_id
             WHERE r.experiment_id = ?1 GROUP BY r.arm, res.outcome ORDER BY r.arm, res.outcome",
        )?;
        let rows = statement.query_map([experiment_id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(LedgerError::from)
    })
}

/// Sets the verdict of an experiment, once.
pub fn set_verdict(ledger: &Ledger, experiment_id: &str, verdict: &str) -> Result<()> {
    if !["better", "worse", "undecided"].contains(&verdict) {
        return Err(LedgerError::ContractRule {
            path: "/verdict".into(),
            message: "a verdict is better, worse or undecided".into(),
        });
    }
    ledger.write(|tx| {
        let changed = tx.execute(
            "UPDATE experiments SET verdict = ?2 WHERE experiment_id = ?1 AND verdict IS NULL",
            params![experiment_id, verdict],
        )?;
        if changed == 1 {
            Ok(())
        } else {
            Err(LedgerError::CommandConflict)
        }
    })
}
