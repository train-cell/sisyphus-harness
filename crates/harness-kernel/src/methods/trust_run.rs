//! `trust.run_sandboxed` and `trust.kill_sandbox` (plan Appendix B): a command runs in the sandbox after the rules, and a person where the rules
//! ask, have said yes. Its output goes to the store without the stored secrets, and the answer names it.
//!
//! The order is what makes it safe to stop anywhere: everything that can refuse the command comes first, then the intent, then the effect
//! together with the use of the approval, then the command, then its outcome. After a crash the command is never run again by itself.

use super::guarded::at_once;
use super::run::unix_of;
use super::sandbox_settings::SandboxSettings;
use super::trust::{Addressee, Command, Judge, sandbox, shared_git, wrong};
use super::trust_approvals::{SWITCH, nobody_else_has_the_word, review_switch};
use super::{Context, command_key, decode, id_param, only_keys, place_run};
use crate::app::App;
use crate::errors::KernelError;
use crate::fault;
use crate::guards::{Entry, Hand};
use crate::room::{self, WAIT_FOR_PLACE};
use crate::trust::{answerer_of, call};
use harness_ledger::commands::{Begun, CommandKey};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::{LedgerError, Space, blobs, runs, sealed_approvals};
use harness_protocol::contracts_generated::organ_generated::PermissionName;
use harness_protocol::contracts_generated::place_generated::{Place, PlaceAccess};
use harness_protocol::contracts_generated::rpc_generated::Id;
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use harness_protocol::error::Code;
use harness_store::{PutOptions, RetentionClass};
use harness_trust::approvals::{Action, Effect};
use harness_trust::permission::{Answerer, Request};
use harness_trust::redact::Redactor;
use harness_trust::rules::Verdict;
use harness_trust::sandbox::{End, Outcome, Prepared, SandboxSpec, Stop};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::cell::Cell;
use std::io::Cursor;
use std::net::SocketAddr;
use std::time::Duration;

const METHOD: &str = "trust.run_sandboxed";
/// The kind of the effect that a command is for its run.
const KIND: &str = "process_exec";

#[derive(Debug, Serialize, Deserialize)]
pub(super) struct RunAsk {
    #[serde(flatten)]
    pub command: Command,
    #[serde(default)]
    pub approval_id: Option<String>,
    /// Where it runs instead of the sandbox (`trust.run_place`). No caller says so with this name.
    #[serde(skip)]
    pub place: Option<Place>,
}

/// A command that nothing refuses any more.
pub(super) struct Ready {
    pub project: String,
    pub root: String,
    /// It may change something in the project.
    pub can_write: bool,
    pub redactor: Redactor,
    /// The approval, and the action as it is now.
    pub approval: Option<(Id, Action)>,
    /// The one address that a command on another computer can reach.
    pub address: Option<SocketAddr>,
}

/// A command that is allowed, as far as anybody can say before it is used, and what it may reach.
pub(super) struct Judged {
    pub ready: Ready,
    pub spec: SandboxSpec,
    /// The approval is a yes to exactly this. Whether it can still be used is for `begin`.
    pub has_yes: bool,
}

/// Everything that can refuse the command. Nothing is written down and no approval is used here. The sandbox is checked last, and what was
/// checked is what runs later. A stop ends the wait, and then nothing begins. One that is there already leaves only the look: no warden and
/// no trial of the sandbox is started.
pub(super) fn prepare(
    context: &Context<'_>,
    ask: &RunAsk,
    entry: &Entry,
    stop: &Stop,
) -> Result<(Ready, Prepared), KernelError> {
    if Request::parse(&ask.command.request)?.permission != PermissionName::ProcessExec {
        let text = "a command for another place does not run in the sandbox (trust.run_place)";
        return Err(KernelError::contract_rule("/request/permission", text));
    }
    let Judged { ready, spec, .. } = judged(context, ask, entry, stop)?;
    Ok((ready, sandbox(context)?.prepare(&spec, stop)?))
}

/// What the rules, the owner and the approval say, before anything of the sandbox or of another place is touched.
pub(super) fn judged(
    context: &Context<'_>,
    ask: &RunAsk,
    entry: &Entry,
    stop: &Stop,
) -> Result<Judged, KernelError> {
    let app = context.app;
    let judge = Judge::of(context, &ask.command.run_id)?;
    ask.command.check(context, &judge.run)?;
    app.guards.allow_command(&app.ledger, &ask.command.run_id)?;
    let request = Request::parse(&ask.command.request)?;
    if request.command.is_none() {
        return Err(KernelError::contract_rule(
            "/request/command",
            "only a command runs in the sandbox",
        ));
    }
    let opened = {
        // No run is made between the look at the projects and the note of what is open (`run.submit`).
        let _giving = app.workers.giving();
        let opened = SandboxSettings::of(context, &judge.run)?;
        entry.opens(opened.iter().flat_map(SandboxSettings::folders).collect());
        opened
    };
    let mut decision = judge.engine.check(&request);
    let mut has_yes = false;
    let (approval, decision) = match (decision.verdict, &ask.approval_id) {
        (Verdict::Ask, Some(approval_id)) => {
            let stored = sealed_approvals::load(&app.ledger, approval_id)?
                .ok_or_else(|| harness_ledger::LedgerError::NotFound("approval".into()))?;
            let to = Addressee::of(&stored.row.record);
            let mut action = judge.action(&ask.command, &to, &decision, opened.as_ref())?;
            if let Some(place) = &ask.place {
                place_run::bind(&mut action, place, &ask.command)?;
                let approvals = app.trust.approvals()?;
                let is_yes = call(|| approvals.is_yes(&Id(approval_id.clone())))?;
                has_yes = is_yes && action.is_what_was_asked(&stored.row.record);
            }
            // Whether it is a yes, and to this, is decided when it is used, before the command starts. The yes of a review counts only
            // while the rules leave the action to a review.
            let by = answerer_of(stored.row)?;
            if by == Answerer::Review {
                let switch = review_switch(&app.ledger)?;
                action.payload.insert(SWITCH.into(), json!(switch));
                // As git has it now, right before the start, and not as it was when the review said yes.
                decision = judge.with_saved(context, decision, stop);
                // What is no yes any more has its own reason (`Approvals::consume`).
                let approvals = app.trust.approvals()?;
                if call(|| approvals.is_yes(&Id(approval_id.clone())))? {
                    nobody_else_has_the_word(context, &ask.command.run_id)?;
                }
            }
            let approval = (Id(approval_id.clone()), action);
            (Some(approval), decision.answered(by, true).into_result()?)
        }
        (Verdict::Allow, Some(_)) => {
            return Err(KernelError::contract_rule(
                "/approval_id",
                "the rules allow this by themselves, and the approval would be lost",
            ));
        }
        (Verdict::Ask | Verdict::Allow | Verdict::Deny, _) => (None, decision.into_result()?),
    };
    let mut spec = judge.engine.sandbox_spec(&request, decision)?;
    spec.limits.wall = Duration::from_millis(ask.command.wall_ms());
    if ask.command.background {
        // The deadline of the run is the word of its owner, and maybe nobody is there any more who ends the job at that time.
        if let Some(deadline) = &judge.run.deadline_utc {
            let left = unix_of(deadline)? * 1000 - app.ledger.now_ms();
            let left = u64::try_from(left).unwrap_or(0);
            if left == 0 {
                let text = "the run has reached its deadline";
                return Err(KernelError::contract_rule("/deadline_utc", text));
            }
            spec.limits.wall = spec.limits.wall.min(Duration::from_millis(left));
        }
        // A job may use the processor for as long as it runs, up to its time.
        spec.limits.cpu_seconds = spec.limits.wall.as_secs().max(1);
    }
    if let Some(opened) = &opened {
        opened.open(&judge.run, &mut spec)?;
    }
    // Most work happens in a worktree, whose git data lies beside the main checkout. Git reads its own parts of it, and nobody writes there.
    let root = judge.engine.guard().root();
    if let Some(hand) = hand_of(ask.place.as_ref(), &spec) {
        entry.works_in(root, hand)?;
    }
    spec.git = shared_git(root);
    let ready = Ready {
        project: judge.project().to_owned(),
        root: judge.run.contract.project.root.clone(),
        can_write: !spec.writable.is_empty(),
        redactor: app.trust.redactor_of(root)?,
        approval,
        address: None,
    };
    Ok(Judged {
        ready,
        spec,
        has_yes,
    })
}

/// What the command does in the project of its run. One on another computer does nothing there.
fn hand_of(place: Option<&Place>, spec: &SandboxSpec) -> Option<Hand> {
    let can_change = !spec.writable.is_empty();
    match place {
        None if can_change => Some(Hand::Changes),
        None => Some(Hand::Reads),
        Some(Place::Container(own)) if can_change && own.access == PlaceAccess::Write => {
            Some(Hand::ContainerThatChanges)
        }
        Some(Place::Container(_)) => Some(Hand::Container),
        Some(Place::Remote(_)) => None,
    }
}

/// What became of a call that wants to begin.
pub(super) enum Entered {
    First(Entry),
    /// The same call has its answer already.
    Again(Value),
}

/// Puts a call in the list of those that run. While one with its ID runs, nothing begins, and whoever asks hears at once what stays so: the
/// first answer, when it is there already, or that this call will never be good. Only the rest is told to come again.
pub(super) fn enter(
    app: &App,
    ask: &RunAsk,
    key: &CommandKey,
    params: &Value,
) -> Result<Entered, KernelError> {
    let call = format!("{}/{}", key.principal, key.command_id);
    let entered = app
        .guards
        .enter(&ask.command.run_id, ask.command.lease_epoch, &call);
    entered
        .map(Entered::First)
        .or_else(|refused| match app.ledger.command_replay(key, params) {
            Ok(Some(answer)) => Ok(Entered::Again(answer)),
            Err(last @ (LedgerError::CommandConflict | LedgerError::NeedsReview)) => {
                Err(last.into())
            }
            Ok(None) | Err(_) => Err(refused),
        })
}

/// `trust.run_sandboxed`: once for its command. A repeat gets the first answer; while the command runs it is told so.
pub fn run_sandboxed(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: RunAsk = decode(params)?;
    if ask.command.background {
        let text = "a command that goes on after the turn is a job (jobs.start)";
        return Err(KernelError::contract_rule("/background", text));
    }
    let prepare = |entry: &Entry, stop: &Stop| prepare(context, &ask, entry, stop);
    through(context, METHOD, params, &ask, prepare, |prepared, stop| {
        Ok(prepared.run(stop)?)
    })
}

/// The steps of one command, whatever it runs in: everything that can refuse it, the intent, the effect with the use of the approval, the
/// command and its outcome. `prepare` is asked twice, the first time only for a look.
pub(super) fn through<P>(
    context: &Context<'_>,
    method: &str,
    params: &Value,
    ask: &RunAsk,
    prepare: impl Fn(&Entry, &Stop) -> Result<(Ready, P), KernelError>,
    run: impl FnOnce(P, &Stop) -> Result<Outcome, KernelError>,
) -> Result<Value, KernelError> {
    let app = context.app;
    let Some(command_id) = context.command_id.as_deref() else {
        return Err(wrong(
            Code::SchemaRequired,
            "/command_id",
            "a command that runs has an ID",
        ));
    };
    let key = command_key(context, method, params, command_id);
    let entry = match enter(app, ask, &key, params)? {
        Entered::First(entry) => entry,
        Entered::Again(answer) => return Ok(answer),
    };
    // No other call with this key runs now, so an open intent is one whose outcome could not be written down.
    if app
        .ledger
        .open_intents()?
        .iter()
        .any(|open| open.key == key)
    {
        app.ledger.command_review(&key)?;
    }
    if let Some(answer) = app.ledger.command_replay(&key, params)? {
        return Ok(answer);
    }
    // What is refused never waits for a place. What waits holds nothing meanwhile: a warden and its files for each of many commands would
    // take the files that the running ones need. Whoever has its place is asked again, because its run may have ended.
    let only_a_look = Stop::default();
    only_a_look.now();
    prepare(&entry, &only_a_look)?;
    let _place = place(context, &ask.command.run_id, &entry)?;
    let (ready, prepared) = prepare(&entry, &entry.stop)?;
    let changes = ready.approval.is_some() || ready.can_write;
    // The start reads this after a crash. With as many effects as before the command has not begun.
    let before = effects::list_for_run(&app.ledger, &ask.command.run_id)?.len();
    let mut decision = json!({
        "run_id": ask.command.run_id,
        "effects": before,
        "changes": changes,
    });
    if let Some(address) = ready.address {
        decision["address"] = json!(address.to_string());
    }
    if let Begun::Replayed(answer) =
        app.ledger
            .command_begin(Space::Normal, &key, params, &decision)?
    {
        return Ok(answer);
    }
    fault::point("kernel.sandbox.after_intent");
    let effect_id = match begin(context, ask, &ready, &key, changes, &entry.stop) {
        Ok(effect_id) => {
            // Before it is dispatched, so nobody can settle it while the command runs.
            if let Some(effect_id) = &effect_id {
                entry.is_effect(effect_id);
            }
            effect_id
        }
        Err(error) => {
            leave(context, &key, false);
            return Err(error);
        }
    };
    let run = || run(prepared, &entry.stop);
    let done = act(context, ask, &ready, run, effect_id.as_deref());
    match done {
        Ok(answer) => {
            app.ledger.command_finish(&key, &answer)?;
            Ok(answer)
        }
        Err(error) => {
            leave(context, &key, changes);
            Err(error)
        }
    }
}

/// A place among the commands that run at the same time. Nothing is written down while it waits, so a command that finds none has
/// not begun and may come again. One whose client is gone while it waits never begins: nobody would hear what it did.
pub(super) fn place<'a>(
    context: &Context<'a>,
    run_id: &str,
    entry: &Entry,
) -> Result<room::Place<'a>, KernelError> {
    let app = context.app;
    let is_background = runs::origins(&app.ledger, run_id)?
        .iter()
        .any(|origin| *origin != OriginId::User);
    let newest = room::newest(app);
    let asked = Cell::new(0_u32);
    let most = || {
        asked.set(asked.get().saturating_add(1));
        // The first look is no wait. What finds its place there begins at once, for whomever.
        if asked.get() > 1 && (context.is_gone)() {
            return Err(KernelError::paused(
                "nobody waits for this command any more, and it has not begun",
            ));
        }
        if asked.get() == 2 {
            let text = format!("a command of {run_id} waits for a place in the sandbox");
            crate::logs::line(&app.home, &text);
        }
        Ok(room::with(app, newest.as_ref())?.numbers.sandboxes)
    };
    app.guards
        .places
        .take(&most, is_background, &entry.stop, WAIT_FOR_PLACE)
}

/// Ends the intent of a command that gave no answer. One that may have changed something is for a person to look at.
pub(super) fn leave(context: &Context<'_>, key: &CommandKey, may_have_run: bool) {
    let ledger = &context.app.ledger;
    let left = if may_have_run {
        ledger.command_review(key)
    } else {
        ledger.command_abort(key)
    };
    if let Err(error) = left {
        let text = format!("command intent left open: {}", error.code());
        crate::logs::line(&context.app.home, &text);
    }
}

/// Writes down that something is about to happen, and uses the approval in the same step. A command that can change nothing has no effect.
pub(super) fn begin(
    context: &Context<'_>,
    ask: &RunAsk,
    ready: &Ready,
    key: &CommandKey,
    changes: bool,
    stop: &Stop,
) -> Result<Option<String>, KernelError> {
    let app = context.app;
    // To prepare the sandbox takes a moment. Whoever has stopped the command in it still has the yes.
    if stop.is_set() {
        return Err(KernelError::paused(
            "the command was stopped before it began",
        ));
    }
    let (run_id, lease_epoch) = (&ask.command.run_id, ask.command.lease_epoch);
    if let Some((approval_id, action)) = &ready.approval {
        let kind = ask.place.as_ref().map_or(KIND, place_run::permission_of);
        let effect = Effect {
            command_id: Id(key.command_id.clone()),
            kind: kind.into(),
            value: json!({"lease_epoch": lease_epoch}),
        };
        let approvals = app.trust.approvals()?;
        call(|| approvals.consume(approval_id, action, effect, app.ledger.now_ms()))?;
        let effect = sealed_approvals::effect_of(&app.ledger, &approval_id.0)?;
        return effect
            .map(|effect| Some(effect.effect_id))
            .ok_or_else(KernelError::internal);
    }
    if !changes {
        return Ok(None);
    }
    let effect = NewEffect {
        kind: KIND.into(),
        target: ready.root.clone(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    };
    Ok(Some(
        effects::prepare(&app.ledger, run_id, lease_epoch, &effect)?.effect_id,
    ))
}

/// Runs the command and writes down what became of it.
fn act(
    context: &Context<'_>,
    ask: &RunAsk,
    ready: &Ready,
    run: impl FnOnce() -> Result<Outcome, KernelError>,
    effect_id: Option<&str>,
) -> Result<Value, KernelError> {
    let app = context.app;
    let lease_epoch = ask.command.lease_epoch;
    let outcome = (|| -> Result<Outcome, KernelError> {
        fault::point("kernel.sandbox.after_effect");
        if let Some(effect_id) = effect_id {
            effects::dispatch(&app.ledger, effect_id, lease_epoch)?;
        }
        fault::point("kernel.sandbox.after_dispatch");
        let outcome = run()?;
        fault::point("kernel.sandbox.after_run");
        if let Some(effect_id) = effect_id {
            effects::confirm(&app.ledger, effect_id, lease_epoch)?;
        }
        Ok(outcome)
    })();
    let outcome = match (outcome, effect_id) {
        (Ok(outcome), _) => outcome,
        (Err(error), None) => return Err(error),
        (Err(error), Some(effect_id)) => {
            nobody_knows(app, effect_id, lease_epoch);
            return Err(error);
        }
    };
    let (end, code) = match outcome.end {
        End::Exited(code) => ("exited", Some(code)),
        End::Signal(signal) => ("signal", Some(signal)),
        End::Deadline => ("deadline", None),
        End::OutputLimit => ("output_limit", None),
        End::Stopped => ("stopped", None),
    };
    let duration_ms = u64::try_from(outcome.duration.as_millis()).unwrap_or(u64::MAX);
    Ok(json!({
        "end": end,
        "code": code,
        "stdout": keep(context, ask, ready, &outcome.stdout)?,
        "stderr": keep(context, ask, ready, &outcome.stderr)?,
        "left_behind": outcome.left_behind,
        "has_begun": outcome.has_begun,
        "duration_ms": duration_ms,
        "effect_id": effect_id,
    }))
}

/// Nobody knows how far a command came, so its run waits until somebody has looked. The run can have changed hands meanwhile.
pub(super) fn nobody_knows(app: &App, effect_id: &str, lease_epoch: i64) {
    let written = match effects::mark_unknown(&app.ledger, effect_id, lease_epoch) {
        Err(LedgerError::StaleLease) => effects::give_up(&app.ledger, effect_id),
        written => written.map(|_| ()),
    };
    if let Err(unwritten) = written {
        app.guards.keep_end(effect_id);
        let code = unwritten.code();
        let text = format!("an effect stays open, and the kernel tries again: {code}");
        crate::logs::line(&app.home, &text);
    }
}

/// Puts one stream into the store, for the project of the run and as long as the run is there.
fn keep(
    context: &Context<'_>,
    ask: &RunAsk,
    ready: &Ready,
    bytes: &[u8],
) -> Result<Value, KernelError> {
    let mut stream = ready.redactor.stream();
    let mut clean = stream.push(bytes);
    clean.extend(stream.finish());
    let length = clean.len();
    let options = PutOptions {
        project: &ready.project,
        retention: RetentionClass::Evidence,
        limit: u64::try_from(length).unwrap_or(u64::MAX),
    };
    let app = context.app;
    let digest = app.store.blobs.put(Cursor::new(&clean), &options)?;
    blobs::add_ref(&app.ledger, &digest, "run", &ask.command.run_id)?;
    Ok(json!({"sha256": digest, "bytes": length, "is_redacted": clean != bytes}))
}

/// `trust.kill_sandbox`: every command of a run ends now, or with `command_id` only the one that was started with it. Its answer still
/// comes, and says that it was stopped. A job of the run is a command too.
pub fn kill_sandbox(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id", "call_id"])?;
    let run_id = id_param(params, "run_id")?;
    let call_id = params
        .get("call_id")
        .map(|_| id_param(params, "call_id"))
        .transpose()?;
    harness_ledger::runs::get(&context.app.ledger, run_id)?;
    at_once(context, "trust.kill_sandbox", params, || {
        let stopped = match call_id {
            Some(call_id) => context.app.guards.stop_command(run_id, call_id),
            None => context.app.guards.stop_commands(run_id),
        };
        Ok(json!({"run_id": run_id, "stopped": stopped}))
    })
}
