//! `trust.*` about one action: the answer of the rules, Ring 0 and the secrets of the owner (plan §6.2, §10.7, Appendix B). The
//! kernel fills in everything that a decision rests on from its own records: the contract of the run, the rules, the principal of
//! the connection. A caller brings only the action itself.

use super::guarded::once;
use super::sandbox_settings::SandboxSettings;
use super::{Context, decode, id_param, only_keys};
use crate::errors::KernelError;
use crate::project_folder;
use crate::server_file;
use crate::session::HOME_PROJECT;
use crate::trust::OWNER;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use harness_ledger::cron;
use harness_ledger::runs::{self, Folder, RunRecord};
use harness_protocol::contracts_generated::eval_generated::{
    ApprovalKind, ApprovalRecord, ApprovalScope,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, SemVer};
use harness_protocol::error::{Code, ContractError};
use harness_trust::TrustError;
use harness_trust::approvals::Action;
use harness_trust::paths::{PathGuard, check_ring0_path as judge_path};
use harness_trust::permission::{Decision, Engine, Request, RunRights, Saved};
use harness_trust::rules::Verdict;
use harness_trust::sandbox::{Sandbox, Stop, Warden, git_folders};
use harness_trust::secrets::{
    KeyCommand, Secret, SecretName, SecretStatus, SignedWebhook, verify_webhook,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};

/// How long a command may run when nobody says anything else, and at most.
pub(super) const WALL_MS: u64 = 120_000;
const LONGEST_WALL_MS: u64 = 3_600_000;
/// The same for a job, which goes on when the turn is over: a day at most.
const JOB_WALL_MS: u64 = 8 * 3_600_000;
const LONGEST_JOB_WALL_MS: u64 = 24 * 3_600_000;
/// What a person sees of a long command. The whole of it is in the record.
pub(super) const SHOWN: usize = 300;
/// So much of the name of a project, and of a folder in it.
const NAMED: usize = 60;

/// Everything about a run that a decision needs.
pub(super) struct Judge {
    pub run: RunRecord,
    pub engine: Engine,
    /// The real folder of the project, which is still the one that the run was made for.
    pub folder: Folder,
}

impl Judge {
    /// The rules of now for a run, over its own project and its own rights.
    pub fn of(context: &Context<'_>, run_id: &str) -> Result<Self, KernelError> {
        let app = context.app;
        let run = runs::get(&app.ledger, run_id)?;
        // The guard holds the folder that it has found, and refuses every path when another one is there later.
        let guard = PathGuard::new(Path::new(&run.contract.project.root))?;
        let folder = project_folder::of_run(app, &run, guard.root())?;
        let rules = app.trust.rules(app.home.root())?;
        let engine = Engine::new(guard, rules, RunRights::of(&run.contract))?;
        // Asked again for every action, from the rows: neither the worker nor the contract says for which job a run works.
        let jobs = cron::permissions_above(&app.ledger, run_id)?;
        let engine = jobs.into_iter().fold(engine, Engine::for_job);
        Ok(Self {
            run,
            engine,
            folder,
        })
    }

    /// The files that a command names (`crate::named_files`), and those that the rules have read because it starts them, by their content.
    fn files(
        &self,
        request: &Request,
        decision: &Decision,
        opened: Option<&SandboxSettings>,
    ) -> Map<String, Value> {
        let results = opened.and_then(|opened| opened.results_of(&self.run));
        let mut files = crate::named_files::of(self.engine.guard(), results.as_ref(), request);
        // What was judged is what is bound, also when the file has changed since.
        let started = decision.started.iter();
        files.extend(started.map(|file| (file.name.clone(), json!(file.sha256))));
        files
    }

    pub fn project(&self) -> &str {
        self.run.project_id.as_deref().unwrap_or(HOME_PROJECT)
    }

    /// The command as a person is asked about it, with what the rules have seen in it (`decision`) and with what the owner has opened for every
    /// command. The kernel builds it again right before the command runs, and a difference is a drift.
    pub(super) fn action(
        &self,
        command: &Command,
        to: &Addressee,
        decision: &Decision,
        opened: Option<&SandboxSettings>,
    ) -> Result<Action, KernelError> {
        let contract = &self.run.contract;
        let request = Request::parse(&command.request)?;
        let files = self.files(&request, decision, opened);
        let mut payload = Map::new();
        payload.insert("request".into(), command.request.clone());
        payload.insert("files".into(), Value::Object(files));
        payload.insert("wall_ms".into(), command.wall_ms().into());
        if command.background {
            payload.insert("background".into(), true.into());
        }
        payload.insert("root".into(), contract.project.root.clone().into());
        payload.insert("folder".into(), json!(self.folder));
        payload.insert("mode".into(), json!(contract.mode));
        payload.insert("editable_scope".into(), json!(contract.editable_scope));
        payload.insert(
            "contract_revision".into(),
            contract.contract_revision.into(),
        );
        if let Some(opened) = opened {
            payload.insert("sandbox".into(), json!(opened));
        }
        let base_revision = crate::base::revision(Path::new(&self.folder.path)).map_err(|_| {
            KernelError::new(
                -32002,
                "ERR_STALE_BASE",
                "the revision of the project cannot be read",
            )
        })?;
        Ok(Action {
            session_id: contract.session_id.clone(),
            project_id: Id(self.project().to_owned()),
            run_id: Some(contract.run_id.clone()),
            kind: ApprovalKind::ToolExec,
            ring: decision.ring,
            summary: {
                let text = summary(&contract.project.display_name, &command.request);
                if command.background {
                    job_summary(text, command.wall_ms())
                } else {
                    text
                }
            },
            payload,
            principal: to.principal.clone(),
            grant_id: to.grant_id.clone(),
            target: contract.project.root.clone(),
            scopes: vec![ApprovalScope("process_exec".into())],
            policy_version: SemVer(self.engine.policy_version().to_owned()),
            base_revision,
            eval_receipt_sha256: None,
            critic_receipt_sha256: None,
            issuer: crate::trust::system(),
        })
    }

    /// A question that a review may answer, with what git has of the project now. When that says that something would be lost, or when git does
    /// not answer, it is a question for a person. After a stop nothing starts, so there is nothing to ask.
    pub fn with_saved(&self, context: &Context<'_>, decision: Decision, stop: &Stop) -> Decision {
        if !decision.review_may_answer() {
            return decision;
        }
        let read = (!stop.is_set()).then(|| self.saved(context, stop));
        let read = read.filter(|_| !stop.is_set());
        decision.with_saved(read.unwrap_or_else(|| Ok(Saved::not_read())))
    }

    /// Git runs in the sandbox like every command, because the settings of a project can name programs for it. It only reads.
    fn saved(&self, context: &Context<'_>, stop: &Stop) -> Result<Saved, String> {
        let root = self.engine.guard().root();
        let checkout = crate::base::checkout_of(root).map_err(|error| error.kind().to_string())?;
        let top = checkout.ok_or("the project has no git")?.top;
        let shared = git_folders(top).map_err(|error| error.message().to_owned())?;
        // The project can be a part of what git has. Git starts at its top and looks there for what it leaves out. Only the names below the
        // project come back.
        let around = (root != top).then(|| top.to_path_buf());
        let spec = self
            .engine
            .saved_spec(top, shared, around.into_iter().collect());
        let answer = sandbox(context).and_then(|sandbox| sandbox.run(&spec, stop));
        self.engine
            .saved(top, &answer.map_err(|error| error.message().to_owned())?)
    }
}

/// The folder with the git data of a worktree that lies outside of it, when it really belongs to this worktree. From the sandbox git reads
/// its own parts there and nobody writes (`SandboxSpec::git`).
pub(super) fn shared_git(root: &Path) -> Vec<PathBuf> {
    git_folders(root).unwrap_or_default()
}

/// The sandbox of this machine. Nothing opens the folder of the kernel in it.
pub(super) fn sandbox(context: &Context<'_>) -> Result<Sandbox, TrustError> {
    let sandbox = Sandbox::of_this_machine(Warden::of_this_program()?)?;
    sandbox.also_closed(context.app.home.root())
}

/// A command for the sandbox. Both the question about it and its run have these members.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct Command {
    pub run_id: String,
    pub lease_epoch: i64,
    pub request: Value,
    #[serde(default)]
    pub wall_ms: Option<u64>,
    /// It is a job (`jobs.start`). A yes to a command is no yes to a job, and the other way round.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub background: bool,
}

impl Command {
    pub fn wall_ms(&self) -> u64 {
        let usual = if self.background {
            JOB_WALL_MS
        } else {
            WALL_MS
        };
        self.wall_ms.unwrap_or(usual)
    }

    /// The run is open and the caller holds its lease; the command has a time, and no stored secret stands in it.
    pub fn check(&self, context: &Context<'_>, run: &RunRecord) -> Result<(), KernelError> {
        if run.lease_epoch != self.lease_epoch {
            return Err(KernelError::stale_lease());
        }
        open_run(run)?;
        let (longest, text) = if self.background {
            (LONGEST_JOB_WALL_MS, "a job has a moment to one day")
        } else {
            (LONGEST_WALL_MS, "a command has a moment to one hour")
        };
        if !(1..=longest).contains(&self.wall_ms()) {
            return Err(wrong(Code::SchemaRange, "/wall_ms", text));
        }
        // The text of a command is kept with its approval and shown to people.
        if context.app.trust.reveals(&self.request)? {
            return Err(KernelError::new(
                -32001,
                "ERR_DENIED",
                "a stored secret stands in the command; nothing was written down",
            ));
        }
        Ok(())
    }
}

/// Refuses whatever is asked for a run that has ended.
pub(super) fn open_run(run: &RunRecord) -> Result<(), KernelError> {
    if !runs::is_terminal(run.state) {
        return Ok(());
    }
    let state = serde_json::to_value(run.state).unwrap_or_default();
    Err(harness_ledger::LedgerError::InvalidTransition {
        from: state.as_str().unwrap_or("ended").to_owned(),
        to: "running".into(),
    }
    .into())
}

/// Who may answer a question.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Addressee {
    pub principal: Id,
    pub grant_id: Option<Id>,
}

impl Addressee {
    pub fn owner() -> Self {
        Self {
            principal: Id(OWNER.into()),
            grant_id: None,
        }
    }

    /// Of a question that was asked. Its seal is checked by whoever uses it.
    pub fn of(record: &ApprovalRecord) -> Self {
        Self {
            principal: record.principal.clone(),
            grant_id: record.grant_id.clone(),
        }
    }
}

pub(super) fn wrong(code: Code, path: &str, why: &str) -> KernelError {
    KernelError::params(&ContractError::new(code, path, why))
}

pub(super) fn value_of(value: &impl Serialize) -> Result<Value, KernelError> {
    serde_json::to_value(value).map_err(|_| KernelError::internal())
}

/// Signs that nobody sees, that look like a plain space, or that turn the direction of the text. `UNSEEN` in `packages/tools/src/text.ts`
/// names them by their classes. Signs that Unicode has not given a meaning yet are missing here.
#[rustfmt::skip]
fn is_unseen(sign: char) -> bool {
    sign.is_control() || matches!(sign,
        '\u{a0}' | '\u{ad}' | '\u{34f}' | '\u{600}'..='\u{605}' | '\u{61c}' | '\u{6dd}' | '\u{70f}' | '\u{890}'..='\u{891}' | '\u{8e2}'
        | '\u{115f}'..='\u{1160}' | '\u{1680}' | '\u{17b4}'..='\u{17b5}' | '\u{180b}'..='\u{180f}' | '\u{2000}'..='\u{200f}'
        | '\u{2028}'..='\u{202f}' | '\u{205f}'..='\u{206f}' | '\u{2800}' | '\u{3000}' | '\u{3164}' | '\u{e000}'..='\u{f8ff}'
        | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffc}' | '\u{110bd}' | '\u{110cd}' | '\u{13430}'..='\u{1343f}'
        | '\u{16fe4}' | '\u{1bca0}'..='\u{1bca3}' | '\u{1d159}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{10ffff}')
}

/// Text as a person can read it: each sign without a shape is written as its number.
pub(crate) fn visible(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for sign in text.chars() {
        if is_unseen(sign) {
            out.extend(sign.escape_unicode());
        } else {
            out.push(sign);
        }
    }
    out
}

/// So many signs of a name as a person reads, one after the other. The name stands between quotation marks, so a mark in it gets a `\` before
/// it: whoever names a project or makes a folder chooses the name, and the name must not look like the rest of the question.
pub(super) fn as_it_fits(name: impl Iterator<Item = char>) -> Vec<String> {
    let mut signs = Vec::new();
    let mut length = 0;
    for sign in name {
        let shown = match sign {
            '"' | '\\' => format!("\\{sign}"),
            _ => visible(sign.encode_utf8(&mut [0; 4])),
        };
        length += shown.chars().count();
        if length > NAMED {
            signs.push("…".to_owned());
            break;
        }
        signs.push(shown);
    }
    signs
}

/// The end of a path says more than its beginning.
pub(super) fn end_of_path(path: &str) -> String {
    let mut signs = as_it_fits(path.chars().rev());
    signs.reverse();
    signs.concat()
}

/// A command as one short line for a person, the way `summary` shows it. It says when it does not show all of it.
pub(super) fn command_line(request: &Value) -> String {
    let command = &request["command"];
    let line = command["shell"].as_str().map_or_else(
        || command["argv"].to_string(),
        |text| format!("shell: {text}"),
    );
    let line = visible(&line);
    let length = line.chars().count();
    let shown: String = line.chars().take(SHOWN).collect();
    if length > SHOWN {
        format!("{shown} … and {} more characters", length - SHOWN)
    } else {
        shown
    }
}

/// What the person reads of a job: the same line, with the time that it may take.
fn job_summary(text: String, wall_ms: u64) -> String {
    let hours = wall_ms.div_ceil(3_600_000);
    text.replacen("Run in", &format!("Start a job of up to {hours} h in"), 1)
}

/// What the person reads first. It comes from the request itself and says when it does not show all of it.
fn summary(project: &str, request: &Value) -> String {
    let command = &request["command"];
    let line = command["shell"].as_str().map_or_else(
        || command["argv"].to_string(),
        |text| format!("shell: {text}"),
    );
    let line = visible(&line);
    let project = as_it_fits(project.chars()).concat();
    let folder = request["folder"].as_str().map_or(String::new(), |folder| {
        format!(", folder \"{}\"", end_of_path(folder))
    });
    let length = line.chars().count();
    let shown: String = line.chars().take(SHOWN).collect();
    let rest = if length > SHOWN {
        format!(" … and {} more characters", length - SHOWN)
    } else {
        String::new()
    };
    format!("Run in \"{project}\"{folder}: {shown}{rest}")
}

/// What the rules say about a request. Whether a call of a tool goes to a server of the owner stands in their file, and not in the request.
fn judged(context: &Context<'_>, judge: &Judge, request: &Value) -> Decision {
    match Request::parse(request) {
        Ok(mut request) if request.tool.is_some() => {
            request.is_of_owner = server_file::names(context.app.home.root(), &request);
            judge.engine.check(&request)
        }
        _ => judge.engine.check_value(request),
    }
}

/// `trust.check_permission`: what the rules of now say about an action of a run. Nothing is written down. With `files` the answer also has the
/// files that a command names or starts, with their content as an approval would bind it, so that a review reads the same ones, and git has said
/// what the command would lose. It says too whether the command only reads, for whoever keeps these files before it runs.
pub fn check_permission(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id", "request", "files"])?;
    let judge = Judge::of(context, id_param(params, "run_id")?)?;
    let request = params
        .get("request")
        .ok_or_else(|| wrong(Code::SchemaRequired, "/request", "request is missing"))?;
    let wants_files = match params.get("files") {
        None => false,
        Some(Value::Bool(wanted)) => *wanted,
        Some(_) => return Err(wrong(Code::SchemaType, "/files", "files is true or false")),
    };
    let mut decision = judged(context, &judge, request);
    if wants_files {
        decision = judge.with_saved(context, decision, &Stop::default());
    }
    let mut answer = value_of(&decision)?;
    answer["policy_version"] = json!(judge.engine.policy_version());
    // About what is refused nothing is told, also not which of its files are there.
    if wants_files && decision.verdict != Verdict::Deny {
        let opened = SandboxSettings::of(context, &judge.run)?;
        let request = Request::parse(request)?;
        let files = judge.files(&request, &decision, opened.as_ref());
        answer["only_reads"] = judge.engine.only_reads(&request).into();
        let runs = |name: &str| decision.started.iter().any(|file| file.name == name);
        answer["files"] = files
            .iter()
            .map(|(name, content)| json!({"name": name, "content": content, "runs": runs(name)}))
            .collect();
    }
    Ok(answer)
}

/// `trust.check_ring0_path`: does only a person change this path? A path that cannot be judged counts as one.
pub fn check_ring0_path(_: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["path"])?;
    let path = params
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| wrong(Code::SchemaRequired, "/path", "path is missing"))?;
    let path = Path::new(path);
    // The kernel does not know from where a relative path is meant.
    let judged = if path.is_absolute() {
        judge_path(path)
    } else {
        Err(TrustError::new(
            harness_trust::Code::InvalidInput,
            "a path starts at the root",
        ))
    };
    Ok(match judged {
        Ok(verdict) => json!({
            "is_ring0": verdict.ring0,
            "checkout": verdict.checkout.map(|place| place.to_string_lossy().into_owned()),
            "unclear": null,
        }),
        Err(error) => json!({
            "is_ring0": true,
            "checkout": null,
            "unclear": error.code().as_str(),
        }),
    })
}

fn secret_name(params: &Value) -> Result<SecretName, KernelError> {
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| wrong(Code::SchemaRequired, "/name", "name is missing"))?;
    Ok(SecretName::new(name)?)
}

/// `trust.secret_status`: whether a secret is stored. No method gives its value.
pub fn secret_status(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["name"])?;
    let name = secret_name(params)?;
    let secrets = &context.app.trust.secrets;
    if secrets.open()?.status(&name)? == SecretStatus::Present {
        return Ok(json!({"name": name.as_str(), "is_set": true}));
    }
    Ok(state_of(&name, secrets.has_command(&name)?))
}

/// A key that a program prints counts as set, and the answer says where it is from. The program is not asked for that.
fn state_of(name: &SecretName, has_command: bool) -> Value {
    if has_command {
        json!({"name": name.as_str(), "is_set": true, "from_command": true})
    } else {
        json!({"name": name.as_str(), "is_set": false})
    }
}

/// `trust.secret_set`: the owner gives a secret. The value goes to the store of secrets and nowhere else: not into the answer, the log, an
/// error or the command log, which keeps a digest of each request.
pub fn secret_set(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["name", "value"])?;
    let name = secret_name(params)?;
    let value = params
        .get("value")
        .and_then(Value::as_str)
        .ok_or_else(|| wrong(Code::SchemaRequired, "/value", "value is missing"))?;
    let secret = Secret::new(value.as_bytes().to_vec())?;
    let _one_at_a_time = context.app.trust.one_act();
    context.app.trust.secrets.set(&name, secret)?;
    Ok(json!({"name": name.as_str(), "is_set": true}))
}

#[derive(Serialize, Deserialize)]
struct SecretCommand {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    command_id: Option<String>,
    name: String,
    command: Vec<String>,
}

/// `trust.secret_command`: the owner names a program that prints the key, such as a password manager. It is run once now, while the owner is
/// there, and nothing is stored when it prints no key. The answer says nothing of what it has printed.
pub fn secret_command(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: SecretCommand = decode(params)?;
    let name = SecretName::new(&ask.name)?;
    let command = KeyCommand::new(ask.command)?;
    command.check_apart(&project_folder::of_every_run(context.app)?)?;
    let secrets = &context.app.trust.secrets;
    // Before the act: it can wait for a finger on a sensor, and the acts of the others do not wait with it.
    let printed = secrets.try_out(&name, &command)?;
    once(
        context,
        "trust.secret_command",
        params,
        || Ok(json!({})),
        || {
            secrets.set_command(&name, &command, printed)?;
            Ok(state_of(&name, true))
        },
    )
}

/// `trust.secret_delete`.
pub fn secret_delete(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["name"])?;
    let name = secret_name(params)?;
    once(
        context,
        "trust.secret_delete",
        params,
        || Ok(json!({})),
        || {
            let deleted = context.app.trust.secrets.delete(&name)?;
            Ok(json!({"name": name.as_str(), "deleted": deleted}))
        },
    )
}

#[derive(Serialize, Deserialize)]
struct WebhookAsk {
    name: String,
    id: String,
    timestamp: String,
    body_base64: String,
    signatures: String,
}

/// `trust.webhook_verify`: is this webhook signed with the secret of that name? The answer is yes or no, and nobody learns the secret from
/// it (plan H9, "Standard Webhooks HMAC-SHA256"). Whether the time of the webhook is near now is for the receiver to say.
pub fn webhook_verify(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: WebhookAsk = decode(params)?;
    let name = SecretName::new(&ask.name)?;
    let body = STANDARD.decode(&ask.body_base64).map_err(|_| {
        wrong(
            Code::SchemaFormat,
            "/body_base64",
            "the body is not written in base64",
        )
    })?;
    let webhook = SignedWebhook {
        id: &ask.id,
        timestamp: &ask.timestamp,
        body: &body,
        signatures: &ask.signatures,
    };
    let store = context.app.trust.secrets.open_for(&name)?;
    let is_valid = verify_webhook(store.as_ref(), &name, &webhook)?;
    Ok(json!({"is_valid": is_valid}))
}

/// `trust.redact`: a whole text without the stored secrets of the owner. Whoever cuts a text for a channel asks first, because a secret that
/// lies over a cut is whole in none of the parts. The answer says no more about a guess than any output does.
pub fn redact(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: PlainText = decode(params)?;
    Ok(json!({"text": context.app.trust.redactor()?.text(&ask.text)}))
}

#[derive(Serialize, Deserialize)]
struct PlainText {
    text: String,
}

/// `trust.redact_many`: everything that one answer shows, or the next part of one stream, looked at together, so that the secrets are read
/// once and not for each text. Of the texts only those come back that had a secret, with their places. The pieces are one text that is shown
/// while it is written: a secret that is cut between two of them comes out in neither.
pub fn redact_many(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: ManyTexts = decode(params)?;
    let redactor = context.app.trust.redactor()?;
    let changed: Vec<Value> = ask
        .texts
        .iter()
        .enumerate()
        .filter_map(|(at, text)| {
            let shown = redactor.text(text);
            (shown != *text).then(|| json!({"at": at, "text": shown}))
        })
        .collect();
    let pieces = ask
        .pieces
        .iter()
        .map(|piece| (piece.text.as_str(), piece.is_awaited));
    let (shown, settled) = redactor.pieces(pieces);
    let pieces: Vec<Value> = shown
        .iter()
        .map(|piece| json!({"text": piece.text, "is_holding": piece.is_holding}))
        .collect();
    Ok(json!({"changed": changed, "pieces": pieces, "settled": settled}))
}

#[derive(Serialize, Deserialize)]
struct ManyTexts {
    texts: Vec<String>,
    pieces: Vec<TextPiece>,
}

#[derive(Serialize, Deserialize)]
struct TextPiece {
    text: String,
    is_awaited: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_person_sees_what_a_command_hides() {
        let shell = |text: &str| json!({"command": {"shell": text}});
        let shown = summary("Έργο", &shell("echo καλημέρα\u{202e}fdp.exe\nrm x"));
        assert_eq!(
            shown,
            "Run in \"Έργο\": shell: echo καλημέρα\\u{202e}fdp.exe\\u{a}rm x"
        );
        let argv = summary("p", &json!({"command": {"argv": ["ls", "a b"]}}));
        assert_eq!(argv, r#"Run in "p": ["ls","a b"]"#);
        // The same words delete something else in another folder.
        let below = json!({"command": {"argv": ["rm", "-r", "old"]}, "folder": "αρχείο/src"});
        assert_eq!(
            summary("p", &below),
            r#"Run in "p", folder "αρχείο/src": ["rm","-r","old"]"#
        );
        // Whoever makes a folder chooses its name, and the name must not look like the command.
        let sly = json!({"command": {"argv": ["rm", "x"]}, "folder": r#"src": ["ls"]"#});
        assert_eq!(
            summary("p", &sly),
            r#"Run in "p", folder "src\": [\"ls\"]": ["rm","x"]"#
        );
        let deep =
            json!({"command": {"argv": ["ls"]}, "folder": format!("a/{}end", "b/".repeat(200))});
        assert!(summary("p", &deep).ends_with(r#"b/b/end": ["ls"]"#));
        let mut long = shell(&"\u{200b}".repeat(5000));
        long["folder"] = json!("φ/".repeat(400));
        let long = summary(&"π".repeat(300), &long);
        assert!(
            long.chars().count() <= 500 && long.ends_with("more characters"),
            "{long}"
        );
    }

    /// The same signs as `written` in `packages/tools/src/text.ts`, which writes the command under the summary.
    #[test]
    fn a_sign_without_a_shape_is_written_as_its_number() {
        for hidden in [
            '\u{7}',
            '\u{a0}',
            '\u{ad}',
            '\u{34f}',
            '\u{61c}',
            '\u{115f}',
            '\u{1680}',
            '\u{17b4}',
            '\u{180b}',
            '\u{180f}',
            '\u{2003}',
            '\u{200b}',
            '\u{2028}',
            '\u{202e}',
            '\u{205f}',
            '\u{2060}',
            '\u{2800}',
            '\u{3000}',
            '\u{3164}',
            '\u{e000}',
            '\u{fe0f}',
            '\u{feff}',
            '\u{ffa0}',
            '\u{fff9}',
            '\u{fffc}',
            '\u{16fe4}',
            '\u{1d159}',
            '\u{1d173}',
            '\u{e0100}',
        ] {
            assert_eq!(
                visible(&format!("α{hidden}b")),
                format!("α\\u{{{:x}}}b", u32::from(hidden))
            );
        }
        let usual = "rm -r «παλιό» été 漢字 🎉 ᾧ";
        assert_eq!(visible(usual), usual);
    }
}
