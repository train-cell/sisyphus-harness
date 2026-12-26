//! The gate of a change (plan §10.3, §11.3, H11). The kernel puts the facts together and starts the gate of its own installation, which
//! reads the runs of the arena itself. Whoever asks names a candidate and a trial, and cannot send a number, a verdict or an answer.

use crate::ability::level_of;
use crate::app::App;
use crate::built_in;
use crate::core_base;
use crate::errors::{KernelError, short};
use crate::exam::last_text;
use crate::kit;
use crate::own_program::{Program, Starts};
use crate::proposed::ring0_of;
use harness_ledger::arena::{Allowance, NewExperiment};
use harness_ledger::evolution::gate::{self, Known};
use harness_ledger::evolution::goods::{Compared, GoodState, Items};
use harness_ledger::evolution::look;
use harness_ledger::evolution::proposals::{Author, Proposal};
use harness_ledger::{Ledger, LedgerError};
use harness_protocol::contracts_generated::artifact_generated::ArtifactKind;
use harness_store::{ErrorCode, StoreError};
use rand::random;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

const GATE: Program = Program {
    file: "python/harness_eval/gate/__main__.py",
    starts: Starts::Python("harness_eval.gate"),
    who: "the gate",
    code: "ERR_GATE_CLOSED",
};
/// The rules belong to the program. The gate says with which rules it has decided, and other ones do not count.
const RULES: &[u8] = include_bytes!("../../../policy/promotion.json");
const FORMAT: &str = "promotion_policy/1";
/// It reads some thousand attempts and draws from them some thousand times.
const LIMIT: Duration = Duration::from_secs(600);
/// What the gate can say instead of an answer: of a change, and of two states.
const NEEDS_OWNER: &str = "ERR_CRITIC_NEEDS_OWNER";
/// The runs say nothing about the two states, for example because the judge has changed since. Other ones have to be made.
const DRIFT_RUNS: &str = "ERR_DRIFT_RUNS";

/// What the kernel itself needs of the rules.
#[derive(Debug, Clone, PartialEq)]
pub struct Rules {
    pub sha256: String,
    /// The shadow, the canary and the way back.
    pub watch: look::Rules,
    pub drift: Drift,
    /// How often the private and the sealed tasks may be looked at.
    pub private: Allowance,
    pub sealed: Allowance,
}

/// When the live state is compared with the last good one.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Drift {
    pub promotions: i64,
    pub days: i64,
    pub most_lost: f64,
}

impl Rules {
    fn read(bytes: &[u8]) -> Option<Self> {
        let rules: Value = serde_json::from_slice(bytes).ok()?;
        let count = |part: &str, name: &str| rules[part][name].as_i64().filter(|one| *one >= 1);
        let share = |part: &str, name: &str| {
            rules[part][name]
                .as_f64()
                .filter(|one| *one > 0.0 && *one <= 0.5)
        };
        let looks = |stage: &str| {
            let number = |name: &str| rules[stage][name].as_i64().filter(|number| *number >= 1);
            Some(Allowance {
                per_candidate: number("looks_per_candidate")?,
                per_batch: number("looks_per_batch")?,
            })
        };
        (rules["format"] == FORMAT).then_some(())?;
        Some(Self {
            sha256: Sha256::digest(bytes)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect(),
            watch: look::Rules {
                share: share("canary", "share")?,
                sessions: count("canary", "sessions")?,
                looks: count("canary", "looks")?,
                days: count("canary", "days")?,
                shadow_sessions: count("shadow", "sessions")?,
                shadow_days: count("shadow", "days")?,
                margin: share("rollback", "margin")?,
                most_growth: rules["rollback"]["most_growth"]
                    .as_f64()
                    .filter(|one| *one >= 1.0)?,
                level: share("rollback", "level")?,
            },
            drift: Drift {
                promotions: count("drift", "promotions")?,
                days: count("drift", "days")?,
                most_lost: share("drift", "most_lost")?,
            },
            private: looks("private")?,
            sealed: looks("sealed")?,
        })
    }
}

/// The rules of this build. Damaged ones let nothing pass.
pub fn rules() -> Result<&'static Rules, KernelError> {
    static READ: OnceLock<Option<Rules>> = OnceLock::new();
    READ.get_or_init(|| Rules::read(RULES))
        .as_ref()
        .ok_or_else(|| GATE.silent("the rules for a promotion are damaged in this build"))
}

/// The rules of a canary, for whoever ends a switch. Damaged ones let nothing begin, and what had begun before ends without them.
pub fn watch() -> Option<&'static look::Rules> {
    rules().ok().map(|rules| &rules.watch)
}

/// The decision about a candidate, from the facts of this moment.
pub fn decide(app: &App, known: &Known, experiment_id: &str) -> Result<Value, KernelError> {
    let facts = facts(app, known)?;
    ask(app, "decide", experiment_id, facts, Map::new())
}

/// What the critic is asked, when the new version has this letter.
pub fn question(
    app: &App,
    known: &Known,
    experiment_id: &str,
    new_is: &str,
) -> Result<String, KernelError> {
    let candidate = &known.proposal.candidate;
    let id = &candidate.artifact_id;
    let version = &candidate.candidate_sha256;
    let new = side(app, id, version)?;
    let old = match &candidate.baseline_sha256 {
        Some(base) => side(app, id, base)?,
        None => {
            let kind = app.store.artifacts.get_manifest(id, version)?.kind;
            built_in_side(app, id, kind)?
        }
    };
    let more = Map::from_iter([
        ("new_is".to_owned(), json!(new_is)),
        ("new".to_owned(), new),
        ("old".to_owned(), old),
    ]);
    let said = ask(app, "question", experiment_id, facts(app, known)?, more)?;
    let goal = said["goal"].as_str();
    goal.map(str::to_owned)
        .ok_or_else(|| GATE.silent("the gate made no question"))
}

/// How the live versions together compare with the last good state, from the runs of an experiment.
pub fn compare_states(
    app: &App,
    experiment_id: &str,
    good: &GoodState,
    live: &Items,
) -> Result<Compared, KernelError> {
    let (registration, runs) = gate::experiment(&app.ledger, experiment_id)?;
    let facts = json!({
        "state_id": good.state_id,
        "good": good.items,
        "live": live,
        "registration": registration.as_ref().map(registered),
        "runs": runs,
    });
    let said = ask(app, "drift", experiment_id, facts, Map::new())?;
    let verdict = serde_json::from_value(said["verdict"].clone());
    let texts = said["code"].as_str().zip(said["text"].as_str());
    let (Ok(verdict), Some((code, text))) = (verdict, texts) else {
        return Err(GATE.silent("the gate compared nothing"));
    };
    Ok(Compared {
        experiment_id: experiment_id.to_owned(),
        verdict,
        code: code.to_owned(),
        reason: short(text),
        difference: said["value"].as_f64(),
    })
}

/// The letter of the new version, by lot.
pub fn drawn() -> &'static str {
    if random::<bool>() { "A" } else { "B" }
}

fn ask(
    app: &App,
    what: &str,
    experiment_id: &str,
    facts: Value,
    mut more: Map<String, Value>,
) -> Result<Value, KernelError> {
    more.insert("do".into(), json!(what));
    more.insert("folder".into(), json!(folder(app, experiment_id)?));
    more.insert("facts".into(), facts);
    let said = GATE.ask(app, &Value::Object(more), "", LIMIT)?;
    let detail = short(said["detail"].as_str().unwrap_or("it did not say why"));
    let undecided = GATE.silent(&format!("the gate did not decide: {detail}"));
    // One that failed before it had its rules can name none. It says why, and nothing else of it counts.
    if said["policy_sha256"].is_null() && said.get("ok").is_none() {
        return Err(undecided);
    }
    if said["policy_sha256"] != rules()?.sha256.as_str() {
        return Err(GATE.silent("the gate has other rules than this kernel. Build it again"));
    }
    if let Some(answer) = said.get("ok") {
        return Ok(answer.clone());
    }
    for known in [NEEDS_OWNER, DRIFT_RUNS] {
        if said["error"] == known {
            return Err(KernelError::new(-32005, known, detail));
        }
    }
    Err(undecided)
}

/// Where the declaration and the runs of a trial lie. No part of the way below the app home is a link.
fn folder(app: &App, experiment_id: &str) -> Result<String, KernelError> {
    let mut place: PathBuf = app.home.root().to_owned();
    for name in ["evals", "trials", experiment_id] {
        place.push(name);
        if !place
            .symlink_metadata()
            .is_ok_and(|found| found.file_type().is_dir())
        {
            return Err(KernelError::from(LedgerError::NotFound(format!(
                "the runs of {experiment_id}"
            ))));
        }
    }
    let text = place.to_str().map(str::to_owned);
    text.ok_or_else(|| GATE.silent("the path of the app home is no text"))
}

/// Everything that only the kernel knows, in the form that `harness_eval.gate.facts` reads.
fn facts(app: &App, known: &Known) -> Result<Value, KernelError> {
    let candidate = &known.proposal.candidate;
    let artifacts = &app.store.artifacts;
    let (id, version) = (&candidate.artifact_id, &candidate.candidate_sha256);
    let base = candidate.baseline_sha256.as_deref();
    let manifest = whole(artifacts.get_manifest(id, version))?;
    let old = match base {
        Some(base) => whole(artifacts.get_manifest(id, base))?,
        None => None,
    };
    let change = whole(artifacts.change(id, base, version))?;
    // The old version alone: every file of it has to be there and to be the same, or nobody can put it back.
    let way_back = match base {
        Some(base) => whole(artifacts.change(id, None, base))?.is_some(),
        None => true,
    };
    let is_live = match &manifest {
        Some(new) if old.is_some() == base.is_some() => {
            core_base::is_in_use(app, base, old.as_ref(), new)?
        }
        _ => artifacts.current(id)?.as_deref() == base,
    };
    let promotion = app.guards.auto_promote.status();
    let redactor = app.trust.redactor()?;
    let fixes: Vec<&Value> = known
        .proposal
        .contract
        .expected_fixes
        .iter()
        .map(|fix| &fix["task_id"])
        .collect();
    Ok(json!({
        "candidate_id": candidate.candidate_id,
        "artifact_id": id,
        "trust_ring": candidate.trust_ring,
        "is_new": base.is_none(),
        "is_core": manifest.as_ref().is_some_and(core_base::is_core),
        "candidate_sha256": version,
        "baseline_sha256": base,
        "ring0": manifest.as_ref().zip(change.as_ref()).map_or_else(Vec::new, |(new, change)| ring0_of(old.as_ref(), new, change)),
        "base_is_live": is_live,
        "is_whole": way_back && manifest.is_some() && change.is_some(),
        "way_back": way_back,
        // Beside each thing stands what it is set to, and a stored secret is not shown, wherever it stands.
        "asks_for": redactor.value(&json!(change.map_or_else(Vec::new, |change| change.asks_for))),
        "expected_fixes": fixes,
        "authors": authors(&app.ledger, &known.proposal)?,
        "is_sealed": promotion.unsealed.is_none(),
        "is_switched_on": promotion.switched_on,
        "conformance": kit::of_now(known.conformance.as_ref()),
        "registration": known.registration.as_ref().map(registered),
        "runs": known.runs,
        "looks": known.looks,
        "critics": critics(app, known)?,
    }))
}

fn registered(found: &NewExperiment) -> Value {
    json!({
        "experiment_id": found.experiment_id, "primary_outcome": found.primary_outcome, "margin": found.margin,
        "max_attempts": found.max_attempts, "scorer_sha256": found.scorer_sha256, "registered_utc": found.registered_utc,
        "candidate_id": found.candidate_id,
    })
}

/// What the store has, or nothing when it is not whole any more. A disk that does not answer is no such thing.
fn whole<T>(found: Result<T, StoreError>) -> Result<Option<T>, KernelError> {
    match found {
        Ok(found) => Ok(Some(found)),
        Err(error) if is_broken(error.code()) => Ok(None),
        Err(error) => Err(error.into()),
    }
}

const fn is_broken(code: ErrorCode) -> bool {
    matches!(
        code,
        ErrorCode::NotFound
            | ErrorCode::ArtifactCorrupt
            | ErrorCode::ArtifactPath
            | ErrorCode::ManifestMismatch
    )
}

/// Every model that wrote a part of it, with its level now.
fn authors(ledger: &Ledger, proposal: &Proposal) -> Result<Vec<Value>, KernelError> {
    let found = proposal.authors.iter().map(|author| {
        Ok(json!({"model_id": author.model_id, "level": level_now(ledger, author)?}))
    });
    found.collect()
}

fn level_now(ledger: &Ledger, model: &Author) -> Result<u8, KernelError> {
    let found = ledger.read(|connection| level_of(connection, model, ledger.now_ms()));
    Ok(found?.0)
}

/// What every critic has said about this version, from the records of their runs. A run whose model is not exactly known has level 0. What
/// stands there counts also when the run was ended or is still working: a no that somebody has cut off is a no.
fn critics(app: &App, known: &Known) -> Result<Vec<Value>, KernelError> {
    let found = known.answers.iter().map(|answered| {
        let level = match &answered.version {
            Some(version) => {
                let model = Author {
                    provider_id: answered.provider_id.clone(),
                    model_id: answered.model_id.clone(),
                    version: version.clone(),
                    quantization: answered.quantization.clone(),
                };
                level_now(&app.ledger, &model)?
            }
            None => 0,
        };
        let authors = &known.proposal.authors;
        let is_correlated = authors
            .iter()
            .any(|author| author.model_id == answered.model_id);
        let project = answered.project_id.as_deref().unwrap_or_default();
        Ok(json!({
            "model_id": answered.model_id, "level": level, "is_correlated": is_correlated,
            "is_of_this_trial": answered.is_of_this_trial, "has_ended": answered.has_ended, "is_whole": answered.is_whole,
            "new_is": answered.new_is, "answer": last_text(app, &answered.last_answer, project)?,
        }))
    });
    found.collect()
}

/// One version for the critic: its files and everything that it asks for. A file that is no text is null there, and a stored secret does not
/// go to the model.
fn side(app: &App, id: &str, version: &str) -> Result<Value, KernelError> {
    let artifacts = &app.store.artifacts;
    let mut files = BTreeMap::new();
    for file in &artifacts.get_manifest(id, version)?.files {
        let bytes = artifacts.read_file(id, version, &file.path.0)?;
        files.insert(file.path.0.clone(), bytes);
    }
    let asks_for = artifacts.change(id, None, version)?.asks_for;
    shown(app, files, &asks_for)
}

/// The same for what is in use before the store has any version of a part. A critic that saw nothing there would know which one is new.
fn built_in_side(app: &App, id: &str, kind: ArtifactKind) -> Result<Value, KernelError> {
    let files = built_in::files_of(&GATE.root()?, id, kind).map_err(|error| {
        GATE.silent(&format!(
            "a part of the program does not read: {}",
            error.kind()
        ))
    })?;
    let asks_for = harness_store::asked_by(&files);
    shown(app, files, &asks_for)
}

fn shown(
    app: &App,
    files: BTreeMap<String, Vec<u8>>,
    asks_for: &[String],
) -> Result<Value, KernelError> {
    let texts = files
        .into_iter()
        .map(|(path, bytes)| (path, json!(String::from_utf8(bytes).ok())));
    let side = json!({"files": Map::from_iter(texts), "asks_for": asks_for});
    Ok(app.trust.redactor()?.value(&side))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn damaged_rules_are_no_rules() {
        assert!(rules().is_ok());
        let read = |change: &dyn Fn(&mut Value)| {
            let mut data: Value = serde_json::from_slice(RULES).unwrap();
            change(&mut data);
            Rules::read(data.to_string().as_bytes())
        };
        assert!(read(&|_| ()).is_some());
        assert_eq!(
            read(&|data| data["format"] = json!("promotion_policy/2")),
            None
        );
        for stage in ["private", "sealed"] {
            for name in ["looks_per_candidate", "looks_per_batch"] {
                for wrong in [json!(0), json!(-1), json!(null), json!("1")] {
                    let found = read(&|data| data[stage][name] = wrong.clone());
                    assert_eq!(found, None, "{stage}.{name} = {wrong}");
                }
            }
        }
        for (part, name) in [
            ("shadow", "sessions"),
            ("shadow", "days"),
            ("canary", "share"),
            ("canary", "sessions"),
            ("canary", "looks"),
            ("canary", "days"),
            ("rollback", "margin"),
            ("rollback", "most_growth"),
            ("rollback", "level"),
            ("drift", "promotions"),
            ("drift", "days"),
            ("drift", "most_lost"),
        ] {
            for wrong in [json!(0), json!(-1), json!(null), json!("1")] {
                let found = read(&|data| data[part][name] = wrong.clone());
                assert_eq!(found, None, "{part}.{name} = {wrong}");
            }
        }
        assert_eq!(Rules::read(&RULES[1..]), None);
    }

    #[test]
    fn the_letter_is_drawn() {
        let drawn: std::collections::BTreeSet<_> = (0..200).map(|_| drawn()).collect();
        assert_eq!(drawn.into_iter().collect::<Vec<_>>(), ["A", "B"]);
    }
}
