//! `run.*` handlers over the ledger's runs (plan H1, decision 0002).
//!
//! `run.submit` creates a run and answers with the run and its worker token. The token is a function of the
//! run's own record (its ID, project, lease epoch and deadline), so a repeated submit answers with the same
//! bytes, not only the same run.

use super::{Context, id_param, only_keys, write_with};
use crate::app::App;
use crate::errors::KernelError;
use crate::project_folder;
use crate::room;
use crate::session::{MAX_LINE, Principal, ledger_now};
use crate::tokens::RunClaims;
use harness_ledger::Space;
use harness_ledger::effects;
use harness_ledger::error::LedgerError;
use harness_ledger::runs::RunRecord;
use harness_ledger::runs::{self, CancelRun, CommandKey, SubmitRun};
use harness_protocol::contracts_generated::rpc_generated::CancelRequest;
use harness_protocol::contracts_generated::run_generated::TaskContract;
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use harness_protocol::decode::decode;
use harness_protocol::error::{Code, ContractError};
use harness_protocol::{canonical_json, validate};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Instant;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

/// A worker token without a deadline lasts one day from the submit or from the resume that gave it.
const DEFAULT_TOKEN_LIFETIME: i64 = 24 * 60 * 60;

/// The command ID that the session took out of a run command's parameters. A run command needs one.
pub(super) fn required_command(context: &Context<'_>) -> Result<String, KernelError> {
    context.command_id.clone().ok_or_else(|| {
        KernelError::params(&ContractError::new(
            harness_protocol::error::Code::SchemaRequired,
            "/command_id",
            "command_id is missing",
        ))
    })
}

/// The parameters with the command ID put back, as the contract of a request that names one has them.
fn with_command(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let command_id = required_command(context)?;
    let mut object = params.as_object().cloned().unwrap_or_default();
    object.insert("command_id".to_owned(), Value::String(command_id));
    Ok(Value::Object(object))
}

/// `run.submit`: parameters `{command_id, contract, parent_run_id?, origin_id?}`. Creates the run once for the key; a repeat with the
/// same content answers the same; other content is `ERR_COMMAND_CONFLICT`. The run above it and where the work comes from are
/// written down here and nowhere else (decision guards, "Where work comes from").
pub fn submit(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["contract", "parent_run_id", "origin_id"])?;
    let command_id = required_command(context)?;
    let contract_value = params.get("contract").ok_or_else(|| {
        KernelError::params(&ContractError::new(
            harness_protocol::error::Code::SchemaRequired,
            "/contract",
            "contract is missing",
        ))
    })?;
    validate("TaskContract", contract_value).map_err(|error| KernelError::params(&error))?;
    check_room(contract_value)?;
    let contract: TaskContract =
        decode(contract_value).map_err(|error| KernelError::params(&error))?;
    context.check_project_claim(&contract.project.project_id.0)?;
    let parent_run_id = params
        .get("parent_run_id")
        .map(|_| id_param(params, "parent_run_id").map(str::to_owned))
        .transpose()?;
    let origin = params
        .get("origin_id")
        .map(OriginId::deserialize)
        .transpose()
        .map_err(|_| {
            KernelError::params(&ContractError::new(
                Code::SchemaEnum,
                "/origin_id",
                "this is no origin",
            ))
        })?;
    let _giving = context.app.workers.giving();
    let ledger = &context.app.ledger;
    // A run that is there already is a repeat, which gets its first answer however full it is, or a conflict.
    let is_new = matches!(
        runs::get(ledger, &contract.run_id.0),
        Err(LedgerError::NotFound(_))
    );
    if is_new
        && !runs::is_for_a_person(
            ledger,
            &contract.session_id.0,
            parent_run_id.as_deref(),
            origin,
        )?
    {
        room::allow_run(context.app, parent_run_id.as_deref())?;
    }
    // A command that begins looks at the projects under the same lock, so of the two one sees the other.
    let folder = project_folder::of_new_run(context.app, &contract.project.root)?;
    let is_copy_of_above = match (&folder, &parent_run_id) {
        (Some(folder), Some(above)) => project_folder::is_copy_of(context.app, folder, above)?,
        _ => false,
    };
    let workplace = folder.as_ref().map(|folder| runs::Workplace {
        folder,
        is_copy_of_above,
    });
    let answer = runs::submit_in(
        &context.app.ledger,
        SubmitRun {
            key: CommandKey {
                principal: context.principal.ledger_name(),
                command_id,
            },
            contract,
            parent_run_id,
        },
        origin,
        workplace.as_ref(),
    )
    .map_err(KernelError::from)?;
    with_token(context, &answer.value)
}

/// The run and the token of its lease. The worker that gets the token has time to connect before it counts as lost.
pub(super) fn with_token(context: &Context<'_>, record: &RunRecord) -> Result<Value, KernelError> {
    let token = context.app.runs.mint(&claims_of(record)?);
    context
        .app
        .workers
        .expect(&record.run_id, record.lease_epoch, Instant::now());
    Ok(json!({"run": to_value(record)?, "run_token": token}))
}

/// What the answer of a submit or a resume holds besides the contract: the other members of the run, the token and the
/// envelope. All of them are short, so 8 KiB is more than they need.
const ANSWER_ROOM: usize = 8 * 1024;

/// Refuses a contract whose answer would not fit a line. The answer carries the token of the run, and an answer that
/// is too large is kept as a blob, where a token must never be.
fn check_room(contract: &Value) -> Result<(), KernelError> {
    if canonical_json(contract).len() > MAX_LINE - ANSWER_ROOM {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaLength,
            "/contract",
            "the contract leaves no room for the answer on one line of 4 MiB",
        )));
    }
    Ok(())
}

/// `run.get`: the run. The caller's claims were checked before this runs.
pub fn get(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id"])?;
    let run_id = id_param(params, "run_id")?;
    let record = runs::get(&context.app.ledger, run_id).map_err(KernelError::from)?;
    to_value(&record)
}

/// The claims of the token of a run: its ID, its project, its lease epoch and when it stops being valid. `updated_at`
/// of the record that a submit or a resume answers is the time of that submit or resume. A repeat answers the
/// stored record, so it gives the same token.
fn claims_of(record: &RunRecord) -> Result<RunClaims, KernelError> {
    let base = match record.deadline_utc.as_deref() {
        Some(deadline) => unix_of(deadline)?,
        None => unix_of(&record.updated_at)?.saturating_add(DEFAULT_TOKEN_LIFETIME),
    };
    Ok(RunClaims {
        run_id: record.run_id.clone(),
        project_id: record
            .project_id
            .clone()
            .unwrap_or_else(|| crate::session::HOME_PROJECT.to_owned()),
        lease_epoch: record.lease_epoch,
        expires_at: base,
    })
}

pub(super) fn unix_of(text: &str) -> Result<i64, KernelError> {
    OffsetDateTime::parse(text, &Rfc3339)
        .map(|at| at.unix_timestamp())
        .map_err(|_| KernelError::internal())
}

pub(super) fn to_value<T: serde::Serialize>(value: &T) -> Result<Value, KernelError> {
    serde_json::to_value(value).map_err(|_| KernelError::internal())
}

/// The largest page of `run.events`.
const MAX_EVENTS: u64 = 500;
/// The page of `run.events` without a limit.
const DEFAULT_EVENTS: u32 = 100;
/// How many runs a list has when nobody says how many.
const DEFAULT_RUNS: u32 = 50;

/// What a worker asks for: a new token for its own run and lease.
#[derive(Debug, Serialize, Deserialize)]
struct RenewAsk {
    run_id: String,
    lease_epoch: i64,
}

/// `run.renew_token {run_id, lease_epoch}`: a new token for the same run, contract, scope and lease. Only the worker that holds the lease
/// of an open run gets one, and it never lasts longer than the deadline of the run; the token it replaces ends by its own time.
pub fn renew_token(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id", "lease_epoch"])?;
    let ask: RenewAsk = super::decode(params)?;
    let Principal::Worker(held) = context.principal else {
        return Err(KernelError::denied());
    };
    if held.lease_epoch != ask.lease_epoch {
        return Err(KernelError::stale_lease());
    }
    let record = runs::get(&context.app.ledger, &ask.run_id).map_err(KernelError::from)?;
    if record.lease_epoch != ask.lease_epoch {
        return Err(KernelError::stale_lease());
    }
    super::trust::open_run(&record)?;
    let now = ledger_now(context.app);
    let longest = now.saturating_add(DEFAULT_TOKEN_LIFETIME);
    let deadline = match record.deadline_utc.as_deref() {
        Some(deadline) => unix_of(deadline)?,
        None => longest,
    };
    let expires_at = longest.min(deadline);
    if expires_at <= now {
        return Err(KernelError::unauthenticated(
            "the run has reached its deadline",
        ));
    }
    let mut claims = claims_of(&record)?;
    claims.expires_at = expires_at;
    let token = context.app.runs.mint(&claims);
    let until = OffsetDateTime::from_unix_timestamp(expires_at)
        .map_err(|_| KernelError::internal())?
        .format(&Rfc3339)
        .map_err(|_| KernelError::internal())?;
    Ok(json!({"run_token": token, "expires_at": until}))
}

/// `run.cancel`: parameters are a `CancelRequest`. Ends the run as cancelled, once; a repeat with the same
/// content answers the same run.
pub fn cancel(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let params = &with_command(context, params)?;
    validate("CancelRequest", params).map_err(|error| KernelError::params(&error))?;
    let request: CancelRequest =
        harness_protocol::decode::decode(params).map_err(|error| KernelError::params(&error))?;
    // The typed reason comes from the caller, never from the text (decision 0002). The text is the person's note.
    let reason = match context.principal {
        Principal::Owner => "user_cancelled",
        Principal::System => "system_cancelled",
        Principal::Worker(_) => "worker_cancelled",
        Principal::Anonymous | Principal::Device(_) => return Err(KernelError::denied()),
    };
    let answer = runs::cancel(
        &context.app.ledger,
        &CancelRun {
            key: CommandKey {
                principal: context.principal.ledger_name(),
                command_id: request.command_id.0.clone(),
            },
            run_id: request.run_id.0.clone(),
            reason: reason.to_owned(),
            note: request.reason,
        },
    )
    .map_err(KernelError::from)?;
    // Nothing new starts in a run that has ended, and what runs of it stops now.
    context.app.guards.stop_commands(&request.run_id.0);
    context
        .app
        .workers
        .ended(&answer.value.run_id, answer.value.lease_epoch);
    stop_below(context.app, &answer.value.run_id)?;
    // Its worker may be lost already.
    crate::workers::abandon_ended(context.app);
    Ok(json!({"run": to_value(&answer.value)?}))
}

/// The runs below a run have ended with it, in the same transaction. Here their commands are told to stop too, with every process of them. The
/// answer has these runs with their last leases. A run that works below it has begun since then: it took over, or it looks at the work. A
/// repeat of the call leaves that one alone, and so everything below it that works.
pub(super) fn stop_below(app: &App, run_id: &str) -> Result<Vec<(String, i64)>, KernelError> {
    let mut stopped = Vec::new();
    for below in runs::below(&app.ledger, run_id).map_err(KernelError::from)? {
        let record = runs::get(&app.ledger, &below).map_err(KernelError::from)?;
        if !runs::is_terminal(record.state) {
            continue;
        }
        app.guards.stop_commands(&below);
        app.workers.ended(&below, record.lease_epoch);
        stopped.push((below, record.lease_epoch));
    }
    Ok(stopped)
}

/// Stops them and waits until none of their commands is left: nothing goes on in a task that is over.
pub(super) fn end_below(app: &App, run_id: &str) -> Result<(), KernelError> {
    for (below, lease_epoch) in stop_below(app, run_id)? {
        app.guards.end_commands(&below, lease_epoch, || {})?;
    }
    Ok(())
}

/// `run.resume`: parameters `{command_id, run_id}`. A waiting run becomes runnable again, once per command.
pub fn resume(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id"])?;
    let command_id = required_command(context)?;
    let run_id = id_param(params, "run_id")?;
    let key = CommandKey {
        principal: context.principal.ledger_name(),
        command_id,
    };
    // The resume starts a new lease epoch, so the reply carries the token of that epoch.
    super::work::give_again(context, run_id, |may| {
        runs::resume(&context.app.ledger, &key, run_id, may)
    })
}

/// `run.receipt`: the receipt of an ended run, or `null` while the run is still going.
pub fn receipt(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id"])?;
    let run_id = id_param(params, "run_id")?;
    let receipt = runs::receipt(&context.app.ledger, run_id).map_err(KernelError::from)?;
    Ok(json!({"run_id": run_id, "receipt": to_value(&receipt)?}))
}

/// `run.list`: the runs of this computer in short, the newest first.
pub fn list(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let query: runs::RunQuery = super::decode(params)?;
    if let Some(project) = query.project_id.as_deref() {
        context.check_project_claim(project)?;
    }
    if query
        .limit
        .is_some_and(|limit| !(1..=runs::MAX_RUNS).contains(&limit))
    {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaRange,
            "/limit",
            "limit must be between 1 and 500",
        )));
    }
    let of_caller = runs::RunQuery {
        project_id: query
            .project_id
            .or_else(|| context.caller.project_id.clone()),
        ..query
    };
    let found =
        runs::page(&context.app.ledger, &of_caller, DEFAULT_RUNS).map_err(KernelError::from)?;
    let mut at_work = Vec::new();
    for run in &found.runs {
        if run.has_worker().map_err(KernelError::from)? {
            at_work.push((run.run_id.as_str(), run.lease_epoch));
        }
    }
    // The program that should be at work on such a run is gone: it has ended without a word, or was killed. Another one can take the run over
    // then (`run.take_over`), or a person closes it. Without this it looks for ever as if somebody worked on it.
    let lost = context.app.workers.lost_among(at_work.into_iter());
    let mut told = Vec::with_capacity(found.runs.len());
    for run in &found.runs {
        let mut shown = to_value(run)?;
        shown["is_lost"] = json!(lost.contains(run.run_id.as_str()));
        told.push(shown);
    }
    Ok(json!({"runs": told, "next_cursor": found.next_cursor}))
}

/// `run.review`: what a person needs to decide: the run, whether its worker is lost, its receipt if any, and its effects.
pub fn review(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id"])?;
    let run_id = id_param(params, "run_id")?;
    let record = runs::get(&context.app.ledger, run_id).map_err(KernelError::from)?;
    let effects = effects::list_for_run(&context.app.ledger, run_id).map_err(KernelError::from)?;
    let at_work = runs::has_worker(record.state).then_some((run_id, record.lease_epoch));
    let lost = context.app.workers.lost_among(at_work.into_iter());
    Ok(json!({
        "run": to_value(&record)?,
        "is_lost": !lost.is_empty(),
        "effects": to_value(&effects)?,
        "approvals": super::trust_approvals::questions(context, run_id)?,
    }))
}

/// `run.reconcile`: parameters `{run_id, effect_id}`. Marks an effect of the run as reconciled, after a
/// person or a check has looked at what happened.
pub fn reconcile(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id", "effect_id"])?;
    let run_id = id_param(params, "run_id")?;
    let effect_id = id_param(params, "effect_id")?;
    write_with(
        Space::Reserve,
        context,
        "run.reconcile",
        params,
        |ledger, tx, _: ReconcileRequest| {
            let reconciled = effects::reconcile_in(ledger, tx, Some(run_id), effect_id)?;
            serde_json::to_value(&reconciled)
                .map_err(|_| LedgerError::Internal("the effect cannot be encoded".into()))
        },
    )
}

#[derive(Serialize, Deserialize)]
struct ReconcileRequest {
    run_id: String,
    effect_id: String,
}

/// `run.events`: the events of a run after a sequence number, in order. With `follow`, the connection
/// receives the later events as `run.event` notifications (see `session.rs`).
pub fn events(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id", "after_seq", "limit", "follow"])?;
    let run_id = id_param(params, "run_id")?;
    let after_seq = match params.get("after_seq") {
        None => 0,
        Some(value) => value.as_i64().filter(|seq| *seq >= 0).ok_or_else(|| {
            KernelError::params(&ContractError::new(
                Code::SchemaRange,
                "/after_seq",
                "after_seq must be a whole number of zero or more",
            ))
        })?,
    };
    let limit = match params.get("limit") {
        None => DEFAULT_EVENTS,
        Some(value) => match value.as_u64() {
            Some(limit) if (1..=MAX_EVENTS).contains(&limit) => {
                u32::try_from(limit).unwrap_or(DEFAULT_EVENTS)
            }
            _ => {
                return Err(KernelError::params(&ContractError::new(
                    Code::SchemaRange,
                    "/limit",
                    "limit must be between 1 and 500",
                )));
            }
        },
    };
    if let Some(follow) = params.get("follow")
        && !follow.is_boolean()
    {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaType,
            "/follow",
            "follow must be true or false",
        )));
    }
    let feed =
        runs::feed(&context.app.ledger, run_id, after_seq, limit).map_err(KernelError::from)?;
    let head_seq = feed.record.last_seq;
    if !feed.contiguous {
        // The cursor cannot be caught up from rows: the answer is the committed mark and the run record of the
        // same commit, and the reader continues from the mark.
        return Ok(json!({
            "run_id": run_id,
            "events": [],
            "last_seq": head_seq,
            "head_seq": head_seq,
            "reset": {
                "cursor": head_seq,
                "snapshot": to_value(&feed.record)?,
            },
        }));
    }
    let last_seq = feed.events.last().map_or(after_seq, |event| event.run_seq);
    Ok(json!({
        "run_id": run_id,
        "events": to_value(&feed.events)?,
        "last_seq": last_seq,
        "head_seq": head_seq,
    }))
}
