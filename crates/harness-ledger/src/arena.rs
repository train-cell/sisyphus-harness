//! The arena: experiments are registered before their first run, every look at a private split is counted,
//! and a sealed confirmation can be asked once (plan §11 and Appendix A "Arena").

use crate::blobs;
use crate::clock::utc_input;
use crate::codec::{canonical, check_contract, fitting, text_of, to_json};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, Transaction, params};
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

/// An experiment to register before its first run. This is the contract `ExperimentRegistration`.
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
    /// better, worse or undecided; null until it is decided.
    pub verdict: Option<String>,
}

/// A run of the arena: the contract `ArenaRun`. It is recorded when it starts, and its attempts follow one by one, or
/// when it is done, with every attempt, its finish and its report.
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
    /// The settings of the run, as the contract object.
    pub settings: Value,
    /// cold, warm or unknown.
    pub cache_state: String,
    /// When it started, in UTC.
    pub started_utc: String,
    /// When it finished, if it did; left out of the answer when it did not, as the contract does not allow null.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_utc: Option<String>,
    /// The attempts that are known, in order.
    pub attempts: Vec<NewResult>,
    /// The report, if there is one; left out of the answer when there is none, as the contract does not allow null.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub report: Option<Value>,
}

/// The usage of one attempt: the contract `Usage`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Usage {
    /// Uncached input tokens, if known. Unknown is not zero.
    pub input_uncached_tokens: Option<i64>,
    /// Cached input tokens, if known.
    pub input_cached_tokens: Option<i64>,
    /// The part of the uncached input that was written to the cache. Left out when the provider does not say it, as the
    /// contract does not allow null.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_write_tokens: Option<i64>,
    /// Output tokens, if known.
    pub output_tokens: Option<i64>,
    /// Reasoning tokens, if known. The contract does not allow null, so an unknown value is left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_tokens: Option<i64>,
    /// The cost, if known.
    pub cost_usd: Option<f64>,
    /// Where the cost came from, if it is stated. Left out when it is not, as the contract does not allow null.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_source: Option<String>,
}

/// One attempt of a task in a run: the contract `ArenaAttempt`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewResult {
    /// The task.
    pub task_id: String,
    /// The repetition.
    pub repetition: i64,
    /// Its number in the run, from 1. An interrupted attempt and its rerun share task and repetition and differ here.
    pub attempt: i64,
    /// Solved, failed, timeout or crashed.
    pub outcome: String,
    /// The wall around the judged code, `none` without one, or null when no judged code ran. It has to be said: a caller
    /// that leaves it out is refused, because a promotion depends on it.
    #[serde(deserialize_with = "Option::deserialize")]
    pub isolation: Option<String>,
    /// Turns.
    pub turns: Option<i64>,
    /// Tool errors.
    pub tool_errors: Option<i64>,
    /// Wall time.
    pub wall_ms: Option<i64>,
    /// The digest of the evidence.
    pub evidence_sha256: String,
    /// The usage of the attempt.
    pub usage: Usage,
}

/// Registers an experiment. An ID is registered once. The answer is the registration as stored.
pub fn register(ledger: &Ledger, input: &NewExperiment) -> Result<NewExperiment> {
    ledger.write(|tx| register_in(tx, input))
}

/// The change of `register`, inside a transaction that the caller holds.
pub fn register_in(tx: &Transaction<'_>, input: &NewExperiment) -> Result<NewExperiment> {
    let input = NewExperiment {
        registered_utc: utc_input("/registered_utc", &input.registered_utc)?,
        ..input.clone()
    };
    let input = fitting("ExperimentRegistration", input)?;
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
             scorer_sha256, registered_utc, verdict)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            input.experiment_id,
            input.hypothesis,
            input.primary_outcome,
            input.margin,
            input.max_attempts,
            input.stopping_rule,
            input.scorer_sha256,
            input.registered_utc,
            input.verdict
        ],
    )?;
    let scorer = [input.scorer_sha256.as_str()];
    blobs::refer(tx, "evidence", &input.experiment_id, scorer)?;
    Ok(input)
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

/// Records an arena run with the attempts, the finish and the report that it has, all of it or nothing. A run that
/// belongs to an experiment starts after the experiment was registered. The answer is the run as stored.
pub fn record_run(ledger: &Ledger, input: &NewArenaRun) -> Result<NewArenaRun> {
    ledger.write(|tx| record_run_in(tx, input))
}

/// The change of `record_run`, inside a transaction that the caller holds.
pub fn record_run_in(tx: &Transaction<'_>, input: &NewArenaRun) -> Result<NewArenaRun> {
    let input = NewArenaRun {
        started_utc: utc_input("/started_utc", &input.started_utc)?,
        finished_utc: input
            .finished_utc
            .as_deref()
            .map(|time| utc_input("/finished_utc", time))
            .transpose()?,
        ..input.clone()
    };
    let input = fitting("ArenaRun", input)?;
    if input
        .finished_utc
        .as_ref()
        .is_some_and(|end| *end < input.started_utc)
    {
        return Err(LedgerError::ContractRule {
            path: "/finished_utc".into(),
            message: "a run finishes after it starts".into(),
        });
    }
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
        "INSERT INTO arena_runs (arena_run_id, experiment_id, purpose, arm, model_id, suite_id, suite_sha256,
             settings_json, cache_state, started_utc, finished_utc, report_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            input.arena_run_id,
            input.experiment_id,
            input.purpose,
            input.arm,
            input.model_id,
            input.suite_id,
            input.suite_sha256,
            canonical(&input.settings),
            input.cache_state,
            input.started_utc,
            input.finished_utc,
            input.report.as_ref().map(canonical)
        ],
    )?;
    let suite = [input.suite_sha256.as_str()];
    blobs::refer(tx, "evidence", &input.arena_run_id, suite)?;
    blobs::refer_in(tx, "evidence", &input.arena_run_id, [&input.settings])?;
    blobs::refer_in(tx, "evidence", &input.arena_run_id, &input.report)?;
    for (index, attempt) in input.attempts.iter().enumerate() {
        let at = format!("/attempts/{index}");
        record_result_in(tx, &input.arena_run_id, attempt).map_err(|error| match error {
            LedgerError::CommandConflict => LedgerError::ContractRule {
                path: at,
                message: "its number is taken, or its task and repetition has a result already"
                    .into(),
            },
            other => other,
        })?;
    }
    Ok(input)
}

/// Finishes an arena run with its report.
pub fn finish_run(
    ledger: &Ledger,
    arena_run_id: &str,
    finished_utc: &str,
    report: &Value,
) -> Result<()> {
    let finished_utc = utc_input("/finished_utc", finished_utc)?;
    ledger.write(|tx| {
        let changed = tx.execute(
            "UPDATE arena_runs SET finished_utc = ?2, report_json = ?3 WHERE arena_run_id = ?1 AND finished_utc IS NULL",
            params![arena_run_id, finished_utc, canonical(report)],
        )?;
        if changed == 1 {
            blobs::refer_in(tx, "evidence", arena_run_id, [report])
        } else {
            Err(LedgerError::CommandConflict)
        }
    })
}

/// Stores one attempt. Its number is used once in the run. A task and repetition has at most one attempt that did not crash:
/// an interrupted one may run again, and a result never does. The answer is the attempt as stored.
pub fn record_result(ledger: &Ledger, arena_run_id: &str, input: &NewResult) -> Result<NewResult> {
    ledger.write(|tx| record_result_in(tx, arena_run_id, input))
}

/// The change of `record_result`, inside a transaction that the caller holds.
pub fn record_result_in(
    tx: &Transaction<'_>,
    arena_run_id: &str,
    input: &NewResult,
) -> Result<NewResult> {
    check_contract("ArenaAttempt", &to_json(input)?)?;
    let taken: i64 = tx.query_row(
        "SELECT count(*) FROM arena_results WHERE arena_run_id = ?1 AND (attempt = ?4
             OR (task_id = ?2 AND repetition = ?3 AND outcome <> 'crashed' AND ?5 <> 'crashed'))",
        params![
            arena_run_id,
            input.task_id,
            input.repetition,
            input.attempt,
            input.outcome
        ],
        |row| row.get(0),
    )?;
    if taken > 0 {
        return Err(LedgerError::CommandConflict);
    }
    let usage = &input.usage;
    tx.execute(
        "INSERT INTO arena_results (arena_run_id, task_id, repetition, attempt, outcome, isolation, cost_usd,
             cost_source, input_uncached_tokens, input_cached_tokens, cache_write_tokens, output_tokens,
             reasoning_tokens, turns, tool_errors, wall_ms, evidence_sha256)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        params![
            arena_run_id,
            input.task_id,
            input.repetition,
            input.attempt,
            input.outcome,
            input.isolation,
            usage.cost_usd,
            usage.cost_source,
            usage.input_uncached_tokens,
            usage.input_cached_tokens,
            usage.cache_write_tokens,
            usage.output_tokens,
            usage.reasoning_tokens,
            input.turns,
            input.tool_errors,
            input.wall_ms,
            input.evidence_sha256
        ],
    )?;
    blobs::refer(
        tx,
        "evidence",
        arena_run_id,
        [input.evidence_sha256.as_str()],
    )?;
    Ok(input.clone())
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
