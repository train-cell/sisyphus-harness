//! The measurement of a model, held by the kernel (plan Appendix J2, decision 0002 "What a model may do").
//!
//! The kernel draws the seed, hands out one exercise after the other, has the work of each run judged and writes the result. The command
//! line lets the model work and names the run. Everything else comes from the record of that run. A measurement belongs to the
//! connection that began it and ends with it. Its row in the ledger is there from its first moment, so one that is broken off counts.

pub mod examiner;
pub mod order;

use crate::ability::{Evidence, Policy, judge};
use crate::app::App;
use crate::errors::KernelError;
use examiner::{Question, ask, unmeasured};
use harness_ledger::Space;
use harness_ledger::ability::runs::{Wanted, newest_run, shown};
use harness_ledger::ability::{Attempt, Began, ModelRef, NewExam, Outcome, Recorded};
use harness_ledger::ability::{begin_in, finish_in, judged_in, measurements, standing_in};
use harness_ledger::evolution::brake;
use order::{Family, Step};
use rand::random;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// How a model itself can fail. No other end is its doing.
const OWN_FAULTS: [&str; 6] = [
    "repeated_failure",
    "answers_refused",
    "answer_too_large",
    "token_limit",
    "turn_limit",
    "time_limit",
];
/// So much of a reason is kept, in letters.
const MOST_WHY: usize = 500;

/// The model as its server names it, in the form of the contract `AbilityModel`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct Model {
    pub provider_id: String,
    pub model_id: String,
    pub version: String,
    pub revision: Option<String>,
    pub quantization: Option<String>,
}

/// The measurements that go on now.
#[derive(Default)]
pub struct Exams {
    open: Mutex<Vec<Arc<Exam>>>,
}

pub struct Exam {
    pub exam_id: String,
    connection: u64,
    model: Model,
    seed: String,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    steps: Vec<Step>,
    runs_before: i64,
    /// What earlier measurements have shown that count together with this one.
    before: Evidence,
    attempts: Vec<Attempt>,
    /// The exercise that the model works on now.
    given: Option<Given>,
}

struct Given {
    family: String,
    number: u32,
    /// Another way to write an edit gets exercises that have counted already. It proposes a profile and gives no right.
    counts: bool,
    most_tokens: i64,
    most_wall_ms: i64,
    runs_before: i64,
    goal: String,
    /// What was answered. A second question gets the same.
    shown: Value,
}

/// An exercise that has counted already.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Again {
    pub task_family: String,
    pub exercise: u32,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn wrong(path: &str, message: &str) -> KernelError {
    KernelError::contract_rule(path, message)
}

fn rules() -> Result<&'static Policy, KernelError> {
    Policy::built_in().ok_or_else(|| unmeasured(crate::ability::Reason::NoRules.text()))
}

/// A new seed for each measurement. For a debug build a test names a file that has the next one, and so it knows the right answers.
fn new_seed() -> String {
    if cfg!(debug_assertions)
        && let Some(path) = std::env::var_os("HARNESS_EXAM_SEED")
        && let Ok(text) = std::fs::read_to_string(path)
    {
        return text.trim().to_owned();
    }
    let bytes: [u8; 32] = random();
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn steps_of(app: &App, seed: &str, question: Question) -> Result<Vec<Step>, KernelError> {
    let policy = rules()?;
    let told = ask(app, policy, seed, question, json!({}))?;
    let families: Vec<Family> = serde_json::from_value(told["families"].clone())
        .map_err(|_| unmeasured("the examiner did not say what it can ask"))?;
    Ok(order::steps(families, policy))
}

/// What a measurement would ask, after a look whether work can be judged here at all. It begins nothing.
pub fn plan(app: &App) -> Result<Value, KernelError> {
    let policy = rules()?;
    Ok(json!({
        "suite": policy.suite,
        "families": steps_of(app, &new_seed(), Question::Check)?,
    }))
}

impl Exams {
    /// The measurement with this name, for the connection that began it.
    fn of(&self, exam_id: &str, connection: u64) -> Result<Arc<Exam>, KernelError> {
        locked(&self.open)
            .iter()
            .find(|exam| exam.exam_id == exam_id && exam.connection == connection)
            .cloned()
            .ok_or_else(|| {
                let why = "no measurement of this connection has this name, or it was broken off";
                KernelError::new(-32003, "ERR_NOT_FOUND", why)
            })
    }

    /// Whether a connection has a measurement that goes on.
    pub fn is_held_by(&self, connection: u64) -> bool {
        locked(&self.open)
            .iter()
            .any(|exam| exam.connection == connection)
    }

    /// Breaks off what a connection has begun.
    pub fn leave(&self, connection: u64) {
        locked(&self.open).retain(|exam| exam.connection != connection);
    }

    fn remove(&self, exam_id: &str) {
        locked(&self.open).retain(|exam| exam.exam_id != exam_id);
    }

    /// Takes the place of this model. Two measurements at once would disturb each other, and nobody could say which one is the newest.
    fn take(&self, connection: u64, model: Model) -> Result<Arc<Exam>, KernelError> {
        let mut open = locked(&self.open);
        let is_taken = open.iter().any(|exam| {
            exam.model.provider_id == model.provider_id && exam.model.model_id == model.model_id
        });
        if is_taken {
            let why = "this model is being measured already";
            return Err(KernelError::new(-32002, "ERR_ABILITY_BUSY", why));
        }
        let exam = Arc::new(Exam {
            exam_id: format!("exam-{:016x}", random::<u64>()),
            connection,
            model,
            seed: new_seed(),
            state: Mutex::default(),
        });
        open.push(Arc::clone(&exam));
        Ok(exam)
    }

    /// Begins a measurement. From here on the model has no level until this one has its result.
    pub fn begin(&self, app: &App, connection: u64, model: Model) -> Result<Value, KernelError> {
        let exam = self.take(connection, model)?;
        exam.begin(app)
            .inspect_err(|_| self.remove(&exam.exam_id))
            .map(|began| json!({"exam_id": exam.exam_id, "began_at": began.began_at}))
    }

    /// The exercise that comes now, or the one that is still open. `None` when the measurement has all that it needs.
    pub fn next(
        &self,
        app: &App,
        connection: u64,
        exam_id: &str,
        again: Option<&Again>,
    ) -> Result<Value, KernelError> {
        let exam = self.of(exam_id, connection)?;
        let exercise = exam.next(app, again)?;
        Ok(json!({"exercise": exercise}))
    }

    /// Has the work of a run judged, and keeps the verdict.
    pub fn judge(
        &self,
        app: &App,
        connection: u64,
        exam_id: &str,
        run_id: &str,
    ) -> Result<Value, KernelError> {
        let exam = self.of(exam_id, connection)?;
        match exam.judge(app, run_id) {
            Ok(verdict) => Ok(verdict),
            Err(Stopped::Refused(error)) => Err(error),
            Err(Stopped::BrokenOff(why)) => {
                self.remove(exam_id);
                let text = format!("{why}, so this measurement has no result");
                Err(unmeasured(&text))
            }
        }
    }

    /// Writes the result.
    pub fn end(
        &self,
        app: &App,
        connection: u64,
        exam_id: &str,
        speed: &Value,
    ) -> Result<Recorded, KernelError> {
        let exam = self.of(exam_id, connection)?;
        let recorded = exam.end(app, speed)?;
        self.remove(exam_id);
        Ok(recorded)
    }
}

/// Why a run got no verdict.
enum Stopped {
    /// This run does not count, or nobody could judge it now. The exercise stays open.
    Refused(KernelError),
    /// This exercise cannot have a fair verdict any more, and a measurement without it could be no fair result.
    BrokenOff(String),
}

impl From<KernelError> for Stopped {
    fn from(error: KernelError) -> Self {
        Self::Refused(error)
    }
}

impl Exam {
    fn begin(&self, app: &App) -> Result<Began, KernelError> {
        let steps = steps_of(app, &self.seed, Question::Suite)?;
        let policy = rules()?;
        let model = &self.model;
        let new = NewExam {
            exam_id: &self.exam_id,
            provider_id: &model.provider_id,
            model_id: &model.model_id,
            version: &model.version,
            revision: model.revision.as_deref(),
            quantization: model.quantization.as_deref(),
            suite_sha256: &policy.suite.sha256,
        };
        let exact = ModelRef {
            provider_id: new.provider_id,
            model_id: new.model_id,
            version: new.version,
            quantization: new.quantization,
        };
        let ledger = &app.ledger;
        let (began, before) = ledger.write_with(Space::Normal, |tx| {
            let began = begin_in(ledger, tx, &new)?;
            Ok((began, measurements(tx, &exact, new.suite_sha256)?))
        })?;
        let mut state = locked(&self.state);
        state.steps = steps;
        state.before = Evidence::counted(policy, &before, ledger.now_ms());
        state.runs_before = began.runs_before;
        Ok(began)
    }

    fn next(&self, app: &App, again: Option<&Again>) -> Result<Value, KernelError> {
        let policy = rules()?;
        let mut state = locked(&self.state);
        if let Some(given) = &state.given {
            let is_same = again.map_or(given.counts, |again| {
                !given.counts && again.task_family == given.family && again.exercise == given.number
            });
            return if is_same {
                Ok(given.shown.clone())
            } else {
                Err(wrong(
                    "/exam_id",
                    "another exercise is open, and it needs its verdict first",
                ))
            };
        }
        let seen: Vec<order::Seen<'_>> = state
            .attempts
            .iter()
            .map(|one| (one.family.as_str(), one.why.is_none()))
            .collect();
        let coming = order::next(&state.steps, policy, &state.before, &seen);
        let (step, number) = match (coming, again) {
            (None, None) => return Ok(Value::Null),
            (Some(coming), None) => coming,
            (Some(_), Some(_)) => {
                return Err(wrong("/again", "first come the exercises that count"));
            }
            (None, Some(again)) => {
                let has_counted = state
                    .attempts
                    .iter()
                    .any(|one| one.family == again.task_family && one.exercise == again.exercise);
                let step = state
                    .steps
                    .iter()
                    .find(|step| step.name == again.task_family);
                let Some(step) = step.filter(|_| has_counted) else {
                    return Err(wrong("/again", "this exercise has not counted here"));
                };
                (step, again.exercise)
            }
        };
        let wish = json!({"family": step.name, "index": number});
        let made = ask(app, policy, &self.seed, Question::Exercise, wish)?;
        let given = Given::of(
            step,
            number,
            again.is_none(),
            &made,
            newest_run(&app.ledger)?,
        )?;
        let shown = given.shown.clone();
        state.given = Some(given);
        Ok(shown)
    }

    fn judge(&self, app: &App, run_id: &str) -> Result<Value, Stopped> {
        let mut state = locked(&self.state);
        let Some(given) = &state.given else {
            return Err(wrong("/exam_id", "no exercise is open").into());
        };
        let why = match self.graded(app, given, run_id) {
            Ok(why) => why,
            // What counts nowhere does not take the verdicts with it that count.
            Err(Stopped::BrokenOff(why)) if !given.counts => {
                state.given = None;
                let text = format!("{why}. This one does not count, and the measurement goes on");
                return Err(unmeasured(&text).into());
            }
            Err(stopped) => return Err(stopped),
        };
        let verdict = json!({
            "task_family": given.family, "exercise": given.number, "counts": given.counts,
            "passed": why.is_none(), "why": why,
        });
        let attempt = given.counts.then(|| Attempt {
            run_id: run_id.to_owned(),
            family: given.family.clone(),
            exercise: given.number,
            why,
        });
        if let Some(attempt) = &attempt {
            // First on the disk: whoever breaks off now does not get rid of it.
            let write =
                |tx: &harness_ledger::Transaction<'_>| judged_in(tx, &self.exam_id, attempt);
            let written = app.ledger.write_with(Space::Normal, write);
            written.map_err(KernelError::from)?;
        }
        state.attempts.extend(attempt);
        state.given = None;
        Ok(verdict)
    }

    /// What was wrong with the work of a run, or `None` when it is right.
    fn graded(&self, app: &App, given: &Given, run_id: &str) -> Result<Option<String>, Stopped> {
        let policy = rules()?;
        let wanted = Wanted {
            provider_id: &self.model.provider_id,
            model_id: &self.model.model_id,
            version: &self.model.version,
            quantization: self.model.quantization.as_deref(),
            goal: &given.goal,
            most_tokens: given.most_tokens,
            most_wall_ms: given.most_wall_ms,
            runs_before: given.runs_before,
        };
        let seen = shown(&app.ledger, run_id, &wanted).map_err(KernelError::from)?;
        let ended = seen.ended.as_deref().unwrap_or("completed");
        if seen.ended.is_some() && !OWN_FAULTS.contains(&ended) {
            return Err(Stopped::BrokenOff(format!(
                "a run ended with {ended}, and that was not the doing of the model"
            )));
        }
        if let Some(why) = seen.spoiled {
            return Err(Stopped::BrokenOff(why.to_owned()));
        }
        let folder = Path::new(&seen.root)
            .canonicalize()
            .ok()
            .filter(|folder| folder.is_dir());
        let Some(folder) = folder.as_deref().and_then(Path::to_str) else {
            return Err(wrong("/run_id", "the work of this run is not there any more").into());
        };
        let work = json!({
            "family": given.family, "index": given.number, "work": folder,
            "final_text": last_text(app, &seen.last_answer, &seen.project_id)?, "ended": ended, "calls_together": seen.calls_together,
        });
        let said = ask(app, policy, &self.seed, Question::Grade, work)?;
        let Some(is_good) = said["passed"].as_bool() else {
            return Err(unmeasured("the examiner gave no verdict").into());
        };
        Ok((!is_good).then(|| {
            let why = said["why"].as_str().unwrap_or_default().trim();
            let why = if why.is_empty() {
                "it was not right"
            } else {
                why
            };
            why.chars().take(MOST_WHY).collect()
        }))
    }

    fn end(&self, app: &App, speed: &Value) -> Result<Recorded, KernelError> {
        let policy = rules()?;
        let state = locked(&self.state);
        let seen: Vec<order::Seen<'_>> = state
            .attempts
            .iter()
            .map(|one| (one.family.as_str(), one.why.is_none()))
            .collect();
        let is_open = state.given.as_ref().is_some_and(|given| given.counts);
        if is_open || order::next(&state.steps, policy, &state.before, &seen).is_some() {
            return Err(wrong("/exam_id", "there are exercises without a verdict"));
        }
        let outcome = Outcome {
            suite_version: &policy.suite.version,
            seed: &self.seed,
            harness_version: env!("CARGO_PKG_VERSION"),
            speed,
            attempts: &state.attempts,
            runs_before: state.runs_before,
            counted_days: policy.counted_days,
        };
        let ledger = &app.ledger;
        let model = ModelRef {
            provider_id: &self.model.provider_id,
            model_id: &self.model.model_id,
            version: &self.model.version,
            quantization: self.model.quantization.as_deref(),
        };
        let write = |tx: &harness_ledger::Transaction<'_>| {
            let recorded = finish_in(ledger, tx, &self.exam_id, &outcome)?;
            // Whoever passes anew goes on, whatever has failed before (J4).
            let standing = standing_in(tx, &model)?;
            if judge(Some(policy), &standing, ledger.now_ms()).level > 0 {
                let who = (model.provider_id, model.model_id);
                brake::release_in(ledger, tx, Some(who), brake::Why::Measured)?;
            }
            Ok(recorded)
        };
        Ok(ledger.write_with(Space::Normal, write)?)
    }
}

impl Given {
    /// What the examiner has made, in the form that the caller gets. A program that says something else has no exercise.
    fn of(
        step: &Step,
        number: u32,
        counts: bool,
        made: &Value,
        runs_before: i64,
    ) -> Result<Self, KernelError> {
        let broken = || unmeasured("the examiner made no exercise");
        let goal = made["prompt"].as_str().ok_or_else(broken)?.to_owned();
        let files = made["files"].as_object().ok_or_else(broken)?;
        let files: Vec<Value> = files
            .iter()
            .map(|(path, text)| json!({"path": path, "text": text}))
            .collect();
        let shown = json!({
            "task_family": step.name, "exercise": number, "counts": counts, "prompt": goal, "files": files,
            "language": made["language"], "time_limit_s": step.time_limit_s, "token_limit": step.token_limit,
        });
        Ok(Self {
            family: step.name.clone(),
            number,
            counts,
            most_tokens: step.token_limit,
            most_wall_ms: step.time_limit_s.saturating_mul(1_000),
            runs_before,
            goal,
            shown,
        })
    }
}

/// The words of the last answer of a run, as its record has them: the pieces of one message.
pub fn last_text(app: &App, pieces: &[String], project_id: &str) -> Result<String, KernelError> {
    let mut whole = Vec::new();
    for piece in pieces {
        let digest = piece.strip_prefix("evidence://").unwrap_or(piece);
        whole.extend(app.store.blobs.get(digest, project_id)?);
    }
    if whole.is_empty() {
        return Ok(String::new());
    }
    let message: Value = serde_json::from_slice(&whole)
        .map_err(|_| wrong("/run_id", "the last answer of this run does not read"))?;
    let parts = message["content"].as_array().map_or(&[][..], Vec::as_slice);
    let texts: Vec<&str> = parts
        .iter()
        .filter(|part| part["type"] == "text")
        .filter_map(|part| part["text"].as_str())
        .collect();
    Ok(texts.join("\n"))
}
