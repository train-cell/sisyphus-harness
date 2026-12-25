//! A finished measurement for the tests that need a model with a level, and a finished trial for the tests that need an accepted change. A
//! whole measurement has 40 exercises and takes minutes, a whole trial has some thousand attempts and takes an hour, and only the kernel makes
//! them (decision 0002, "What a model may do", "The gate of a change"). No package has this program: whoever can start it can write the file
//! anyway.
//!
//! Usage: `exam-probe <ledger file>`, with one JSON object on stdin: `model` (an `AbilityModel`), `suite` (version, sha256, seed) and
//! `attempts` (`run_id`, `family`, `exercise`, `why`), and if the test needs one a `speed` (an `AbilitySpeed`). The runs are there already.
//! Or `exam-probe <ledger file> decision`, with a word of the gate (`gate_decision/1`). Exit status: 0 done, 2 bad words, 3 refused.

use harness_ledger::ability::{self, Attempt, NewExam, Outcome};
use harness_ledger::evolution::gate;
use harness_ledger::{Ledger, LedgerError, RandomIds, SystemClock};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::Read;
use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;

#[derive(Deserialize)]
struct Model {
    provider_id: String,
    model_id: String,
    version: String,
    revision: Option<String>,
    quantization: Option<String>,
}

#[derive(Deserialize)]
struct Suite {
    version: String,
    sha256: String,
    seed: String,
}

#[derive(Deserialize)]
struct Told {
    run_id: String,
    family: String,
    exercise: u32,
    why: Option<String>,
}

#[derive(Deserialize)]
struct Wish {
    model: Model,
    suite: Suite,
    attempts: Vec<Told>,
    speed: Option<Value>,
}

fn main() -> ExitCode {
    let mut text = String::new();
    let words: Vec<String> = std::env::args().skip(1).collect();
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let is_read = std::io::stdin().read_to_string(&mut text).is_ok();
    let done = match words[..] {
        [path] if is_read => serde_json::from_str(&text).map(|wish| keep(Path::new(path), wish)),
        [path, "decision"] if is_read => {
            serde_json::from_str(&text).map(|said| decide(Path::new(path), &said))
        }
        _ => {
            eprintln!("usage: exam-probe <ledger file> [decision], with JSON on stdin");
            return ExitCode::from(2);
        }
    };
    let done = match done {
        Ok(done) => done,
        Err(error) => {
            eprintln!("this is no measurement and no decision: {error}");
            return ExitCode::from(2);
        }
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{}: {error}", error.code());
            ExitCode::from(3)
        }
    }
}

fn opened(path: &Path) -> Result<Ledger, LedgerError> {
    Ledger::open(path, Arc::new(SystemClock), Arc::new(RandomIds))
}

fn decide(path: &Path, said: &Value) -> Result<(), LedgerError> {
    let ledger = opened(path)?;
    ledger.write(|tx| gate::decide_in(&ledger, tx, said, false))?;
    Ok(())
}

fn keep(path: &Path, wish: Wish) -> Result<(), LedgerError> {
    let ledger = opened(path)?;
    let Wish {
        model,
        suite,
        attempts,
        speed,
    } = wish;
    let speed =
        speed.unwrap_or_else(|| json!({"ttft_ms": null, "tokens_per_second": null, "at_once": []}));
    let exam_id = format!("probe-{}", suite.seed);
    let exam = NewExam {
        exam_id: &exam_id,
        provider_id: &model.provider_id,
        model_id: &model.model_id,
        version: &model.version,
        revision: model.revision.as_deref(),
        quantization: model.quantization.as_deref(),
        suite_sha256: &suite.sha256,
    };
    let attempts: Vec<Attempt> = attempts
        .into_iter()
        .map(|one| Attempt {
            run_id: one.run_id,
            family: one.family,
            exercise: one.exercise,
            why: one.why,
        })
        .collect();
    ledger.write(|tx| {
        let began = ability::begin_in(&ledger, tx, &exam)?;
        let outcome = Outcome {
            suite_version: &suite.version,
            seed: &suite.seed,
            harness_version: "0.1.0",
            speed: &speed,
            attempts: &attempts,
            runs_before: began.runs_before,
            counted_days: 30,
        };
        for attempt in &attempts {
            ability::judged_in(tx, &exam_id, attempt)?;
        }
        ability::finish_in(&ledger, tx, &exam_id, &outcome).map(|_| ())
    })
}
