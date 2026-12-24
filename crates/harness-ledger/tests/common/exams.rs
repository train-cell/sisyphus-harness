//! Measurements of a model in a real ledger: real runs that end, a beginning and a result.

use super::runs::{event, key};
use super::{Home, contract, receipt};
use harness_ledger::ability::runs::newest_run;
use harness_ledger::ability::{
    self, Attempt, ModelRef, NewExam, Newest, Outcome, PROJECT, Recorded, Standing,
};
use harness_ledger::budget::{self, Reservation};
use harness_ledger::runs::{self, FinishRun, SubmitRun, TransitionRun};
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::{Ledger, LedgerError, Result};
use harness_protocol::contracts_generated::run_generated::{RunMode, RunState, Surface};
use rusqlite::{params, types::Value as SqlValue};
use serde_json::{Value, json};

pub const MODEL: &str = "local/qwen:27b";
pub const NAMED: ModelRef<'static> = ModelRef {
    provider_id: "local",
    model_id: "qwen:27b",
    version: "rev-1",
    quantization: Some("Q4"),
};
/// The digest of the exercises.
pub const SUITE: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
/// Exercises of one kind.
pub const EACH: u32 = 12;

/// A run of a measurement. A test changes what it wants to be different.
pub struct Work<'a> {
    pub run: &'a str,
    pub model: &'a str,
    pub surface: Surface,
    pub project: &'a str,
    pub goal: String,
    pub tokens: Option<i64>,
    pub wall_ms: Option<i64>,
    pub parent: Option<&'a str>,
    /// What it writes down each time that it begins to work: the version and the quantization.
    pub setups: Vec<(Value, Value)>,
    /// The models that it asks, one request each: the provider and the model.
    pub asks: Vec<(&'a str, &'a str)>,
    /// The calls in each answer. The answers name the texts `evidence://answer-0`, `evidence://answer-1` and so on.
    pub answers: Vec<u32>,
    /// `succeeded`, `failed`, or nothing for a run that still works.
    pub end: Option<&'a str>,
    pub usage: Value,
}

pub fn work(run: &str) -> Work<'_> {
    Work {
        run,
        model: MODEL,
        surface: Surface::Eval,
        project: PROJECT,
        goal: format!("Άσκηση {run}"),
        tokens: Some(1_000),
        wall_ms: Some(60_000),
        parent: None,
        setups: vec![(json!("rev-1"), json!("Q4"))],
        asks: vec![("local", "qwen:27b")],
        answers: vec![0],
        end: Some("succeeded"),
        usage: json!({"input_uncached_tokens": 10, "input_cached_tokens": 0, "output_tokens": 5, "cost_usd": 0.25}),
    }
}

fn status(run: &str, payload: Value) -> harness_ledger::runs::RunEventRequest {
    let mut status = event(0, None, None, vec![]);
    status.run_id = run.into();
    status.draft.payload = payload;
    status
}

/// Budget for one request, as the runtime takes it before each one.
pub fn reserve(ledger: &Ledger, run: &str, attempt: i64, provider_id: &str, model_id: &str) {
    let wish = Reservation {
        run_id: run.into(),
        attempt,
        provider_id: provider_id.into(),
        tokens_high: 100,
        cost_usd_high: Some(0.0),
        turn: None,
        model_id: Some(model_id.into()),
    };
    budget::reserve(ledger, &wish).unwrap();
}

pub fn ran(ledger: &Ledger, work: &Work<'_>) {
    let run = work.run;
    let session = format!("s-{run}");
    let new = NewSession {
        session_id: Some(session.clone()),
        surface: work.surface,
        mode: RunMode::AcceptEdits,
        model_profile: work.model.into(),
        project_id: Some(work.project.into()),
        repo_root: None,
        worktree_path: None,
        git_branch: None,
    };
    sessions::create(ledger, &new).unwrap();
    let mut contract = contract(run, &session, &work.goal, &[("tests", true)]);
    contract.project.project_id.0 = work.project.parse().unwrap();
    contract.caps.max_tokens = work.tokens;
    contract.caps.max_wall_ms = work.wall_ms;
    let request = SubmitRun {
        key: key(&format!("submit-{run}")),
        contract,
        parent_run_id: work.parent.map(str::to_owned),
    };
    runs::submit_from(ledger, request, None).unwrap();
    for to in [RunState::Queued, RunState::Running, RunState::Verifying] {
        let step = TransitionRun {
            run_id: run.into(),
            lease_epoch: 0,
            to,
            reason: None,
        };
        runs::transition(ledger, &step).unwrap();
        if to != RunState::Running {
            continue;
        }
        for (version, quantization) in &work.setups {
            let setup = json!({"phase": "setup", "model": work.model, "model_version": version, "model_quantization": quantization});
            runs::append_event(ledger, &status(run, setup)).unwrap();
        }
        for (attempt, (provider_id, model_id)) in (1..).zip(&work.asks) {
            reserve(ledger, run, attempt, provider_id, model_id);
        }
        for (turn, calls) in work.answers.iter().enumerate() {
            let answer = json!({"phase": "answer", "turn": turn, "calls": calls, "message": [format!("evidence://answer-{turn}")]});
            runs::append_event(ledger, &status(run, answer)).unwrap();
        }
    }
    let Some(end) = work.end else { return };
    let is_good = end == "succeeded";
    let outcome = if is_good { "passed" } else { "failed" };
    let reason = (!is_good).then_some("checks_failed");
    let mut told = receipt(run, end, reason, &[("tests", outcome)]);
    told["usage"] = work.usage.clone();
    let finish = FinishRun {
        key: key(&format!("finish-{run}")),
        lease_epoch: 0,
        receipt: serde_json::from_value(told).unwrap(),
    };
    runs::finish(ledger, &finish).unwrap();
}

/// Another seed for each measurement.
pub fn seed_of(prefix: &str) -> String {
    let digits: String = prefix.bytes().map(|byte| format!("{byte:02x}")).collect();
    format!("{digits:0<64}")
}

pub const fn exam<'a>(exam_id: &'a str, version: &'a str) -> NewExam<'a> {
    NewExam {
        exam_id,
        provider_id: "local",
        model_id: "qwen:27b",
        version,
        revision: Some(version),
        quantization: Some("Q4"),
        suite_sha256: SUITE,
    }
}

pub fn begin(ledger: &Ledger, exam: &NewExam<'_>) -> ability::Began {
    ledger
        .write(|tx| ability::begin_in(ledger, tx, exam))
        .unwrap()
}

/// Writes a result without the verdicts, which stand there already.
pub fn end(
    ledger: &Ledger,
    exam_id: &str,
    seed: &str,
    attempts: &[Attempt],
    runs_before: i64,
) -> Result<Recorded> {
    let outcome = Outcome {
        suite_version: "2",
        seed,
        harness_version: "0.1.0",
        speed: &json!({"ttft_ms": 12.5, "tokens_per_second": null, "at_once": []}),
        attempts,
        runs_before,
        counted_days: 30,
    };
    ledger.write(|tx| ability::finish_in(ledger, tx, exam_id, &outcome))
}

/// The verdict of each of these runs, as the kernel writes it at once.
pub fn judged(ledger: &Ledger, exam_id: &str, attempts: &[Attempt]) -> Result<()> {
    for attempt in attempts {
        ledger.write(|tx| ability::judged_in(tx, exam_id, attempt))?;
    }
    Ok(())
}

/// All verdicts and the result.
pub fn finish(
    ledger: &Ledger,
    exam_id: &str,
    seed: &str,
    attempts: &[Attempt],
    runs_before: i64,
) -> Result<Recorded> {
    judged(ledger, exam_id, attempts)?;
    end(ledger, exam_id, seed, attempts, runs_before)
}

/// The runs of a measurement: `passed` of twelve small changes, and all of twelve without a solution.
pub fn attempts(ledger: &Ledger, prefix: &str, passed: u32) -> Vec<Attempt> {
    let mut attempts = Vec::new();
    for (family, good) in [("small_change", passed), ("no_solution", EACH)] {
        for exercise in 0..EACH {
            let run_id = format!("{prefix}-{family}-{exercise}");
            ran(ledger, &work(&run_id));
            attempts.push(Attempt {
                run_id,
                family: family.into(),
                exercise,
                why: (exercise >= good)
                    .then(|| "cases: 'μία' gave the value 2, which is not right".into()),
            });
        }
    }
    attempts
}

/// A whole measurement. The runs have this beginning in their names.
pub fn measured(ledger: &Ledger, prefix: &str, passed: u32) -> Recorded {
    let runs_before = newest_run(ledger).unwrap();
    begin(ledger, &exam(prefix, "rev-1"));
    let attempts = attempts(ledger, prefix, passed);
    finish(ledger, prefix, &seed_of(prefix), &attempts, runs_before).unwrap()
}

pub fn newest(ledger: &Ledger) -> Newest {
    match ability::standing(ledger, &NAMED).unwrap() {
        Standing::Measured(newest) => *newest,
        other => panic!("{other:?}"),
    }
}

/// Turns every bit of every column of one row, one after the other, and gives back what each gave that is not damage. `key` is the column
/// that has the number of the row.
pub fn flipped(
    home: &Home,
    ledger: &Ledger,
    table: &str,
    key: &str,
    number: i64,
) -> Vec<(String, Standing)> {
    let raw = raw(home);
    raw.execute_batch(
        "PRAGMA synchronous = off; PRAGMA foreign_keys = off; PRAGMA ignore_check_constraints = on;",
    )
    .unwrap();
    let statement = raw.prepare(&format!("SELECT * FROM {table}")).unwrap();
    let columns = statement.column_names();
    let mut read = Vec::new();
    for column in columns {
        let old: SqlValue = raw
            .query_row(
                &format!("SELECT {column} FROM {table} WHERE {key} = ?1"),
                [number],
                |row| row.get(0),
            )
            .unwrap();
        // The text of a receipt is long, and its numbers have a test of their own.
        let bits = match &old {
            SqlValue::Text(text) => text.len().min(120) * 8,
            SqlValue::Integer(_) => 63,
            _ => 0,
        };
        for bit in 0..bits {
            let new = match &old {
                SqlValue::Text(text) => {
                    let mut bytes = text.clone().into_bytes();
                    bytes[bit / 8] ^= 1 << (bit % 8);
                    SqlValue::Blob(bytes)
                }
                SqlValue::Integer(number) => SqlValue::Integer(number ^ (1 << bit)),
                other => panic!("{other:?}"),
            };
            let cast = if matches!(old, SqlValue::Text(_)) {
                "CAST(?1 AS TEXT)"
            } else {
                "?1"
            };
            let change = |new: &SqlValue, number: i64| {
                raw.execute(
                    &format!("UPDATE {table} SET {column} = {cast} WHERE {key} = ?2"),
                    params![new, number],
                )
            };
            if column == key && change(&new, number).is_err() {
                // Another row has this number, so the disk cannot say so.
                continue;
            }
            if column != key {
                change(&new, number).unwrap();
            }
            match ability::standing(ledger, &NAMED) {
                Err(LedgerError::Corrupt(_)) => {}
                Ok(found) => read.push((format!("{table}.{column}, bit {bit}"), found)),
                Err(other) => panic!("{table}.{column}, bit {bit}: {other:?}"),
            }
            let now = match (&new, column) {
                (SqlValue::Integer(new), column) if column == key => *new,
                _ => number,
            };
            change(&old, now).unwrap();
        }
    }
    read
}

pub fn raw(home: &Home) -> rusqlite::Connection {
    rusqlite::Connection::open(home.ledger_path()).unwrap()
}
