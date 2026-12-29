//! What the worker of a run writes about its run, and what happens to a run whose worker is lost (decision 0002, "What a
//! worker writes" and "A lost worker").
//!
//! The run and the lease epoch of a write come from the run token, never from the request, so a worker cannot name
//! another lease. The ledger checks the epoch again inside its transaction.

use super::run::{required_command, to_value, with_token};
use super::store::MAX_INLINE_BLOB;
use super::{Context, only_keys, write_with};
use crate::app::App;
use crate::errors::KernelError;
use crate::room;
use crate::session::Principal;
use crate::tokens::RunClaims;
use harness_ledger::Space;
use harness_ledger::effects::{self, NewEffect, Outcome};
use harness_ledger::error::LedgerError;
use harness_ledger::runs::{
    self, Answer, CommandKey, EventDraft, EventMessage, EventReceipt, FinishRun, RunEntry,
    RunEventRequest, RunRecord, Worker,
};
use harness_ledger::used::Used;
use harness_protocol::contracts_generated::rpc_generated::Id;
use harness_protocol::contracts_generated::run_generated::{ResultReceipt, RunEventType, RunState};
use harness_protocol::decode::decode;
use harness_protocol::error::{Code, ContractError};
use harness_protocol::{canonical_json, validate};
use harness_store::PutOptions;
use harness_store::ports::RetentionClass;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::cell::Cell;
use std::sync::MutexGuard;
use std::time::Instant;

/// The largest payload of one event. A follower gets each event on one line, and a longer text belongs into the blob
/// store with a handle in the event.
pub const MAX_PAYLOAD: usize = 64 * 1024;

/// The lease of the caller. The table lets only a worker come here, so another caller is denied.
fn lease<'a>(context: &'a Context<'_>) -> Result<&'a RunClaims, KernelError> {
    match context.principal {
        Principal::Worker(claims) => Ok(claims),
        _ => Err(KernelError::denied()),
    }
}

fn key_of(context: &Context<'_>, command_id: String) -> CommandKey {
    CommandKey {
        principal: context.principal.ledger_name(),
        command_id,
    }
}

/// An effect as a worker asks for it. It cannot name an approval: only the use of an approval prepares such an effect.
#[derive(Serialize, Deserialize)]
struct EffectIntent {
    kind: String,
    target: String,
    before_sha256: Option<String>,
    after_sha256: Option<String>,
}

/// The message that the event names. The run gives the project and the session.
#[derive(Serialize, Deserialize)]
struct MessageIntent {
    content: Option<String>,
    entry: Option<RunEntry>,
    delivers: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct WorkerEvent {
    run_id: String,
    event_type: RunEventType,
    payload: Value,
    handle: Option<String>,
    correlation_id: Option<String>,
    next_state: Option<RunState>,
    state_reason: Option<String>,
    effects: Option<Vec<EffectIntent>>,
    message: Option<MessageIntent>,
}

/// `run.append_event`: one event of the run, with the state that the run moves to, the effects that it prepares and the
/// message that it names, in one transaction. The answer names the effects, the message and its entry.
pub fn append_event(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let lease = lease(context)?;
    if let Some(effects) = params.get("effects").and_then(Value::as_array) {
        for effect in effects {
            only_keys(effect, &["kind", "target", "before_sha256", "after_sha256"])?;
        }
    }
    if let Some(message) = params.get("message").filter(|message| !message.is_null()) {
        only_keys(message, &["content", "entry", "delivers"])?;
        if let Some(entry) = message.get("entry").filter(|entry| !entry.is_null()) {
            only_keys(entry, &["parent_entry_id", "turn_index", "role", "body"])?;
        }
    }
    let request: WorkerEvent = super::decode(params)?;
    if request.event_type == RunEventType::TokenDelta {
        return Err(KernelError::contract_rule(
            "/event_type",
            "the text of the model goes into the stream with ledger.append_stream_event",
        ));
    }
    if canonical_json(&request.payload).len() > MAX_PAYLOAD {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaLength,
            "/payload",
            "the payload is larger than 64 KiB; store the content and name its handle",
        )));
    }
    let message = request.message.map(|message| EventMessage {
        project_id: lease.project_id.clone(),
        content: message.content,
        entry: message.entry,
        delivers: message.delivers,
    });
    let event = RunEventRequest {
        key: context.command_id.clone().map(|id| key_of(context, id)),
        run_id: lease.run_id.clone(),
        lease_epoch: lease.lease_epoch,
        draft: EventDraft {
            event_type: request.event_type,
            payload: request.payload,
            handle: request.handle,
            correlation_id: request.correlation_id,
        },
        next_state: request.next_state,
        state_reason: request.state_reason,
        effects: request
            .effects
            .unwrap_or_default()
            .into_iter()
            .map(|effect| NewEffect {
                kind: effect.kind,
                target: effect.target,
                before_sha256: effect.before_sha256,
                after_sha256: effect.after_sha256,
                approval_id: None,
            })
            .collect(),
    };
    to_value(&write_event(context, &event, message.as_ref())?)
}

/// Writes the files of the message first, then its rows and the event in one transaction. So the record never names a
/// text that is not there, and a refused event leaves no file.
fn write_event(
    context: &Context<'_>,
    event: &RunEventRequest,
    message: Option<&EventMessage>,
) -> Result<EventReceipt, KernelError> {
    let ledger = &context.app.ledger;
    let write = || runs::append_event_with(ledger, event, message).map_err(KernelError::from);
    let Some(message) = message else {
        return Ok(write()?.value);
    };
    // A repeat needs no file, so it also works on a full disk.
    if let Some(answer) =
        runs::replayed_event(ledger, event, Some(message)).map_err(KernelError::from)?
    {
        return Ok(answer.value);
    }
    let options = PutOptions {
        project: &message.project_id,
        retention: RetentionClass::Session,
        limit: u64::try_from(MAX_INLINE_BLOB).unwrap_or(u64::MAX),
    };
    let answer = context
        .app
        .store
        .blobs
        .put_all_with(&message.texts(), &options, |_| write())?;
    Ok(answer.value)
}

#[derive(Serialize, Deserialize)]
struct EffectRef {
    run_id: String,
    effect_id: String,
}

/// `run.dispatch_effect`: marks a prepared effect as dispatched. The worker acts only after it has this answer, so a
/// crash at any moment leaves either an effect that was never sent, or one whose mark says that it may have been.
pub fn dispatch_effect(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let lease = lease(context)?;
    let answer = write_with(
        Space::Normal,
        context,
        "run.dispatch_effect",
        params,
        |ledger, tx, request: EffectRef| {
            encoded(&effects::dispatch_in(
                ledger,
                tx,
                Some(&lease.run_id),
                &request.effect_id,
                lease.lease_epoch,
            )?)
        },
    )?;
    crate::fault::point("kernel.effect.after_dispatch");
    Ok(answer)
}

#[derive(Serialize, Deserialize)]
struct EffectOutcome {
    run_id: String,
    effect_id: String,
    outcome: Outcome,
}

/// `run.settle_effect`: what the worker knows about an effect that it has dispatched: it is confirmed, it was certainly never begun
/// (`not_applied`), or nobody knows, and the run then waits for reconciliation. It may use the reserve: an outcome is recorded also on low disk. What became of a command that
/// the kernel runs is known to the kernel alone, and not before it has ended.
pub fn settle_effect(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let lease = lease(context)?;
    let still_runs = Cell::new(false);
    let settled = write_with(
        Space::Reserve,
        context,
        "run.settle_effect",
        params,
        |ledger, tx, request: EffectOutcome| {
            // Asked in the transaction: whoever sees the effect as sent sees here that its command runs.
            let running = context.app.guards.effects_running(&lease.run_id);
            still_runs.set(running.contains(&request.effect_id));
            if still_runs.get() {
                return Err(LedgerError::Locked);
            }
            encoded(&effects::settle_in(
                ledger,
                tx,
                Some(&lease.run_id),
                &request.effect_id,
                lease.lease_epoch,
                request.outcome,
            )?)
        },
    );
    if still_runs.get() {
        return Err(KernelError::paused(
            "the command of this effect still runs; the kernel writes down what became of it",
        ));
    }
    settled
}

/// `run.finish`: ends the run with the receipt of its worker. The ledger refuses a success without its checks, and a
/// receipt that differs from what it knows about the run. With it the worker says what the run used.
pub fn finish(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id", "receipt", "used"])?;
    let lease = lease(context)?;
    let command_id = required_command(context)?;
    let receipt = params.get("receipt").unwrap_or(&Value::Null);
    validate("ResultReceipt", receipt).map_err(|error| KernelError::params(&error))?;
    let receipt: ResultReceipt = decode(receipt).map_err(|error| KernelError::params(&error))?;
    // The ledger ends the run that the receipt names. It must be the run of the token.
    if receipt.run_id.0 != lease.run_id {
        return Err(KernelError::contract_rule(
            "/receipt/run_id",
            "the receipt is of another run",
        ));
    }
    let used = match params.get("used").filter(|used| !used.is_null()) {
        Some(said) => {
            let said: Used = super::decode(said)?;
            // A wrong word is refused before anything is left out of it.
            said.check().map_err(KernelError::from)?;
            without_secrets(context.app, said)
        }
        None => None,
    };
    let answer = runs::finish_with(
        &context.app.ledger,
        &FinishRun {
            key: key_of(context, command_id),
            lease_epoch: lease.lease_epoch,
            receipt,
        },
        used.as_ref(),
    )
    .map_err(KernelError::from)?;
    context
        .app
        .workers
        .ended(&answer.value.run_id, answer.value.lease_epoch);
    end_all(context.app, &answer.value)?;
    Ok(json!({"run": to_value(&answer.value)?}))
}

/// What a run used, without the names in which a stored secret of the owner stands: an ID may have all letters of one, and the observer hears
/// what is written here. A name can also only begin like one (`skill.github_pr-review` beside a key `github_pat_…`), so such a name is no
/// mistake of the worker and keeps no run from its end. When the name of the model is one, or nobody can say what is a secret, nothing is said
/// about the use: that is unknown.
fn without_secrets(app: &App, mut used: Used) -> Option<Used> {
    let redactor = match app.trust.redactor() {
        Ok(redactor) => redactor,
        Err(error) => {
            let line = format!(
                "what a run used is not known: {}",
                KernelError::from(error).code
            );
            crate::logs::line(&app.home, &line);
            return None;
        }
    };
    let is_free = |name: &str| redactor.text(name) == name;
    if !is_free(&used.model_id) {
        return None;
    }
    used.flags.retain(|one| is_free(&one.flag_id));
    used.parts.retain(|one| is_free(&one.part_id));
    used.offered.retain(|id| is_free(id));
    Some(used)
}

/// Nothing goes on in a run that has ended, nor below it. All of them are told to stop before anybody waits for one.
fn end_all(app: &App, run: &RunRecord) -> Result<(), KernelError> {
    app.guards.stop_commands(&run.run_id);
    super::run::end_below(app, &run.run_id)?;
    app.guards.end_commands(&run.run_id, run.lease_epoch, || {})
}

/// `run.take_over`: gives a run whose worker is lost to the caller, with the token of a new lease epoch.
pub fn take_over(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let (run_id, key) = lost_run(context, params)?;
    give_again(context, run_id, |may| {
        runs::take_over(&context.app.ledger, &key, run_id, may)
    })
}

/// Gives a run that stopped to a new worker. `give` is the change of the ledger, which asks whether the run may go: when its old worker is
/// lost, and when there is room for it. A repeat is answered before that, so it gets its first answer however full it is.
pub(super) fn give_again(
    context: &Context<'_>,
    run_id: &str,
    give: impl FnOnce(&dyn Fn(&RunRecord) -> Worker) -> harness_ledger::Result<Answer<RunRecord>>,
) -> Result<Value, KernelError> {
    let giving = context.app.workers.giving();
    // Asked here and not inside of the transaction, because it reads the machine.
    let room = room::allow_again(context.app, run_id);
    let was_lost = Cell::new(false);
    let given = give(&|record| {
        let worker = worker_of(context)(record);
        was_lost.set(matches!(worker, Worker::Lost(_)));
        if room.is_ok() { worker } else { Worker::Alive }
    });
    match (given, room) {
        (Err(LedgerError::WorkerAlive), Err(full)) if was_lost.get() => Err(full),
        (given, _) => {
            let answer = given?;
            end_commands_of_lost(context, &answer.value, giving)?;
            let approvals = context.app.trust.approvals();
            let closed = approvals.and_then(|all| all.close_questions(&Id(run_id.to_owned())));
            if let Err(error) = closed {
                // The new worker goes on. A question that stays open keeps every review away and lets no run succeed, so nothing is lost.
                let text = format!(
                    "the questions of {run_id} stay open: {}",
                    error.code().as_str()
                );
                crate::logs::line(&context.app.home, &text);
            }
            with_token(context, &answer.value)
        }
    }
}

/// `run.close`: ends a run that nobody works on: `crashed` when its worker is lost, `closed_by_reconcile` when it
/// reconciles and none of its effects is open.
pub fn close(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let (run_id, key) = lost_run(context, params)?;
    let giving = context.app.workers.giving();
    let app = context.app;
    let answer =
        runs::close(&app.ledger, &key, run_id, worker_of(context)).map_err(KernelError::from)?;
    drop(giving);
    let run = &answer.value;
    app.workers.ended(&run.run_id, run.lease_epoch);
    end_all(app, run)?;
    Ok(json!({"run": to_value(run)?}))
}

fn lost_run<'a>(
    context: &Context<'_>,
    params: &'a Value,
) -> Result<(&'a str, CommandKey), KernelError> {
    only_keys(params, &["run_id"])?;
    let command_id = required_command(context)?;
    let run_id = super::id_param(params, "run_id")?;
    Ok((run_id, key_of(context, command_id)))
}

/// Ends what still runs in the sandbox for the leases before this one, and waits for it: the next worker looks at the project and goes on
/// from what it sees, and it can begin when it has the token of the answer. A repeat of the call waits too, and leaves the commands of
/// the next worker.
///
/// The wait can take longer than a worker may be silent, so the new lease gives signs of life meanwhile. Others can be given their runs.
pub(super) fn end_commands_of_lost(
    context: &Context<'_>,
    run: &RunRecord,
    giving: MutexGuard<'_, ()>,
) -> Result<(), KernelError> {
    let app = context.app;
    let is_alive = || {
        let workers = &app.workers;
        workers.expect(&run.run_id, run.lease_epoch, Instant::now());
    };
    is_alive();
    drop(giving);
    app.guards
        .end_commands(&run.run_id, run.lease_epoch - 1, is_alive)
}

/// Whether the worker of a run is lost, and which of its commands still run then. Asked by the ledger inside its transaction, about the lease
/// that it sees there. A command that is not in the list yet has not begun, and without the lease it does not begin any more.
fn worker_of(context: &Context<'_>) -> impl FnOnce(&RunRecord) -> Worker {
    |record| {
        let app = context.app;
        let (run_id, epoch) = (&record.run_id, record.lease_epoch);
        if app.workers.lost(run_id, epoch, Instant::now()) {
            Worker::Lost(app.guards.effects_running(run_id))
        } else {
            Worker::Alive
        }
    }
}

fn encoded<T: Serialize>(value: &T) -> harness_ledger::Result<Value> {
    serde_json::to_value(value)
        .map_err(|_| LedgerError::Internal("the effect cannot be encoded".into()))
}
