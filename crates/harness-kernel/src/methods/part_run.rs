//! `trust.run_part` (plan §12, §10.7, decision D51): the program of a part that the harness has grown answers one question of a run.
//!
//! Nobody asks the owner here: the yes to the change was the yes to exactly these files. So the kernel looks that it is this version and that
//! it still counts, lays the files out from its own store, and builds every word of the command itself. The program can change nothing. It has
//! no network, no home, no key and no other program. It reads its own folder, and the project only when its manifest names that right.
//!
//! A conversation keeps the version with which it began. A version that is taken back, and a part that is put away, end at once, also in the
//! middle of an answer.

use super::rollout::served;
use super::trust::{Judge, open_run, sandbox, wrong};
use super::trust_run::place;
use super::{Context, decode};
use crate::errors::KernelError;
use crate::kit;
use crate::own_program::place::Place;
use harness_ledger::evolution::rollout;
use harness_ledger::runs;
use harness_protocol::contracts_generated::artifact_generated::TrustRing;
use harness_protocol::contracts_generated::organ_generated::{PermissionGrant, PermissionName};
use harness_protocol::contracts_generated::run_generated::ToolClass;
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use harness_protocol::error::Code;
use harness_protocol::reader::{DEFAULT_MAX_BYTES, parse_strict};
use harness_store::OrganState;
use harness_trust::redact::Redactor;
use harness_trust::sandbox::{End, Limits, Outcome, SandboxSpec};
use rand::random;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Duration;

/// The program of a part, and the file in which it says what it needs.
const ENTRY: &str = "entry.mjs";
const MANIFEST: &str = "organ.json";
/// The kit runs a program without its own examples, so a run does the same. A program that wants to can still tell the two apart, for example
/// by the name of its folder. What holds it then are its rights.
const LEFT_OUT: &[&str] = &["cases.json"];
/// The whole of what a right covers.
const WHOLE: &str = ".";
const WALL_MS: u64 = 10_000;
const LONGEST_WALL_MS: u64 = 120_000;
/// An answer is one line for a model. So much of everything that a program says is read.
const MOST_OUTPUT: usize = 1 << 20;
/// For each file that a program writes beside its own.
const MOST_WRITTEN: u64 = 64 << 20;
/// How often somebody looks whether the version still counts.
const TICK: Duration = Duration::from_millis(200);
/// Work of these origins tries versions that nobody has accepted yet.
const TRIES: [OriginId; 4] = [
    OriginId::Test,
    OriginId::EvolveTrial,
    OriginId::GrowthTrial,
    OriginId::EvalRun,
];

#[derive(Deserialize, Serialize)]
struct PartAsk {
    run_id: String,
    lease_epoch: i64,
    artifact_id: String,
    /// The version that the run has read.
    sha256: String,
    input: Value,
    #[serde(default)]
    wall_ms: Option<u64>,
}

/// What a part says about itself. The kit has looked at the rest.
#[derive(Deserialize)]
struct Declared {
    permissions: Vec<PermissionGrant>,
}

impl Declared {
    fn has(&self, permission: PermissionName, scope: &str) -> bool {
        self.permissions.iter().any(|grant| {
            let mut scopes = grant.scopes.iter().map(|one| one.0.as_str());
            grant.permission == permission && scopes.any(|one| one == scope || one == WHOLE)
        })
    }

    /// The kit refuses this too, and work that tries a version comes here without the kit.
    fn names_a_folder(&self) -> bool {
        self.permissions.iter().any(|grant| {
            matches!(
                grant.permission,
                PermissionName::FsRead | PermissionName::FsWrite
            ) && grant.scopes.iter().any(|one| one.0 != WHOLE)
        })
    }
}

fn denied(why: &str) -> KernelError {
    KernelError::new(-32001, "ERR_DENIED", why)
}

/// The version does not count any more.
fn withdrawn(why: &str) -> KernelError {
    KernelError::new(-32001, "ERR_PART_WITHDRAWN", why)
}

const PUT_AWAY: &str = "this part is put away";
const TAKEN_BACK: &str = "this version was taken back";
const OTHER_RULES: &str = "the rules changed while the part worked; ask again";

/// `trust.run_part`. It changes nothing, so a call that was cut off can simply be made again.
pub fn run_part(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: PartAsk = decode(params)?;
    let app = context.app;
    if !(1..=LONGEST_WALL_MS).contains(&ask.wall_ms.unwrap_or(WALL_MS)) {
        let why = "a part has a moment to two minutes";
        return Err(wrong(Code::SchemaRange, "/wall_ms", why));
    }
    if app.trust.reveals(&ask.input)? {
        return Err(denied("a stored secret stands in the input"));
    }
    ready(context, &ask)?;
    // Two calls of one run may say the same at the same time.
    let call = format!("part/{:016x}", random::<u64>());
    let entry = app.guards.enter(&ask.run_id, ask.lease_epoch, &call)?;
    let _place = place(context, &ask.run_id, &entry)?;
    // Whoever has waited is asked again.
    let ready = ready(context, &ask)?;
    let silent = |error: &std::io::Error| kit::no_place(error);
    let folder = Place::with_a_short_name(&app.home).map_err(|error| silent(&error))?;
    let part = folder.path().join("part");
    let laid = kit::lay_out(app, &ask.artifact_id, &ask.sha256, &part, LEFT_OUT);
    let files = laid.map_err(|error| or_put_away(context, &ask, error))?;
    let spec = spec(&ask, &ready, &part, &json!(files))?;
    let prepared = sandbox(context)?.prepare(&spec, &entry.stop)?;
    let (outcome, ended) = std::thread::scope(|scope| {
        let (over, is_over) = mpsc::channel::<()>();
        let stop = entry.stop.clone();
        let works = scope.spawn(move || {
            let outcome = prepared.run(&stop);
            drop(over);
            outcome
        });
        let mut ended = None;
        while is_over.recv_timeout(TICK) == Err(RecvTimeoutError::Timeout) {
            if ended.is_none()
                && let Err(why) = still_counts(context, &ask, &ready)
            {
                entry.stop.now();
                ended = Some(why);
            }
        }
        (works.join(), ended)
    });
    // What a program still said after its version was taken back counts for nothing.
    if let Some(why) = ended {
        return Err(why);
    }
    still_counts(context, &ask, &ready)?;
    let outcome = outcome.map_err(|_| KernelError::internal())?;
    // A part that reads the project reads the settings of its git too.
    let redactor = context
        .app
        .trust
        .redactor_of(ready.judge.engine.guard().root())?;
    Ok(answer(&redactor, &outcome?))
}

/// A run that may ask a part, and what the part may do in it.
struct Ready {
    judge: Judge,
    declared: Declared,
}

/// Everything that can refuse the question.
fn ready(context: &Context<'_>, ask: &PartAsk) -> Result<Ready, KernelError> {
    let app = context.app;
    let judge = Judge::of(context, &ask.run_id)?;
    if judge.run.lease_epoch != ask.lease_epoch {
        return Err(KernelError::stale_lease());
    }
    open_run(&judge.run)?;
    app.guards.allow_command(&app.ledger, &ask.run_id)?;
    if !judge.run.contract.tool_classes.contains(&ToolClass::Shell) {
        return Err(denied(
            "the contract of this run does not let it start a program",
        ));
    }
    let declared = declared(context, ask).map_err(|error| or_put_away(context, ask, error))?;
    if declared.has(PermissionName::FsRead, WHOLE) {
        let engine = judge.engine.clone().for_organ(declared.permissions.clone());
        let wish = json!({"permission": "fs_read", "tool_class": "shell", "paths": [WHOLE]});
        engine.check_value(&wish).into_result()?;
    }
    Ok(Ready { judge, declared })
}

/// The owner can put a part away between two looks at it. What is missing then is missing for this reason, and not for the one that the look
/// after it finds.
fn or_put_away(context: &Context<'_>, ask: &PartAsk, error: KernelError) -> KernelError {
    let state = context.app.store.artifacts.organ_state(&ask.artifact_id);
    match state {
        Ok(OrganState::Live) | Err(_) => error,
        Ok(_) => withdrawn(PUT_AWAY),
    }
}

/// What the version says about itself, when it is one that this run may ask.
fn declared(context: &Context<'_>, ask: &PartAsk) -> Result<Declared, KernelError> {
    let artifacts = &context.app.store.artifacts;
    if !matches!(artifacts.organ_state(&ask.artifact_id)?, OrganState::Live) {
        return Err(withdrawn(PUT_AWAY));
    }
    if !is_a_trial(context, &ask.run_id)? {
        let served = served(context, &ask.run_id)?;
        let mut own = served.into_iter().filter(|one| one.arm != "shadow");
        let version = match own.find(|one| one.artifact_id == ask.artifact_id) {
            Some(own) => own.sha256,
            None => artifacts.current(&ask.artifact_id)?,
        };
        if version.as_deref() != Some(ask.sha256.as_str()) {
            return Err(KernelError::new(
                -32002,
                "ERR_STALE_BASE",
                "this run works with another version of the part",
            ));
        }
    }
    let manifest = artifacts.get_manifest(&ask.artifact_id, &ask.sha256)?;
    let has = |name: &str| manifest.files.iter().any(|file| file.path.0 == name);
    if manifest.ring != TrustRing::Ring2b || !has(ENTRY) || !has(MANIFEST) {
        return Err(KernelError::contract_rule(
            "/artifact_id",
            "this part has no program that a run can ask",
        ));
    }
    let said = artifacts.read_file(&ask.artifact_id, &ask.sha256, MANIFEST)?;
    let declared: Declared = serde_json::from_slice(&said)
        .map_err(|_| KernelError::contract_rule("/artifact_id", "its organ.json does not read"))?;
    if !declared.has(PermissionName::ProcessExec, ENTRY) {
        return Err(denied("the part does not declare that its program runs"));
    }
    if declared.names_a_folder() {
        return Err(denied(
            "the sandbox gives a part the whole project or nothing of it",
        ));
    }
    Ok(declared)
}

/// Work that tries something never counts as use, and nobody has accepted what it tries.
fn is_a_trial(context: &Context<'_>, run_id: &str) -> Result<bool, KernelError> {
    let origins = runs::origins(&context.app.ledger, run_id)?;
    Ok(origins.iter().any(|origin| TRIES.contains(origin)))
}

/// Asked again and again while the program works.
fn still_counts(context: &Context<'_>, ask: &PartAsk, ready: &Ready) -> Result<(), KernelError> {
    let app = context.app;
    if (context.is_gone)() {
        return Err(KernelError::paused("nobody waits for this answer any more"));
    }
    let artifacts = &app.store.artifacts;
    if !matches!(artifacts.organ_state(&ask.artifact_id)?, OrganState::Live) {
        return Err(withdrawn(PUT_AWAY));
    }
    let (id, sha256) = (&ask.artifact_id, &ask.sha256);
    let is_live = artifacts.current(id)?.as_ref() == Some(sha256);
    let is_taken_back = |connection: &_| rollout::was_taken_back_on(connection, id, sha256);
    if !is_live && !is_a_trial(context, &ask.run_id)? && app.ledger.read(is_taken_back)? {
        return Err(withdrawn(TAKEN_BACK));
    }
    // A program that reads the project got the rules of the moment when it began. With other ones it might read what is closed now.
    if ready.declared.has(PermissionName::FsRead, WHOLE)
        && Judge::of(context, &ask.run_id)?.engine.policy_version()
            != ready.judge.engine.policy_version()
    {
        return Err(withdrawn(OTHER_RULES));
    }
    Ok(())
}

/// The command and everything that it may reach.
fn spec(
    ask: &PartAsk,
    ready: &Ready,
    part: &Path,
    files: &Value,
) -> Result<SandboxSpec, KernelError> {
    let declared = &ready.declared;
    let engine = ready
        .judge
        .engine
        .clone()
        .for_organ(declared.permissions.clone());
    let root = engine.guard().root().to_path_buf();
    let reads = declared.has(PermissionName::FsRead, WHOLE);
    let writes = declared.has(PermissionName::FsWrite, WHOLE);
    let below = |right: &str, folder: &Path| format!("--allow-fs-{right}={}/*", folder.display());
    let mut words = vec![
        kit::node()?.to_string_lossy().into_owned(),
        "--permission".to_owned(),
        below("read", part),
    ];
    if reads {
        words.push(below("read", &root));
    }
    if writes {
        words.push(below("write", part));
    }
    let host = kit::host()?;
    words.extend(["--input-type=module", "-e", &host, "--", ENTRY].map(str::to_owned));
    let mut spec = engine.reader_spec(words, WHOLE);
    spec.project.push(part.to_path_buf());
    spec.folder = part.to_path_buf();
    // It writes only beside its own files, and that folder goes with the answer.
    if writes {
        spec.writable.push(part.to_path_buf());
    }
    let input = json!({"files": files, "input": ask.input, "project": reads.then_some(root)});
    spec.input = input.to_string().into_bytes();
    let wall = Duration::from_millis(ask.wall_ms.unwrap_or(WALL_MS));
    spec.limits = Limits {
        wall,
        grace: Duration::from_secs(1),
        output_bytes: MOST_OUTPUT,
        cpu_seconds: wall.as_secs().saturating_add(1),
        file_bytes: MOST_WRITTEN,
        ..Limits::default()
    };
    Ok(spec)
}

/// The host prints its answer as the last line and ends with 0. A program that was stopped or has crashed has given none, whatever it had
/// printed before.
fn answer(redactor: &Redactor, outcome: &Outcome) -> Value {
    let (end, said) = match outcome.end {
        End::Exited(0) => ("exited", last_line(&outcome.stdout)),
        End::Exited(_) => ("exited", None),
        End::Signal(_) => ("signal", None),
        End::Deadline => ("deadline", None),
        End::OutputLimit => ("output_limit", None),
        End::Stopped => ("stopped", None),
    };
    let said = match (said, outcome.end) {
        (Some(said), _) => redactor.value(&said),
        (None, End::Deadline) => {
            json!({"code": "ERR_NO_END", "message": "the program did not end in time"})
        }
        (None, _) => json!({"code": "ERR_NO_ANSWER", "message": "the program gave no answer"}),
    };
    let word = |name: &str| said[name].as_str().unwrap_or_default();
    let refusal = json!({"code": word("code"), "message": word("message")});
    let is_answer = said["ok"] == true;
    json!({
        "end": end,
        "answer": if is_answer { said["answer"].clone() } else { Value::Null },
        "refusal": if is_answer { Value::Null } else { refusal },
        "duration_ms": u64::try_from(outcome.duration.as_millis()).unwrap_or(u64::MAX),
    })
}

/// Read as strictly as a client reads the answer of the kernel: a line that it does not read ends its connection. In the answer the value
/// stands one level deeper than in the line of the program.
fn last_line(stdout: &[u8]) -> Option<Value> {
    let text = std::str::from_utf8(stdout).ok()?;
    let line = text.trim_end().rsplit('\n').next()?;
    let Value::Array(all) = parse_strict(&format!("[{line}]"), DEFAULT_MAX_BYTES).ok()? else {
        return None;
    };
    let [said] = <[Value; 1]>::try_from(all).ok()?;
    said["ok"].is_boolean().then_some(said)
}
