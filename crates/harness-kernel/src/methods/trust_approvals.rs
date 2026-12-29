//! `trust.approval_*` and `trust.device_*` (plan Appendix A and B): a question reaches one person, who answers it over a connection of their own,
//! at this computer or on a device that the owner lets act for the owner.

use super::guarded::{once, once_with};
use super::sandbox_settings::SandboxSettings;
use super::trust::{Addressee, Command, Judge, value_of, visible, wrong};
use super::{Context, decode, file_questions, id_param, only_keys, place_run, tool_programs};
use crate::change_answers;
use crate::errors::KernelError;
use crate::proposed_jobs;
use crate::session::Principal;
use crate::trust::{call, owner};
use harness_ledger::{Ledger, Space, devices, flags, runs, sealed_approvals};
use harness_protocol::contracts_generated::eval_generated::{
    ApprovalDecision, ApprovalDecisionKind, ApprovalRecord, ApprovalStatus,
};
use harness_protocol::contracts_generated::rpc_generated::Id;
use harness_protocol::contracts_generated::run_generated::{RunMode, ToolClass};
use harness_protocol::error::Code;
use harness_protocol::validate;
use harness_trust::TrustError;
use harness_trust::approvals::{Decider, DeviceToken, PROGRAM, Question, Review, Sealed};
use harness_trust::rules::Verdict;
use harness_trust::sandbox::Stop;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::MutexGuard;
use std::time::Duration;

/// How long a question waits for its answer.
const LIFE_MS: u64 = 15 * 60 * 1000;
const LONGEST_LIFE_MS: u64 = 7 * 24 * 3600 * 1000;

/// A question, with the devices that may answer it now instead of the owner: they were in the list when it was asked, and they still act for
/// the owner (`acting`). A server shows a phone the questions that name it, so one whose right was taken back is named no more.
pub(super) fn question(question: &Question, acting: &[Id]) -> Result<Value, KernelError> {
    let named = question.record.owner_devices().iter();
    let able: Vec<&Id> = named.filter(|device| acting.contains(device)).collect();
    Ok(json!({
        "approval": value_of(&question.record.record)?,
        "short_code": question.short_code,
        "owner_devices": able,
    }))
}

#[derive(Debug, Serialize, Deserialize)]
struct CreateAsk {
    #[serde(flatten)]
    command: Command,
    /// What a tool is about to do to the files of the request.
    #[serde(default)]
    change: Option<file_questions::Change>,
    #[serde(default)]
    life_ms: Option<u64>,
    /// A paired device that answers instead of the owner at this computer.
    #[serde(default)]
    device_id: Option<String>,
}

/// `trust.approval_create`: asks a person about a command, or about files, that the rules do not allow by themselves. The same question is asked once: while it
/// is open the first one is the answer, and there are never two answers for one action. A person can always answer: what a review has said about
/// it before is void from now on. When a person has said yes to exactly this and nobody has used it, that yes is the answer.
pub fn approval_create(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let mut ask: CreateAsk = decode(params)?;
    let app = context.app;
    // A question about another place has one form, and the kernel gives it that form.
    let place = place_run::place_of(context, &mut ask.command)?;
    let judge = Judge::of(context, &ask.command.run_id)?;
    ask.command.check(context, &judge.run)?;
    let decision = judge.engine.check_value(&ask.command.request);
    // A program that gets a key runs outside of the sandbox, so no rule is enough for it.
    let program = tool_programs::program_of(context, &ask.command.request)?;
    match decision.verdict {
        Verdict::Ask => {}
        Verdict::Deny => {
            decision.clone().into_result()?;
        }
        Verdict::Allow if program.is_some() => {}
        Verdict::Allow => {
            return Err(KernelError::contract_rule(
                "/request",
                "the rules allow this, so there is nothing to ask",
            ));
        }
    }
    let files = file_questions::of(context, &judge, &ask.command, ask.change.as_ref())?;
    if ask.command.request.get("command").is_none() && files.is_none() {
        return Err(KernelError::contract_rule(
            "/request/command",
            "this build uses an approval only for a command and for files",
        ));
    }
    // No file is read or written in the sandbox.
    let opened = match &files {
        Some(_) => None,
        None => SandboxSettings::of(context, &judge.run)?,
    };
    let to = match &ask.device_id {
        None => Addressee::owner(),
        Some(device_id) => {
            check_device(&app.ledger, device_id)?;
            Addressee {
                principal: Id(device_id.clone()),
                grant_id: Some(Id(device_id.clone())),
            }
        }
    };
    let life_ms = ask.life_ms.unwrap_or(LIFE_MS);
    if !(1..=LONGEST_LIFE_MS).contains(&life_ms) {
        return Err(wrong(
            Code::SchemaRange,
            "/life_ms",
            "a question waits between a moment and seven days",
        ));
    }
    let life = Duration::from_millis(life_ms);
    once(
        context,
        "trust.approval_create",
        params,
        || Ok(json!({})),
        || {
            let mut action = judge.action(&ask.command, &to, &decision, opened.as_ref())?;
            if let Some(place) = &place {
                place_run::bind(&mut action, place, &ask.command)?;
            }
            if let Some(program) = &program {
                tool_programs::bind(&mut action, program, &ask.command.request);
            }
            if let Some(files) = &files {
                files.bind(&mut action, &judge.run.contract.project.display_name);
            }
            let approvals = app.trust.approvals()?;
            let now_ms = app.ledger.now_ms();
            let is_same = |record: &ApprovalRecord| {
                record.run_id == action.run_id && record.payload == action.payload
            };
            let acting = call(|| approvals.owner_devices())?;
            let waiting = call(|| approvals.pending(now_ms))?;
            if let Some(open) = waiting.questions.iter().find(|open| is_same(&open.record)) {
                return if Addressee::of(&open.record) == to {
                    question(open, &acting)
                } else {
                    Err(taken("this question waits for somebody else already"))
                };
            }
            let answered = call(|| approvals.before_asking(&action, now_ms))?;
            let asked = match answered {
                Some(answered) => answered,
                None => {
                    if let Some(files) = &files {
                        files.keep(context, judge.project())?;
                    }
                    call(|| approvals.create(&action, now_ms, life))?
                }
            };
            question(&asked, &acting)
        },
    )
}

/// The switch of the automatic review. Only the owner turns it on (`flags.set`), and for every model or for none.
const AUTO_REVIEW: &str = "trust.auto_review";
/// How much a review may say about its yes.
const LONGEST_REASON: usize = 600;

#[derive(Debug, Serialize, Deserialize)]
struct ReviewAsk {
    #[serde(flatten)]
    command: Command,
    /// The files of the command as the review has read them (`trust.check_permission` with `files`).
    files: Vec<ReadFile>,
    model: String,
    reason: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadFile {
    name: String,
    content: String,
}

/// The files of the command, and all that it starts, are the ones that the review has read, and each of them is bound by its content. What the
/// kernel itself could not read, the review has not read either.
fn check_files(read: &[ReadFile], bound: Option<&Value>) -> Result<(), KernelError> {
    let bound = bound.and_then(Value::as_object);
    let is_whole = |content: &Value| {
        content
            .as_str()
            .is_some_and(|text| text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit()))
    };
    if !bound.is_some_and(|files| files.values().all(is_whole)) {
        return Err(only_a_person(
            "not every file that this command names can be read",
        ));
    }
    let read: serde_json::Map<String, Value> = read
        .iter()
        .map(|file| (file.name.clone(), json!(file.content)))
        .collect();
    if bound == Some(&read) {
        Ok(())
    } else {
        Err(TrustError::new(
            harness_trust::Code::ApprovalDrift,
            "the files of this command are not the ones that the review has read",
        )
        .into())
    }
}

/// `trust.review_allow`: the yes of the automatic review to one command (plan §6.2). The kernel cannot know whether a model has really read
/// the action, so nothing rests on it: whatever a review may never answer is decided here again, by the rules of now, and a review that
/// always says yes gets no further than ordinary work of the run, in the sandbox and in its scope. The approval works once, and `run.review`
/// says that a program gave it, which model that was and why.
pub fn review_allow(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: ReviewAsk = decode(params)?;
    let app = context.app;
    let judge = Judge::of(context, &ask.command.run_id)?;
    ask.command.check(context, &judge.run)?;
    let switch = review_switch(&app.ledger)?;
    if !matches!(
        judge.run.contract.mode,
        RunMode::Worktree | RunMode::AcceptEdits
    ) {
        return Err(only_a_person("in this mode a person is asked"));
    }
    // The program of a server for tools runs outside of the sandbox.
    if ask.command.request["tool_class"] == json!(ToolClass::Mcp) {
        return Err(only_a_person("it starts a server for tools"));
    }
    let decision = judge.engine.check_value(&ask.command.request);
    let decision = judge.with_saved(context, decision, &Stop::default());
    match decision.verdict {
        Verdict::Ask if decision.review_may_answer() => {}
        Verdict::Ask => return Err(only_a_person(&decision.reason)),
        Verdict::Deny => {
            decision.clone().into_result()?;
        }
        Verdict::Allow => {
            return Err(KernelError::contract_rule(
                "/request",
                "the rules allow this, so there is nothing to answer",
            ));
        }
    }
    if ask.command.request.get("command").is_none() {
        return Err(KernelError::contract_rule(
            "/request/command",
            "this build uses an approval only for a command in the sandbox",
        ));
    }
    validate("ModelId", &json!(ask.model)).map_err(|error| {
        wrong(
            error.code,
            "/model",
            "the review names the model that read the action",
        )
    })?;
    let length = ask.reason.trim().chars().count();
    if !(1..=LONGEST_REASON).contains(&length) {
        return Err(wrong(
            Code::SchemaRange,
            "/reason",
            "a yes has a reason in a few words",
        ));
    }
    if app.trust.reveals(&json!(ask.reason))? {
        return Err(KernelError::new(
            -32001,
            "ERR_DENIED",
            "a stored secret stands in the reason; nothing was written down",
        ));
    }
    let opened = SandboxSettings::of(context, &judge.run)?;
    let review = Review {
        model: ask.model.clone(),
        reason: visible(ask.reason.trim()),
    };
    once(
        context,
        "trust.review_allow",
        params,
        || Ok(json!({})),
        || {
            let to = Addressee::owner();
            let mut action = judge.action(&ask.command, &to, &decision, opened.as_ref())?;
            check_files(&ask.files, action.payload.get("files"))?;
            let of_a_person = action.payload.clone();
            action.payload.insert(SWITCH.into(), json!(switch));
            let approvals = app.trust.approvals()?;
            let now_ms = app.ledger.now_ms();
            let is_same = |record: &ApprovalRecord| {
                record.run_id == action.run_id
                    && [&action.payload, &of_a_person].contains(&&record.payload)
            };
            nobody_else_has_the_word(context, &ask.command.run_id)?;
            let rows = sealed_approvals::open(&app.ledger)?.good;
            let mut unused = rows.iter().map(|row| &row.record);
            if unused.any(|record| record.status == ApprovalStatus::Approved && is_same(record)) {
                return Err(taken("this action has a yes that was not used yet"));
            }
            let life = Duration::from_millis(LIFE_MS);
            let yes = call(|| approvals.by_review(&action, review.clone(), now_ms, life))?;
            given(&yes)
        },
    )
}

/// No review answers in a task where a person has said no, or where a question waits for them now, and no yes that it gave there before counts. The
/// commands are not compared: the same thing can be written in too many ways. The next message of the person begins another task.
pub(super) fn nobody_else_has_the_word(
    context: &Context<'_>,
    run_id: &str,
) -> Result<(), KernelError> {
    let app = context.app;
    let approvals = app.trust.approvals()?;
    let task = runs::of_task(&app.ledger, run_id)?;
    let is_of_task = |record: &ApprovalRecord| {
        let run = record.run_id.as_ref();
        run.is_some_and(|id| task.contains(&id.0)) && still_waits(&app.ledger, record)
    };
    let waiting = call(|| approvals.pending(app.ledger.now_ms()))?;
    if waiting
        .questions
        .iter()
        .any(|open| is_of_task(&open.record))
    {
        return Err(taken(
            "a person is asked something in this task, and until they have answered no review does",
        ));
    }
    for run in &task {
        if call(|| approvals.has_no(&Id(run.clone())))? {
            return Err(only_a_person(
                "a person has said no in this task, or somebody has changed an answer of it",
            ));
        }
    }
    Ok(())
}

fn only_a_person(why: &str) -> KernelError {
    TrustError::new(harness_trust::Code::ApprovalRequired, why).into()
}

/// The member of a payload that a yes of a review has and the yes of a person has not.
pub(super) const SWITCH: &str = "review_switch";

/// The yes of a review counts as long as the switch is on, and it is bound to this revision of the switch. Whoever turns it off has taken back
/// what was not used yet, also when they turn it on again.
pub(super) fn review_switch(ledger: &Ledger) -> Result<String, KernelError> {
    if !flags::enabled(ledger, AUTO_REVIEW, flags::ANY_MODEL)? {
        return Err(only_a_person("the automatic review is off"));
    }
    Ok(flags::get(ledger, AUTO_REVIEW, flags::ANY_MODEL)?.updated_at)
}

fn taken(why: &str) -> KernelError {
    KernelError::new(-32002, "ERR_COMMAND_CONFLICT", why)
}

/// A device that is paired now.
fn check_device(ledger: &Ledger, device_id: &str) -> Result<(), KernelError> {
    let found = devices::get(ledger, device_id)?;
    if found.revoked_at_utc.is_some() {
        return Err(harness_ledger::LedgerError::NotFound("device".into()).into());
    }
    Ok(())
}

/// Whether this approval asks about a change of the harness, as far as its row tells. Its seal is checked when it is answered, and a row that
/// says something else than its seal is refused there.
fn is_about_a_change(ledger: &Ledger, approval_id: &str) -> bool {
    let stored = sealed_approvals::load(ledger, approval_id).ok().flatten();
    stored.is_some_and(|stored| change_answers::change_of(&stored.row.record).is_some())
}

/// The same for a job that a run has proposed.
fn is_about_a_job(ledger: &Ledger, approval_id: &str) -> bool {
    let stored = sealed_approvals::load(ledger, approval_id).ok().flatten();
    stored.is_some_and(|stored| proposed_jobs::is_one(&stored.row.record))
}

/// `trust.approval_resolve`: the answer of a person, over the connection of that person. The system can ask and cannot answer. The answer to a
/// change of the harness is written together with what it does to the change (D67), and the yes to a proposed job together with that job.
pub fn approval_resolve(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    validate("ApprovalDecision", params).map_err(|error| KernelError::params(&error))?;
    let decision: ApprovalDecision =
        serde_json::from_value(params.clone()).map_err(|_| KernelError::internal())?;
    let decider = match context.principal {
        Principal::Owner => Decider {
            principal: owner(),
            grant_id: None,
        },
        Principal::Device(device_id) => crate::trust::device(device_id),
        Principal::Anonymous | Principal::System | Principal::Worker(_) => {
            return Err(KernelError::denied());
        }
    };
    // No live version moves while a change has its answer. This lock always comes before the one of `once`.
    let is_a_change = is_about_a_change(&context.app.ledger, &decision.approval_id.0);
    let _store_waits = is_a_change.then(|| context.app.hold_store());
    let answer = |status: &Value, revision: i64| {
        json!({
            "approval_id": decision.approval_id.0,
            "status": status,
            "decision_revision": revision,
            "answered_by": decider.principal,
        })
    };
    // A no ends something, so it needs no room: neither for its answer nor for the intent before it.
    let space = match decision.decision {
        ApprovalDecisionKind::Denied => Space::Reserve,
        ApprovalDecisionKind::Approved => Space::Normal,
    };
    once_with(
        space,
        context,
        "trust.approval_resolve",
        params,
        || {
            let status = value_of(&decision.decision)?;
            Ok(json!({
                "approval_id": decision.approval_id.0,
                "answer": answer(&status, decision.decision_revision.saturating_add(1)),
            }))
        },
        || {
            let approvals = context.app.trust.approvals()?;
            let decided = if is_a_change {
                change_answers::decide(context.app, &approvals, &decider, &decision)?
            } else if is_about_a_job(&context.app.ledger, &decision.approval_id.0) {
                proposed_jobs::decide(context, &approvals, &decider, &decision)?
            } else {
                let now_ms = context.app.ledger.now_ms();
                call(|| approvals.decide(&decider, &decision, now_ms))?
            };
            Ok(answer(
                &value_of(&decided.status)?,
                decided.decision_revision,
            ))
        },
    )
}

/// An answer that was given, for the review of its run.
fn given(sealed: &Sealed) -> Result<Value, KernelError> {
    Ok(json!({
        "approval_id": sealed.approval_id,
        "summary": sealed.summary,
        "status": value_of(&sealed.status)?,
        "answered_by": sealed.answered_by(),
        "surface": value_of(&sealed.resolved_by_surface)?,
        "used_at": sealed.consumed_at_utc,
        "review": sealed.review(),
    }))
}

/// Whether an answer could still change something. A run that has ended asks for nothing any more, although its question has time left, and
/// neither does a change that somebody has decided elsewhere. When nobody can say how the run stands, the question is shown.
fn still_waits(ledger: &Ledger, record: &ApprovalRecord) -> bool {
    if let Some(change) = change_answers::change_of(record) {
        return change_answers::still_waits(ledger, change);
    }
    record
        .run_id
        .as_ref()
        .is_none_or(|id| runs::get(ledger, &id.0).map_or(true, |run| !runs::is_terminal(run.state)))
}

/// What waits for a person in a run and what people have answered, for `run.review`. A row that somebody changed is named and never shown as a
/// question or an answer. When the key of the seal cannot be read, the rest of the review still answers.
pub(super) fn questions(context: &Context<'_>, run_id: &str) -> Result<Value, KernelError> {
    let app = context.app;
    let is_of_run =
        |record: &ApprovalRecord| record.run_id.as_ref().is_some_and(|id| id.0 == run_id);
    let nothing = |fault: Option<&str>| json!({"questions": [], "answers": [], "tampered": [], "fault": fault});
    let is_none =
        |rows: &sealed_approvals::Rows| rows.good.is_empty() && rows.unreadable.is_empty();
    if is_none(&sealed_approvals::open(&app.ledger)?)
        && is_none(&sealed_approvals::of_run(&app.ledger, run_id)?)
    {
        return Ok(nothing(None));
    }
    let approvals = match app.trust.approvals() {
        Ok(approvals) => approvals,
        Err(error) => return Ok(nothing(Some(error.code().as_str()))),
    };
    let waiting = call(|| approvals.pending(app.ledger.now_ms()))?;
    let acting = call(|| approvals.owner_devices())?;
    let answers = call(|| approvals.answers(&Id(run_id.to_owned())))?;
    let questions: Vec<Value> = waiting
        .questions
        .iter()
        .filter(|open| is_of_run(&open.record) && still_waits(&app.ledger, &open.record))
        .map(|open| question(open, &acting))
        .collect::<Result<_, _>>()?;
    let given: Vec<Value> = answers.given.iter().map(given).collect::<Result<_, _>>()?;
    // A changed row can also say that it belongs to another run, so each open one is named here.
    let mut tampered = waiting.tampered;
    for id in answers.tampered {
        if !tampered.contains(&id) {
            tampered.push(id);
        }
    }
    Ok(json!({"questions": questions, "answers": given, "tampered": tampered, "fault": null}))
}

/// `trust.approval_list`: every question that waits for a person now, of all runs. A person who has only the ID or the short code of a question
/// finds it here, with what it would allow. A caller that speaks for one project gets the questions of that project.
pub fn approval_list(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    let app = context.app;
    let open = sealed_approvals::open(&app.ledger)?;
    if open.good.is_empty() && open.unreadable.is_empty() {
        return Ok(json!({"questions": [], "tampered": [], "fault": null}));
    }
    let approvals = match app.trust.approvals() {
        Ok(approvals) => approvals,
        Err(error) => {
            return Ok(json!({"questions": [], "tampered": [], "fault": error.code().as_str()}));
        }
    };
    let waiting = call(|| approvals.pending(app.ledger.now_ms()))?;
    let acting = call(|| approvals.owner_devices())?;
    let questions: Vec<Value> = waiting
        .questions
        .iter()
        .filter(|open| {
            let project = &open.record.record.project_id.0;
            context.check_project_claim(project).is_ok() && still_waits(&app.ledger, &open.record)
        })
        .map(|open| question(open, &acting))
        .collect::<Result<_, _>>()?;
    Ok(json!({"questions": questions, "tampered": waiting.tampered, "fault": null}))
}

/// A device as the ledger has it, so that everybody is told the same time.
fn device_value(context: &Context<'_>, device_id: &Id) -> Result<Value, KernelError> {
    let stored = devices::get(&context.app.ledger, &device_id.0)?;
    let acting = if stored.owner_mark.is_some() {
        acting_devices(context)
    } else {
        Vec::new()
    };
    Ok(shown_device(&stored, &acting))
}

/// The devices whose mark is a seal of this kernel. Without the key nobody can say whether a mark is one, and nobody can answer a
/// question either, so then there is none.
fn acting_devices(context: &Context<'_>) -> Vec<Id> {
    let approvals = context.app.trust.approvals();
    approvals
        .and_then(|approvals| approvals.owner_devices())
        .unwrap_or_default()
}

fn shown_device(stored: &devices::DeviceRecord, acting: &[Id]) -> Value {
    json!({
        "device_id": stored.device_id,
        "name": stored.device_name,
        "paired_at": stored.paired_at_utc,
        "acts_for_owner": acting.iter().any(|device| device.0 == stored.device_id),
    })
}

/// `trust.device_list`: the devices that are paired now. Without it nobody could take one back whose ID was not written down.
pub fn device_list(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    let paired = devices::paired(&context.app.ledger)?;
    let acting = if paired.iter().any(|device| device.owner_mark.is_some()) {
        acting_devices(context)
    } else {
        Vec::new()
    };
    let shown: Vec<Value> = paired
        .iter()
        .map(|device| shown_device(device, &acting))
        .collect();
    Ok(json!({"devices": shown}))
}

fn once_shown(token: DeviceToken) -> Value {
    Value::String(token.show_once().as_str().to_owned())
}

#[derive(Debug, Serialize, Deserialize)]
struct PairAsk {
    #[serde(default)]
    invitation: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    device_id: Option<String>,
    #[serde(default)]
    acts_for_owner: Option<bool>,
}

/// `trust.device_pair`, in four forms. The owner gets an invitation, which may be for a device that acts for the owner. With it a device gets its
/// token. The owner says of a device that is paired already whether it acts for the owner. And the owner makes a token for a program, with a name
/// that no invitation accepts. An invitation and a token are shown once and kept nowhere, so a repeat cannot give them again.
pub fn device_pair(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: PairAsk = decode(params)?;
    let trust = &context.app.trust;
    let is_owner = *context.principal == Principal::Owner;
    // Whoever is not the owner says nothing about who acts for the owner, in none of the forms.
    if !is_owner && (ask.acts_for_owner.is_some() || ask.device_id.is_some()) {
        return Err(KernelError::denied());
    }
    let now_ms = context.app.ledger.now_ms();
    let _one_at_a_time = trust.one_act();
    match (ask.invitation, ask.name, ask.device_id, ask.acts_for_owner) {
        (None, None, None, acts_for_owner) => {
            if !is_owner {
                return Err(KernelError::denied());
            }
            let invitation = trust.devices.invite(acts_for_owner == Some(true), now_ms)?;
            Ok(json!({
                "invitation": {"code": once_shown(invitation.code), "expires_at": invitation.expires_at},
                "device": null,
                "device_token": null,
            }))
        }
        (Some(invitation), Some(name), None, None) => {
            let key = || trust.approvals();
            let (device, token) = call(|| trust.devices.pair(&invitation, &name, key, now_ms))?;
            Ok(
                json!({"invitation": null, "device": device_value(context, &device.device_id)?, "device_token": once_shown(token)}),
            )
        }
        (None, Some(name), None, None) if name.starts_with(PROGRAM) => {
            if !is_owner {
                return Err(KernelError::denied());
            }
            let (device, token) = trust.devices.let_program_in(&name, now_ms)?;
            Ok(
                json!({"invitation": null, "device": device_value(context, &device.device_id)?, "device_token": once_shown(token)}),
            )
        }
        (None, None, Some(device_id), Some(acts_for_owner)) => {
            let device = act_for_owner(context, Id(device_id), acts_for_owner)?;
            Ok(json!({"invitation": null, "device": device, "device_token": null}))
        }
        (invitation, name, _, _) => {
            let missing = match (invitation, name) {
                (None, Some(_)) => "/invitation",
                (Some(_), None) => "/name",
                _ => "/acts_for_owner",
            };
            Err(wrong(
                Code::SchemaRequired,
                missing,
                "a device comes in with its invitation and a name; the owner marks one with its ID and acts_for_owner",
            ))
        }
    }
}

/// Whether this caller speaks for the owner about the changes of the harness: the owner, the harness itself, or a device whose mark is one now.
pub(super) fn check_speaks_for_owner(context: &Context<'_>) -> Result<(), KernelError> {
    match context.principal {
        Principal::Owner | Principal::System => Ok(()),
        Principal::Device(id) => {
            let approvals = context.app.trust.approvals()?;
            let acting = call(|| approvals.owner_devices())?;
            if acting.iter().any(|device| device.0 == *id) {
                Ok(())
            } else {
                Err(KernelError::denied())
            }
        }
        Principal::Anonymous | Principal::Worker(_) => Err(KernelError::denied()),
    }
}

/// The same right before the act of whoever it is. A call can have waited since it came in, and the owner can have taken the mark back
/// meanwhile. While the answer of this function lives, nobody takes a mark back, so a device never acts without one. A caller that needs
/// `App::store_acts` holds it already.
pub(super) fn speaks_for_owner_now<'a>(
    context: &Context<'a>,
) -> Result<Option<MutexGuard<'a, ()>>, KernelError> {
    let is_a_device = matches!(context.principal, Principal::Device(_));
    let one_act = is_a_device.then(|| context.app.trust.one_act());
    check_speaks_for_owner(context)?;
    Ok(one_act)
}

/// Gives the mark to a paired device or takes it back, with every yes for the owner that the device gave and nobody used.
fn act_for_owner(
    context: &Context<'_>,
    device_id: Id,
    acts_for_owner: bool,
) -> Result<Value, KernelError> {
    let trust = &context.app.trust;
    call(|| {
        if acts_for_owner {
            let approvals = trust.approvals()?;
            trust
                .devices
                .let_act_for_owner(&device_id, &approvals)
                .map(|_| ())
        } else {
            let stop = trust
                .devices
                .stop_acting_for_owner(&device_id, || trust.approvals());
            stop.map(|_| ())
        }
    })?;
    device_value(context, &device_id)
}

/// `trust.device_verify`: which device has this token?
pub fn device_verify(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["device_token"])?;
    let token = params
        .get("device_token")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            wrong(
                Code::SchemaRequired,
                "/device_token",
                "device_token is missing",
            )
        })?;
    let device = call(|| context.app.trust.devices.verify(token))?;
    device_value(context, &device.device_id)
}

/// `trust.device_revoke`: the device is gone at once, and with it every question that waits for it and every yes of it that was not used.
pub fn device_revoke(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["device_id"])?;
    let device_id = Id(id_param(params, "device_id")?.to_owned());
    once(
        context,
        "trust.device_revoke",
        params,
        || Ok(json!({})),
        || {
            let app = context.app;
            // The device goes first and needs no key. Its approvals need the key, and without one nobody can use them either.
            let approvals = app.trust.approvals();
            let approvals = match approvals {
                Ok(approvals) => approvals,
                Err(error) => {
                    let removed = devices::revoke(&app.ledger, &device_id.0).map(|_| ());
                    return Err(removed.map_or_else(KernelError::from, |()| error.into()));
                }
            };
            let now_ms = app.ledger.now_ms();
            let ended = call(|| app.trust.devices.revoke(&device_id, &approvals, now_ms))?;
            Ok(json!({"device_id": device_id.0, "ended_approvals": ended}))
        },
    )
}
