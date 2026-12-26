//! A job that a run proposes (plan §7.2 "Deferred tools", H9). A run never registers one: `cron.propose` asks the owner and changes nothing. The
//! question holds the whole job and what it does, under the seal of the approvals, and it stays when the run has ended. The yes registers the
//! job in the same transaction, so there is no yes without its job and no job without its yes.
//!
//! The kernel holds two rules here, because they are about rights: only a run that a person asked for proposes a job, so a job never makes
//! another one, and the job may do nothing that the run which proposes it may not.

use crate::app::App;
use crate::errors::KernelError;
use crate::methods::Context;
use crate::methods::trust::visible;
use crate::session::HOME_PROJECT;
use crate::trust::{OWNER, call, system};
use harness_ledger::cron::{MissedRunPolicy, NewJob, OriginKind};
use harness_ledger::sealed_approvals::{self, Row};
use harness_ledger::{Ledger, LedgerError, Space, cron, runs, sessions};
use harness_protocol::contracts_generated::eval_generated::{
    ApprovalDecision, ApprovalKind, ApprovalRecord, ApprovalScope,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, PrincipalKind, SemVer};
use harness_protocol::contracts_generated::run_generated::{TaskContract, ToolClass};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use harness_protocol::validate;
use harness_trust::TrustError;
use harness_trust::approvals::{Action, Approvals, Decider, Effect, JOB, Question, Sealed};
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Decision, Engine, RunRights};
use harness_trust::rules::Verdict;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::path::Path;
use std::time::Duration;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

/// The project under which the descriptions of all jobs are kept (`CRON_PROJECT` in packages/cron/src/execution.ts).
const CRON_PROJECT: &str = "cron";
/// The kind of a job that only sends a text.
const REMIND: &str = "remind";
/// The form of a description that this kernel reads (`BLUEPRINT_FORMAT` in packages/cron/src/blueprint.ts).
const FORMAT: &str = "cron_blueprint/1";
/// A description is a short text. A longer one is refused before it is read.
const LONGEST_DESCRIPTION: u64 = 1 << 20;
/// A proposal waits a day at most, and never longer than until its first moment: a yes after that would begin with a missed run.
const LIFE_MS: i64 = 24 * 3600 * 1000;
/// So many proposals wait at once. A model that proposes more would bury the owner in questions.
const MOST_WAITING: usize = 8;
/// So much of a text stands in the one line that a phone shows. The whole of it is in the question.
const SHOWN: usize = 160;

/// The job as the run wants it. Where it comes from and its number are not for the run to say.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Wanted {
    pub name: String,
    pub trigger: Value,
    pub timezone: String,
    pub blueprint_sha256: String,
    #[serde(default)]
    pub delivery_channel: Option<String>,
    #[serde(default)]
    pub quiet_hours: Option<Value>,
    pub missed_run_policy: MissedRunPolicy,
    pub permissions: Value,
    #[serde(default)]
    pub next_run_utc: Option<String>,
}

impl Wanted {
    fn job(self) -> NewJob {
        NewJob {
            job_id: None,
            name: self.name,
            trigger: self.trigger,
            timezone: self.timezone,
            // A person says yes to each one. Which run has proposed it stays in the record of that yes.
            origin_kind: OriginKind::Human,
            blueprint_sha256: self.blueprint_sha256,
            delivery_channel: self.delivery_channel,
            quiet_hours: self.quiet_hours,
            missed_run_policy: self.missed_run_policy,
            permissions: self.permissions,
            next_run_utc: self.next_run_utc,
        }
    }
}

/// What the answer does, for the store that writes both.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
enum Does {
    Register { job: Box<Wanted> },
    Nothing,
}

/// The run and the job that a question is about. The seal over the question covers both.
fn proposal_of(record: &ApprovalRecord) -> Option<(String, Wanted)> {
    let run_id = record.payload.get("run_id")?.as_str()?;
    let job = serde_json::from_value(record.payload.get("job")?.clone()).ok()?;
    Some((run_id.to_owned(), job))
}

/// Whether an approval asks about a proposed job, as far as its row tells.
#[must_use]
pub fn is_one(record: &ApprovalRecord) -> bool {
    record.scopes.iter().any(|scope| scope.0 == JOB)
}

fn refused(why: &str) -> KernelError {
    TrustError::new(harness_trust::Code::Denied, why).into()
}

/// What the job does, from the store, whole and in the form that the scheduler reads.
fn description(app: &App, sha256: &str) -> Result<Value, KernelError> {
    let blobs = &app.store.blobs;
    let range = blobs.read_range(sha256, CRON_PROJECT, 0, LONGEST_DESCRIPTION)?;
    let wrong = |why: &str| KernelError::contract_rule("/job/blueprint_sha256", why);
    if range.total > LONGEST_DESCRIPTION {
        return Err(wrong("the description of the job is too long"));
    }
    let does: Value = serde_json::from_slice(&range.bytes)
        .map_err(|_| wrong("the description of the job is no JSON"))?;
    if does["format"] != json!(FORMAT) {
        return Err(wrong(
            "this kernel does not know the form of the description",
        ));
    }
    Ok(does)
}

/// The contract that a run of this job would have, as far as it says what the run may do. `null` for a job that only sends a text.
fn contract_of(does: &Value, run: &TaskContract) -> Result<Option<TaskContract>, KernelError> {
    let wrong = |why: &str| KernelError::contract_rule("/job/blueprint_sha256", why);
    match does["kind"].as_str() {
        Some(REMIND) if does["text"].is_string() => return Ok(None),
        // Nobody sits before a job, so it reads, or it works in a copy of its own. The scheduler knows no other mode either.
        Some("task") if matches!(does["mode"].as_str(), Some("plan" | "worktree")) => {}
        _ => return Err(wrong("this kernel does not know this kind of job")),
    }
    let mut members = Map::new();
    for name in [
        "project",
        "goal",
        "acceptance_checks",
        "mode",
        "editable_scope",
        "tool_classes",
        "privacy",
        "caps",
    ] {
        members.insert(name.into(), does[name].clone());
    }
    members.insert("run_id".into(), json!(run.run_id));
    members.insert("session_id".into(), json!(run.session_id));
    members.insert("base_revision".into(), Value::Null);
    members.insert("contract_revision".into(), json!(1));
    let value = Value::Object(members);
    validate("TaskContract", &value).map_err(|error| wrong(&error.to_string()))?;
    serde_json::from_value(value)
        .map(Some)
        .map_err(|error| wrong(&error.to_string()))
}

/// The job does no more than the run that proposes it: in the same project, with the same or fewer kinds of tools and places, and with no more
/// tokens and money for one time.
fn check_rights(
    run: &TaskContract,
    project: &str,
    does: &Value,
    wanted: &Wanted,
) -> Result<(), KernelError> {
    let Some(mut job) = contract_of(does, run)? else {
        if wanted.permissions == json!([]) {
            return Ok(());
        }
        return Err(refused("a job that only sends a text needs no rights"));
    };
    if job.project.project_id != run.project.project_id || job.project.root != project {
        return Err(refused(
            "a run proposes jobs only for the project in which it works",
        ));
    }
    if job.tool_classes.contains(&ToolClass::Cron) {
        return Err(refused("a job never makes another job"));
    }
    // Places count from the project. A run that works in a copy of it has another root, and means the same places.
    job.project.root.clone_from(&run.project.root);
    runs::check_no_wider(run, &job)?;
    let is_more = |own: Option<f64>, limit: Option<f64>| {
        limit.is_some_and(|limit| own.is_none_or(|own| own > limit))
    };
    #[expect(
        clippy::cast_precision_loss,
        reason = "both sides lose the same, and no run has so many tokens"
    )]
    let tokens = |contract: &TaskContract| contract.caps.max_tokens.map(|tokens| tokens as f64);
    if is_more(tokens(&job), tokens(run)) || is_more(job.caps.max_cost_usd, run.caps.max_cost_usd) {
        return Err(refused(
            "a job has no more tokens and no more money than the run that proposes it",
        ));
    }
    Ok(())
}

fn short(text: &str, most: usize) -> String {
    let line = visible(&text.split_whitespace().collect::<Vec<_>>().join(" "));
    if line.chars().count() <= most {
        return line;
    }
    let beginning: String = line.chars().take(most).collect();
    format!("{beginning} …")
}

/// When the job comes, in the words of its row. A surface that knows the calendar says it in better ones.
fn when(wanted: &Wanted) -> String {
    let trigger = &wanted.trigger;
    let own = ["expression", "at_utc", "event"]
        .iter()
        .find_map(|name| trigger[name].as_str());
    let zone = short(&wanted.timezone, 60);
    let first = wanted
        .next_run_utc
        .as_deref()
        .map_or_else(|| "when its event comes".to_owned(), |next| short(next, 40));
    format!("{} in {zone}, first {first}", short(own.unwrap_or("?"), 60))
}

/// The most that a run of the job does and costs, and where its words go, in the one line that every surface shows, also a phone that has no
/// room for the rights.
fn reach(does: &Value, channel: Option<&str>) -> String {
    let most = match (does["kind"].as_str(), does["mode"].as_str()) {
        (Some(REMIND), _) => "it only sends this text",
        (_, Some("plan")) => "it reads and changes nothing",
        _ => "it works in a copy of the project",
    };
    let mut said = most.to_owned();
    if let Some(channel) = channel {
        said = format!("{said}, and what it says goes to {}", short(channel, 60));
    }
    if works(does) {
        let caps = &does["caps"];
        let tokens = caps["max_tokens"].as_i64().map_or_else(
            || "any number of tokens".to_owned(),
            |most| format!("at most {most} tokens"),
        );
        let money = caps["max_cost_usd"]
            .as_f64()
            .map_or_else(|| "any price".to_owned(), |most| format!("${most:.2}"));
        said = format!("{said}; {tokens} and {money} each time");
    }
    said
}

/// Whether the job works, with rights and costs of its own, each time it comes. The other kind only sends its text.
fn works(does: &Value) -> bool {
    does["kind"] != json!(REMIND)
}

/// One line for each right of the job.
fn rights(permissions: &Value) -> Vec<ApprovalScope> {
    let grants = permissions.as_array().into_iter().flatten();
    grants
        .map(|grant| {
            let places = grant["scopes"].as_array().into_iter().flatten();
            let places: Vec<&str> = places.filter_map(Value::as_str).collect();
            let name = grant["permission"].as_str().unwrap_or("?");
            ApprovalScope(short(&format!("{name}: {}", places.join(", ")), 2000))
        })
        .collect()
}

/// What the rules of now say about a proposal of this run, and their version. They are asked over the project itself: the copy in which a run works
/// is gone when the owner answers the next day.
fn judged(
    app: &App,
    run: &TaskContract,
    project: &str,
    name: &str,
) -> Result<(Decision, String), KernelError> {
    let guard = PathGuard::new(Path::new(project))?;
    let rules = app.trust.rules(app.home.root())?;
    let engine = Engine::new(guard, rules, RunRights::of(run))?;
    let decision = engine.check_value(&json!({
        "tool_class": "cron",
        "permission": "cron_register",
        "target": name,
    }));
    if decision.verdict == Verdict::Deny {
        decision.clone().into_result()?;
    }
    Ok((decision, engine.policy_version().to_owned()))
}

/// The proposal as the owner is asked about it. The kernel builds it again when the answer comes, and every difference is a drift.
fn action_of(context: &Context<'_>, run_id: &str, wanted: &Wanted) -> Result<Action, KernelError> {
    let app = context.app;
    let run = runs::get(&app.ledger, run_id)?;
    let contract = &run.contract;
    let session = sessions::get(&app.ledger, &run.session_id)?;
    let project = session
        .repo_root
        .unwrap_or_else(|| contract.project.root.clone());
    let (decision, policy_version) = judged(app, contract, &project, &wanted.name)?;
    let origins = runs::origins(&app.ledger, run_id)?;
    if origins.iter().any(|origin| *origin != OriginId::User) {
        return Err(refused(
            "only a run that a person asked for proposes a job, and a job never makes another one",
        ));
    }
    let does = description(app, &wanted.blueprint_sha256)?;
    check_rights(contract, &project, &does, wanted)?;
    let says = does["goal"].as_str().or_else(|| does["text"].as_str());
    let mut payload = Map::new();
    payload.insert("run_id".into(), json!(run_id));
    payload.insert("job".into(), json!(wanted));
    payload.insert("does".into(), does.clone());
    let mut scopes = vec![ApprovalScope(JOB.into())];
    scopes.extend(rights(&wanted.permissions));
    Ok(Action {
        session_id: contract.session_id.clone(),
        project_id: Id(run.project_id.unwrap_or_else(|| HOME_PROJECT.to_owned())),
        // The question outlives the run: the owner may answer tomorrow, and nobody has to wait for them.
        run_id: None,
        kind: ApprovalKind::ToolExec,
        ring: decision.ring,
        summary: format!(
            "New job \"{}\" ({}; {}): {}",
            short(&wanted.name, 80).replace('"', "'"),
            when(wanted),
            reach(&does, wanted.delivery_channel.as_deref()),
            short(says.unwrap_or("?"), SHOWN)
        ),
        payload,
        principal: Id(OWNER.into()),
        grant_id: None,
        target: project,
        scopes,
        policy_version: SemVer(policy_version),
        base_revision: None,
        eval_receipt_sha256: None,
        critic_receipt_sha256: None,
        issuer: system(),
    })
}

/// How long the owner has for the answer.
fn life(wanted: &Wanted, now_ms: i64) -> Result<Duration, KernelError> {
    let first = wanted.next_run_utc.as_deref();
    let left = match first {
        None => LIFE_MS,
        Some(first) => {
            let first = OffsetDateTime::parse(first, &Rfc3339).map_err(|_| {
                KernelError::contract_rule("/job/next_run_utc", "the first moment is no UTC time")
            })?;
            let first = first.unix_timestamp().saturating_mul(1000);
            first.saturating_sub(now_ms).min(LIFE_MS)
        }
    };
    u64::try_from(left)
        .ok()
        .filter(|left| *left > 0)
        .map(Duration::from_millis)
        .ok_or_else(|| {
            KernelError::contract_rule("/job/next_run_utc", "the first moment of the job is over")
        })
}

/// Asks the owner. While the same proposal of the same run is open it is asked only once.
pub fn ask(context: &Context<'_>, run_id: &str, wanted: &Wanted) -> Result<Question, KernelError> {
    let app = context.app;
    let action = action_of(context, run_id, wanted)?;
    if app.trust.reveals(&Value::Object(action.payload.clone()))? {
        return Err(refused(
            "a stored secret stands in the job; nothing was written down",
        ));
    }
    // One moment for both, so that the question ends with the first moment of the job and not a little after it.
    let now_ms = app.ledger.now_ms();
    let life = life(wanted, now_ms)?;
    // Whatever the ledger would refuse is refused now, and not after the yes.
    cron::check(&app.ledger, &wanted.clone().job())?;
    let approvals = app.trust.approvals()?;
    let waiting = call(|| approvals.pending(now_ms))?.questions;
    let mut jobs = waiting.into_iter().filter(|open| is_one(&open.record));
    let mut others = 0;
    let same = jobs.find(|open| {
        others += 1;
        action.is_what_was_asked(&open.record)
    });
    if let Some(open) = same {
        return Ok(open);
    }
    if others >= MOST_WAITING {
        return Err(refused(
            "too many proposed jobs wait for the owner already; they answer those first",
        ));
    }
    call(|| approvals.create(&action, now_ms, life))
}

/// The answer to such a question, with what it does. A job that works goes on when the phone that has said yes is lost or taken back, and a phone
/// shows only the beginning of what it does. So the yes to it is given at the computer, as the one to a change with new rights (D67). A device of
/// the owner still says no to it, and yes to a job that only sends a text.
pub fn decide(
    context: &Context<'_>,
    approvals: &Approvals,
    decider: &Decider,
    decision: &ApprovalDecision,
) -> Result<Sealed, KernelError> {
    let app = context.app;
    let now_ms = app.ledger.now_ms();
    let answered = call(|| approvals.check_answer(decider, decision, now_ms))?;
    let (now, does) = if answered.is_yes() {
        let (run_id, wanted) =
            proposal_of(answered.question()).ok_or_else(KernelError::internal)?;
        let now = action_of(context, &run_id, &wanted)?;
        if decider.principal.kind != PrincipalKind::Owner && works(&now.payload["does"]) {
            return Err(KernelError::new(
                -32005,
                "ERR_ASKS_FOR_RIGHTS",
                "a job that works by itself keeps its rights, so it is decided at the computer only",
            ));
        }
        let job = Box::new(wanted);
        (Some(now), Does::Register { job })
    } else {
        (None, Does::Nothing)
    };
    let effect = Effect {
        command_id: answered.question().approval_id.clone(),
        kind: JOB.into(),
        value: serde_json::to_value(&does).map_err(|_| KernelError::internal())?,
    };
    call(|| approvals.decide_job(answered, now.as_ref(), &effect, now_ms))
}

/// Writes the answer and the job, in one transaction. A no works on a full disk too.
pub fn write(
    ledger: &Ledger,
    from: &Row,
    to: &Row,
    effect: &Effect,
) -> harness_ledger::Result<bool> {
    let does: Does = serde_json::from_value(effect.value.clone())
        .map_err(|error| LedgerError::Internal(error.to_string()))?;
    match does {
        Does::Register { job } => {
            let job = job.job();
            sealed_approvals::swap_with(ledger, Space::Normal, from, to, |tx| {
                cron::register_in(ledger, tx, &job).map(|_| ())
            })
        }
        Does::Nothing => sealed_approvals::swap_with(ledger, Space::Reserve, from, to, |_| Ok(())),
    }
}
