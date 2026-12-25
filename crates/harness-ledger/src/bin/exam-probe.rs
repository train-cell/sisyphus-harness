//! A finished measurement for the tests that need a model with a level. A whole measurement has 40 exercises and takes minutes, and only the
//! kernel makes it (decision 0002, "What a model may do"). No package has this program: whoever can start it can write the file anyway.
//!
//! Usage: `exam-probe <ledger file>`, with one JSON object on stdin: `model` (an `AbilityModel`), `suite` (version, sha256, seed) and
//! `attempts` (`run_id`, `family`, `exercise`, `why`), and if the test needs one a `speed` (an `AbilitySpeed`). The runs are there already.
//! Exit status: 0 done, 2 bad words, 3 refused.

use harness_ledger::ability::{self, Attempt, NewExam, Outcome};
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
    let is_read = std::io::stdin().read_to_string(&mut text).is_ok();
    let ([path], true) = (words.as_slice(), is_read) else {
        eprintln!("usage: exam-probe <ledger file>, with JSON on stdin");
        return ExitCode::from(2);
    };
    let wish = match serde_json::from_str(&text) {
        Ok(wish) => wish,
        Err(error) => {
            eprintln!("this is no measurement: {error}");
            return ExitCode::from(2);
        }
    };
    match keep(Path::new(path), wish) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{}: {error}", error.code());
            ExitCode::from(3)
        }
    }
}

fn keep(path: &Path, wish: Wish) -> Result<(), LedgerError> {
    let ledger = Ledger::open(path, Arc::new(SystemClock), Arc::new(RandomIds))?;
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
