//! The arena: experiments are registered before their first run, and every look at unseen tasks is counted over all of them (plan §11
//! and Appendix A "Arena").

use crate::blobs;
use crate::clock::{utc_input, utc_millis};
use crate::codec::{
    canonical, check_contract, check_word, digest, enum_of, fitting, parse_stored, text_of,
    to_json,
};
use crate::error::{LedgerError, Result};
use crate::evolution;
use crate::ledger::Ledger;
use crate::lists::{Page, check_limit};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The time of a run is that of the program that made it, and the time of a registration is that of the ledger. The two may differ by so
/// much and mean the same moment.
const BESIDE_MS: i64 = 5_000;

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
    /// The change that it is the trial of. A change has one, for good. Left out for an experiment that is about no change, as the
    /// contract does not allow null.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub candidate_id: Option<String>,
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
    /// When it was registered, in UTC. The ledger writes its own time here, whatever the caller has said.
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
    ledger.write(|tx| register_in(ledger, tx, input))
}

/// The change of `register`, inside a transaction that the caller holds.
pub fn register_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    input: &NewExperiment,
) -> Result<NewExperiment> {
    utc_input("/registered_utc", &input.registered_utc)?;
    // Whoever could name an older time could register a trial after its runs.
    let input = NewExperiment {
        registered_utc: ledger.now(),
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
    if let Some(candidate_id) = &input.candidate_id {
        check_untried(tx, candidate_id)?;
    }
    tx.execute(
        "INSERT INTO experiments (experiment_id, hypothesis, primary_outcome, margin, max_attempts, stopping_rule,
             scorer_sha256, registered_utc, verdict, candidate_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            input.experiment_id,
            input.hypothesis,
            input.primary_outcome,
            input.margin,
            input.max_attempts,
            input.stopping_rule,
            input.scorer_sha256,
            input.registered_utc,
            input.verdict,
            input.candidate_id
        ],
    )?;
    let scorer = [input.scorer_sha256.as_str()];
    blobs::refer(tx, "evidence", &input.experiment_id, scorer)?;
    Ok(input)
}

/// A trial belongs to a change that is still open and that has had none before. Whoever could declare a second one would go on until one
/// of them is good by chance.
fn check_untried(tx: &Transaction<'_>, candidate_id: &str) -> Result<()> {
    evolution::gate::open_on(tx, candidate_id)?;
    let sql = "SELECT experiment_id FROM experiments WHERE candidate_id = ?1";
    let known: Option<String> = tx
        .query_row(sql, [candidate_id], |row| row.get(0))
        .optional()?;
    known.map_or(Ok(()), |experiment_id| {
        Err(LedgerError::Refused {
            code: "ERR_TRIAL_KNOWN",
            rpc: -32002,
            message: format!("{candidate_id} has had its trial, which is {experiment_id}"),
        })
    })
}

/// One look at tasks that nobody has seen: who looks, and at which batch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Look {
    pub experiment_id: String,
    pub split: Split,
    /// The version that is tried on them.
    pub candidate_sha256: String,
    /// The batch of tasks.
    pub suite_sha256: String,
}

/// A look as it was counted, with the time of the ledger.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct KnownLook {
    #[serde(flatten)]
    pub look: Look,
    pub asked_utc: String,
}

/// How often unseen tasks may be looked at. After more looks they are not unseen any more.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Allowance {
    pub per_candidate: i64,
    pub per_batch: i64,
}

/// Counts one look before it happens, over all experiments: another name for the experiment gives no new look. The answer is how many
/// looks at this batch there were before.
pub fn look_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    look: &Look,
    allowance: Allowance,
) -> Result<i64> {
    for (path, digest) in [
        ("/candidate_sha256", &look.candidate_sha256),
        ("/suite_sha256", &look.suite_sha256),
    ] {
        check_word("Sha256", path, digest)?;
    }
    let of_experiment = registration_on(tx, &look.experiment_id)?
        .ok_or_else(|| LedgerError::NotFound(format!("experiment {}", look.experiment_id)))?
        .max_attempts;
    let split = text_of(&look.split)?;
    let used = |column: &str, value: &str| -> Result<i64> {
        let sql =
            format!("SELECT count(*) FROM validation_queries WHERE split = ?1 AND {column} = ?2");
        Ok(tx.query_row(&sql, [split.as_str(), value], |row| row.get(0))?)
    };
    let of_batch = used("suite_sha256", &look.suite_sha256)?;
    for (used, most, whose) in [
        (
            used("candidate_sha256", &look.candidate_sha256)?,
            allowance.per_candidate,
            "this version",
        ),
        (of_batch, allowance.per_batch, "this batch of tasks"),
        (
            used("experiment_id", &look.experiment_id)?,
            of_experiment,
            "this experiment",
        ),
    ] {
        if used >= most {
            return Err(LedgerError::BudgetExhausted(format!(
                "the looks of {whose} at {split} are used: {used} of {most}"
            )));
        }
    }
    tx.execute(
        "INSERT INTO validation_queries (experiment_id, split, candidate_sha256, suite_sha256, asked_utc)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            look.experiment_id,
            split,
            look.candidate_sha256,
            look.suite_sha256,
            ledger.now()
        ],
    )?;
    Ok(of_batch)
}

/// Every look of a candidate, and every look at a batch that this experiment has looked at too, the oldest first.
pub(crate) fn looks_on(
    connection: &Connection,
    experiment_id: &str,
    candidate_sha256: &str,
) -> Result<Vec<KnownLook>> {
    let mut statement = connection.prepare(
        "SELECT experiment_id, split, candidate_sha256, coalesce(suite_sha256, ''), asked_utc FROM validation_queries
         WHERE candidate_sha256 = ?2 OR suite_sha256 IN
             (SELECT suite_sha256 FROM validation_queries WHERE experiment_id = ?1)
         ORDER BY query_id",
    )?;
    let rows = statement.query_map([experiment_id, candidate_sha256], |row| {
        Ok((
            row.get(0)?,
            row.get::<_, String>(1)?,
            row.get(2)?,
            row.get(3)?,
            row.get(4)?,
        ))
    })?;
    rows.map(|row| {
        let (experiment_id, split, candidate_sha256, suite_sha256, asked_utc) = row?;
        let split = enum_of(&split)?;
        Ok(KnownLook {
            look: Look {
                experiment_id,
                split,
                candidate_sha256,
                suite_sha256,
            },
            asked_utc,
        })
    })
    .collect()
}

/// What was registered under this name, if anything was.
pub(crate) fn registration_on(
    connection: &Connection,
    experiment_id: &str,
) -> Result<Option<NewExperiment>> {
    let sql = "SELECT hypothesis, primary_outcome, margin, max_attempts, stopping_rule, scorer_sha256, registered_utc, verdict, candidate_id
               FROM experiments WHERE experiment_id = ?1";
    let found = connection
        .query_row(sql, [experiment_id], |row| {
            Ok(NewExperiment {
                experiment_id: experiment_id.to_owned(),
                hypothesis: row.get(0)?,
                primary_outcome: row.get(1)?,
                margin: row.get(2)?,
                max_attempts: row.get(3)?,
                stopping_rule: row.get(4)?,
                scorer_sha256: row.get(5)?,
                registered_utc: row.get(6)?,
                verdict: row.get(7)?,
                candidate_id: row.get(8)?,
            })
        })
        .optional()?;
    Ok(found)
}

/// A run as it was written down when it began and when it ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct KnownRun {
    pub arena_run_id: String,
    /// When the ledger heard of it, by its own clock. `None` for a run from before it wrote that down.
    pub told_utc: Option<String>,
    pub finished_utc: Option<String>,
    pub journal_sha256: Option<String>,
    /// How many attempts the ledger was told of, and the digest of all of them in their order (`ArenaAttempt` of the contract). It hears
    /// of each one before the next one begins, so a journal that somebody has cut off shows other ones.
    pub results: i64,
    pub results_sha256: String,
}

/// Every run that has begun for an experiment.
pub(crate) fn runs_on(connection: &Connection, experiment_id: &str) -> Result<Vec<KnownRun>> {
    let mut statement = connection.prepare(
        "SELECT arena_run_id, told_utc, finished_utc, journal_sha256 FROM arena_runs
         WHERE experiment_id = ?1 ORDER BY arena_run_id",
    )?;
    let rows = statement.query_map([experiment_id], |row| {
        Ok(KnownRun {
            arena_run_id: row.get(0)?,
            told_utc: row.get(1)?,
            finished_utc: row.get(2)?,
            journal_sha256: row.get(3)?,
            results: 0,
            results_sha256: String::new(),
        })
    })?;
    let mut runs = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    for run in &mut runs {
        let told = results_on(connection, &run.arena_run_id)?;
        run.results = i64::try_from(told.len())
            .map_err(|_| LedgerError::Internal("too many results".into()))?;
        run.results_sha256 = digest(&to_json(&told)?);
    }
    Ok(runs)
}

/// Every attempt that a run was told of, by its number.
fn results_on(connection: &Connection, arena_run_id: &str) -> Result<Vec<NewResult>> {
    let mut statement = connection.prepare(
        "SELECT task_id, repetition, attempt, outcome, isolation, turns, tool_errors, wall_ms, evidence_sha256,
             input_uncached_tokens, input_cached_tokens, cache_write_tokens, output_tokens, reasoning_tokens, cost_usd, cost_source
         FROM arena_results WHERE arena_run_id = ?1 ORDER BY attempt",
    )?;
    let rows = statement.query_map([arena_run_id], |row| {
        Ok(NewResult {
            task_id: row.get(0)?,
            repetition: row.get(1)?,
            attempt: row.get(2)?,
            outcome: row.get(3)?,
            isolation: row.get(4)?,
            turns: row.get(5)?,
            tool_errors: row.get(6)?,
            wall_ms: row.get(7)?,
            evidence_sha256: row.get(8)?,
            usage: Usage {
                input_uncached_tokens: row.get(9)?,
                input_cached_tokens: row.get(10)?,
                cache_write_tokens: row.get(11)?,
                output_tokens: row.get(12)?,
                reasoning_tokens: row.get(13)?,
                cost_usd: row.get(14)?,
                cost_source: row.get(15)?,
            },
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// A run as the lists show it: whose it is, and how many of its attempts have solved their task.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RunRow {
    pub arena_run_id: String,
    pub experiment_id: Option<String>,
    /// The change that it was the trial of, and the word of that trial.
    pub candidate_id: Option<String>,
    pub verdict: Option<String>,
    pub purpose: String,
    pub arm: String,
    pub model_id: String,
    pub suite_id: String,
    pub started_utc: String,
    pub finished_utc: Option<String>,
    pub attempts: i64,
    pub solved: i64,
}

/// One run with its report, in the words of whoever made it: the intervals and the noise are in there. Null before its end.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RunReport {
    pub run: RunRow,
    pub report: Option<Value>,
}

const RUN_ROW: &str = "SELECT r.arena_run_id, r.experiment_id, e.candidate_id, e.verdict, r.purpose, r.arm, r.model_id, r.suite_id,
        r.started_utc, r.finished_utc,
        (SELECT count(*) FROM arena_results a WHERE a.arena_run_id = r.arena_run_id),
        (SELECT count(*) FROM arena_results a WHERE a.arena_run_id = r.arena_run_id AND a.outcome = 'solved'), r.report_json
    FROM arena_runs r LEFT JOIN experiments e ON e.experiment_id = r.experiment_id";

fn run_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RunRow> {
    Ok(RunRow {
        arena_run_id: row.get(0)?,
        experiment_id: row.get(1)?,
        candidate_id: row.get(2)?,
        verdict: row.get(3)?,
        purpose: row.get(4)?,
        arm: row.get(5)?,
        model_id: row.get(6)?,
        suite_id: row.get(7)?,
        started_utc: row.get(8)?,
        finished_utc: row.get(9)?,
        attempts: row.get(10)?,
        solved: row.get(11)?,
    })
}

/// The runs of the arena, the newest first. The cursor is the last run of the page before.
pub fn runs(ledger: &Ledger, limit: u32, after: Option<&str>) -> Result<Page<RunRow>> {
    let limit = check_limit(limit)?;
    ledger.read(|connection| {
        let from = match after {
            Some(id) => Some(find_run(connection, id)?.0.started_utc),
            None => None,
        };
        let sql = format!(
            "{RUN_ROW} WHERE ?1 IS NULL OR (r.started_utc, r.arena_run_id) < (?1, ?2)
             ORDER BY r.started_utc DESC, r.arena_run_id DESC LIMIT ?3"
        );
        let mut statement = connection.prepare(&sql)?;
        let fetch = i64::try_from(limit + 1).unwrap_or(i64::MAX);
        let mut items = statement
            .query_map(params![from, after, fetch], run_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let is_more = items.len() > limit;
        items.truncate(limit);
        Ok(Page {
            next_cursor: items
                .last()
                .filter(|_| is_more)
                .map(|run| run.arena_run_id.clone()),
            items,
        })
    })
}

/// One run with its report.
pub fn run(ledger: &Ledger, arena_run_id: &str) -> Result<RunReport> {
    let (run, report) = ledger.read(|connection| find_run(connection, arena_run_id))?;
    let report = report.map(|text| parse_stored(&text)).transpose()?;
    Ok(RunReport { run, report })
}

fn find_run(connection: &Connection, arena_run_id: &str) -> Result<(RunRow, Option<String>)> {
    connection
        .query_row(
            &format!("{RUN_ROW} WHERE r.arena_run_id = ?1"),
            [arena_run_id],
            |row| Ok((run_row(row)?, row.get(12)?)),
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("arena run {arena_run_id}")))
}

/// Records an arena run with the attempts, the finish and the report that it has, all of it or nothing. A run that
/// belongs to an experiment starts after the experiment was registered. The answer is the run as stored.
pub fn record_run(ledger: &Ledger, input: &NewArenaRun) -> Result<NewArenaRun> {
    ledger.write(|tx| record_run_in(ledger, tx, input))
}

/// The change of `record_run`, inside a transaction that the caller holds. The time at which the ledger hears of the run stands beside
/// what the run says itself.
pub fn record_run_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    input: &NewArenaRun,
) -> Result<NewArenaRun> {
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
            Some(time) if is_before(&input.started_utc, &time) => {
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
             settings_json, cache_state, started_utc, finished_utc, report_json, told_utc)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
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
            input.report.as_ref().map(canonical),
            ledger.now()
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

/// The time of a run lies before a time of the ledger by more than two clocks differ.
fn is_before(started: &str, registered: &str) -> bool {
    match (utc_millis(started), utc_millis(registered)) {
        (Some(started), Some(registered)) => started < registered - BESIDE_MS,
        _ => true,
    }
}

/// The end of a run that was recorded when it began.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EndOfRun {
    pub arena_run_id: String,
    pub finished_utc: String,
    /// The digest of its journal, from which everything else can be worked out again.
    pub journal_sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub report: Option<Value>,
}

/// Finishes an arena run, once. The answer is the end as stored.
pub fn finish_run(ledger: &Ledger, end: &EndOfRun) -> Result<EndOfRun> {
    ledger.write(|tx| finish_run_in(tx, end))
}

/// The change of `finish_run`, inside a transaction that the caller holds.
pub fn finish_run_in(tx: &Transaction<'_>, end: &EndOfRun) -> Result<EndOfRun> {
    let end = EndOfRun {
        finished_utc: utc_input("/finished_utc", &end.finished_utc)?,
        ..end.clone()
    };
    check_word("Sha256", "/journal_sha256", &end.journal_sha256)?;
    let begun: Option<(String, Option<String>)> = tx
        .query_row(
            "SELECT started_utc, finished_utc FROM arena_runs WHERE arena_run_id = ?1",
            [&end.arena_run_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    match begun {
        None => {
            return Err(LedgerError::NotFound(format!(
                "arena run {}",
                end.arena_run_id
            )));
        }
        Some((_, Some(_))) => return Err(LedgerError::CommandConflict),
        Some((started, None)) if end.finished_utc < started => {
            return Err(LedgerError::ContractRule {
                path: "/finished_utc".into(),
                message: "a run finishes after it starts".into(),
            });
        }
        Some(_) => {}
    }
    tx.execute(
        "UPDATE arena_runs SET finished_utc = ?2, report_json = ?3, journal_sha256 = ?4 WHERE arena_run_id = ?1",
        params![
            end.arena_run_id,
            end.finished_utc,
            end.report.as_ref().map(canonical),
            end.journal_sha256
        ],
    )?;
    blobs::refer(
        tx,
        "evidence",
        &end.arena_run_id,
        [end.journal_sha256.as_str()],
    )?;
    blobs::refer_in(tx, "evidence", &end.arena_run_id, &end.report)?;
    Ok(end)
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

/// Sets the verdict of an experiment, once. Only an undecided one can still be decided.
pub fn set_verdict(ledger: &Ledger, experiment_id: &str, verdict: &str) -> Result<()> {
    ledger.write(|tx| set_verdict_in(tx, experiment_id, verdict))
}

/// The change of `set_verdict`, inside a transaction that the caller holds.
pub fn set_verdict_in(tx: &Transaction<'_>, experiment_id: &str, verdict: &str) -> Result<()> {
    if !["better", "worse", "undecided"].contains(&verdict) {
        return Err(LedgerError::ContractRule {
            path: "/verdict".into(),
            message: "a verdict is better, worse or undecided".into(),
        });
    }
    let changed = tx.execute(
        "UPDATE experiments SET verdict = ?2 WHERE experiment_id = ?1 AND (verdict IS NULL OR verdict = 'undecided')",
        params![experiment_id, verdict],
    )?;
    if changed == 1 {
        Ok(())
    } else {
        Err(LedgerError::CommandConflict)
    }
}
