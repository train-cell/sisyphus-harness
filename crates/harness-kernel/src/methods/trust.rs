//! `trust.*` about one action: the answer of the rules, Ring 0 and the secrets of the owner (plan §6.2, §10.7, Appendix B). The
//! kernel fills in everything that a decision rests on from its own records: the contract of the run, the rules, the principal of
//! the connection. A caller brings only the action itself.

use super::guarded::once;
use super::sandbox_settings::SandboxSettings;
use super::{Context, id_param, only_keys};
use crate::errors::KernelError;
use crate::project_folder;
use crate::session::HOME_PROJECT;
use crate::trust::OWNER;
use harness_ledger::runs::{self, Folder, RunRecord};
use harness_protocol::contracts_generated::eval_generated::{
    ApprovalKind, ApprovalRecord, ApprovalScope,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, SemVer};
use harness_protocol::error::{Code, ContractError};
use harness_trust::TrustError;
use harness_trust::approvals::{Action, STEPS};
use harness_trust::paths::{PathGuard, check_ring0_path as judge_path};
use harness_trust::permission::{Decision, Engine, Request, RunRights, Saved};
use harness_trust::rules::Verdict;
use harness_trust::sandbox::{Sandbox, Stop, Warden, git_folders};
use harness_trust::secrets::{Secret, SecretName, SecretStatus};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::path::Path;

/// How long a command may run when nobody says anything else, and at most.
const WALL_MS: u64 = 120_000;
const LONGEST_WALL_MS: u64 = 3_600_000;
/// What a person sees of a long command. The whole of it is in the record.
const SHOWN: usize = 300;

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
    pub fn action(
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
        payload.insert(STEPS.into(), json!(decision.steps));
        payload.insert("files".into(), Value::Object(files));
        payload.insert("wall_ms".into(), command.wall_ms().into());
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
            summary: summary(&contract.project.display_name, &command.request),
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
        let mut data = git_folders(top).map_err(|error| error.message().to_owned())?;
        // The project can be a part of what git has. Git starts at its top and looks there for what it leaves out. Only the names below the
        // project come back.
        if root != top {
            data.push(top.to_path_buf());
        }
        let spec = self.engine.saved_spec(top, data);
        let answer = sandbox(context).and_then(|sandbox| sandbox.run(&spec, stop));
        self.engine
            .saved(top, &answer.map_err(|error| error.message().to_owned())?)
    }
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
}

impl Command {
    pub fn wall_ms(&self) -> u64 {
        self.wall_ms.unwrap_or(WALL_MS)
    }

    /// The run is open and the caller holds its lease; the command has a time, and no stored secret stands in it.
    pub fn check(&self, context: &Context<'_>, run: &RunRecord) -> Result<(), KernelError> {
        if run.lease_epoch != self.lease_epoch {
            return Err(KernelError::stale_lease());
        }
        open_run(run)?;
        if !(1..=LONGEST_WALL_MS).contains(&self.wall_ms()) {
            return Err(wrong(
                Code::SchemaRange,
                "/wall_ms",
                "a command has a moment to one hour",
            ));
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

/// Text as a person can read it: what has no shape on a screen, or turns the direction of the text, is written as its number.
pub(super) fn visible(text: &str) -> String {
    let is_hidden = |c: char| {
        c.is_control()
            || matches!(c, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
                | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e007f}')
    };
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if is_hidden(c) {
            out.extend(c.escape_unicode());
        } else {
            out.push(c);
        }
    }
    out
}

/// What the person reads first. It comes from the request itself and says when it does not show all of it.
fn summary(project: &str, request: &Value) -> String {
    let command = &request["command"];
    let line = command["shell"].as_str().map_or_else(
        || command["argv"].to_string(),
        |text| format!("shell: {text}"),
    );
    let (project, line) = (visible(project), visible(&line));
    let project: String = project.chars().take(80).collect();
    let length = line.chars().count();
    let shown: String = line.chars().take(SHOWN).collect();
    let rest = if length > SHOWN {
        format!(" … and {} more characters", length - SHOWN)
    } else {
        String::new()
    };
    format!("Run in {project}: {shown}{rest}")
}

/// `trust.check_permission`: what the rules of now say about an action of a run. Nothing is written down. With `files` the answer also has the
/// files that a command names or starts, with their content as an approval would bind it, so that a review reads the same ones, and git has said
/// what the command would lose.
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
    let mut decision = judge.engine.check_value(request);
    if wants_files {
        decision = judge.with_saved(context, decision, &Stop::default());
    }
    let mut answer = value_of(&decision)?;
    answer["policy_version"] = json!(judge.engine.policy_version());
    // About what is refused nothing is told, also not which of its files are there.
    if wants_files && decision.verdict != Verdict::Deny {
        let opened = SandboxSettings::of(context, &judge.run)?;
        let files = judge.files(&Request::parse(request)?, &decision, opened.as_ref());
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
    let status = context.app.trust.secrets.open()?.status(&name)?;
    Ok(json!({"name": name.as_str(), "is_set": status == SecretStatus::Present}))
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
            let deleted = context.app.trust.secrets.open()?.delete(&name)?;
            Ok(json!({"name": name.as_str(), "deleted": deleted}))
        },
    )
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
            "Run in Έργο: shell: echo καλημέρα\\u{202e}fdp.exe\\u{a}rm x"
        );
        let argv = summary("p", &json!({"command": {"argv": ["ls", "a b"]}}));
        assert_eq!(argv, r#"Run in p: ["ls","a b"]"#);
        let long = summary(&"π".repeat(300), &shell(&"\u{200b}".repeat(5000)));
        assert!(
            long.chars().count() <= 500 && long.ends_with("more characters"),
            "{long}"
        );
    }
}
