//! A model that was measured, for the tests that need one with a level: its runs are real ones of the kernel, and its result is written by
//! the functions of the ledger, as the kernel does it. How a measurement itself goes stands in `ability_exam.rs`.

use super::machine::{contract, ok, submit};
use super::work::{moves, receipt as run_receipt, token_of, worker};
use super::{Client, Home};
use harness_ledger::ability::{self, Attempt, NewExam, Outcome, PROJECT};
use harness_ledger::{Ledger, RandomIds, SystemClock};
use harness_protocol::canonical_json;
use serde_json::{Value, json};
use std::sync::Arc;

pub const MODEL: &str = "local/qwen:27b";
const FAMILIES: [&str; 3] = ["small_change", "no_solution", "large_change"];
/// So many exercises of each kind decide. Two of them may go wrong.
pub const EACH: u32 = 12;

/// The exercises that the rules of this build name.
pub fn suite() -> Value {
    let policy: Value =
        serde_json::from_str(include_str!("../../../../policy/ability.json")).unwrap();
    policy["suite"].clone()
}

/// A run of the model `MODEL` for a measurement.
pub struct Ran<'a> {
    pub run: &'a str,
    pub goal: &'a str,
    pub root: &'a str,
    /// The most tokens and the most milliseconds.
    pub caps: (i64, i64),
}

/// Lets it begin, name its model and end with a success. Nothing was done in its folder.
pub fn ran(home: &Home, system: &mut Client, ran: &Ran<'_>) {
    let Ran {
        run,
        goal,
        root,
        caps,
    } = ran;
    let session = format!("sess-{run}");
    ok(
        system,
        "ledger.session_create",
        json!({"session_id": session, "surface": "eval", "mode": "ask", "model_profile": MODEL, "project_id": PROJECT}),
    );
    let caps = json!({"max_tokens": caps.0, "max_wall_ms": caps.1});
    let mut wish = contract(run, &session, root, caps);
    wish["project"]["project_id"] = json!(PROJECT);
    wish["goal"] = json!(goal);
    let token = token_of(&json!({"result": submit(system, wish, json!({}))}));
    let mut worker = worker(home, &token);
    ok(&mut worker, "run.append_event", moves(run, "running"));
    let setup = json!({"phase": "setup", "model": MODEL, "model_version": "rev-1", "model_quantization": "Q4"});
    ok(
        &mut worker,
        "run.append_event",
        json!({"run_id": run, "event_type": "status", "payload": setup}),
    );
    // Budget for its one request, as the runtime takes it.
    ok(
        system,
        "guards.reserve",
        json!({"run_id": run, "lease_epoch": 0, "attempt": 1, "provider_id": "local", "model_id": "qwen:27b",
               "tokens_high": 100, "cost_usd_high": 0.0}),
    );
    ok(&mut worker, "run.append_event", moves(run, "verifying"));
    ok(
        &mut worker,
        "run.finish",
        json!({"command_id": format!("end-{run}"), "run_id": run, "receipt": run_receipt(run, "succeeded", None, "passed")}),
    );
}

/// The model has done so many of twelve exercises right, in the order of `FAMILIES`. Gives back the receipt.
pub fn measured(home: &Home, system: &mut Client, prefix: &str, passed: [u32; 3]) -> Value {
    measured_with(home, system, prefix, passed, EACH)
}

/// The same with so many exercises of each kind.
pub fn measured_with(
    home: &Home,
    system: &mut Client,
    prefix: &str,
    passed: [u32; 3],
    each: u32,
) -> Value {
    let suite = suite();
    let digest = suite["sha256"].as_str().unwrap();
    measured_as(home, system, prefix, passed, each, ("rev-1", digest))
}

/// The same for another version of the model, or with other exercises.
pub fn measured_as(
    home: &Home,
    system: &mut Client,
    prefix: &str,
    passed: [u32; 3],
    each: u32,
    (version, suite_sha256): (&str, &str),
) -> Value {
    let mut attempts = Vec::new();
    for (family, good) in FAMILIES.into_iter().zip(passed) {
        for exercise in 0..each {
            let run_id = format!("{prefix}-{family}-{exercise}");
            let goal = format!("The exercise of {run_id}");
            let one = Ran {
                run: &run_id,
                goal: &goal,
                root: "/Users/example/exercise",
                caps: (1_000, 60_000),
            };
            ran(home, system, &one);
            attempts.push(Attempt {
                run_id,
                family: family.into(),
                exercise,
                why: (exercise >= good).then(|| "cases: a value was not right".into()),
            });
        }
    }
    let path = home.path().join("state/ledger.sqlite");
    let ledger = Ledger::open(&path, Arc::new(SystemClock), Arc::new(RandomIds)).unwrap();
    let suite = suite();
    let exam = NewExam {
        exam_id: &format!("exam-{prefix}"),
        provider_id: "local",
        model_id: "qwen:27b",
        version,
        revision: Some(version),
        quantization: Some("Q4"),
        suite_sha256,
    };
    let digits: String = prefix.bytes().map(|byte| format!("{byte:02x}")).collect();
    let recorded = ledger
        .write(|tx| {
            let began = ability::begin_in(&ledger, tx, &exam)?;
            let outcome = Outcome {
                suite_version: suite["version"].as_str().unwrap(),
                seed: &format!("{digits:0<64}"),
                harness_version: "0.1.0",
                speed: &json!({"ttft_ms": null, "tokens_per_second": null, "at_once": []}),
                attempts: &attempts,
                runs_before: began.runs_before,
                counted_days: 30,
            };
            for attempt in &attempts {
                ability::judged_in(tx, exam.exam_id, attempt)?;
            }
            ability::finish_in(&ledger, tx, exam.exam_id, &outcome)
        })
        .unwrap();
    // As it goes over the socket: there a whole number has no point.
    serde_json::from_str(&canonical_json(&recorded.receipt)).unwrap()
}
