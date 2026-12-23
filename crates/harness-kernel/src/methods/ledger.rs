//! `ledger.*` handlers: thin functions over the ledger's sessions (plan Appendix B). Only the system
//! principal may call them (table), so a caller of another kind never reaches this code.

use super::{Context, id_param, ledger_call, only_keys};
use crate::errors::KernelError;
use harness_ledger::entries::NewEntry;
use harness_ledger::handoffs::NewHandoff;
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::snapshots::NewSnapshot;
use harness_ledger::spans::NewSpan;
use harness_ledger::telemetry::{EventKind, NewTelemetry};
use harness_ledger::{entries, handoffs, outbox, retention, snapshots, spans, stream, telemetry};
use harness_protocol::contracts_generated::run_generated::SessionStatus;
use harness_protocol::error::{Code, ContractError};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// The largest page of `ledger.session_list`.
const MAX_PAGE: u64 = 500;
/// The page of `ledger.session_list` without a limit.
const DEFAULT_PAGE: u32 = 50;

const SESSION_FIELDS: &[&str] = &[
    "session_id",
    "surface",
    "mode",
    "model_profile",
    "project_id",
    "repo_root",
    "worktree_path",
    "git_branch",
];

/// `ledger.session_create`: the parameters are a new session, as the ledger takes it.
pub fn session_create(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, SESSION_FIELDS)?;
    if let Some(id) = params.get("session_id") {
        harness_protocol::validate("Id", id).map_err(|error| KernelError::params(&error))?;
    }
    let request: NewSession = serde_json::from_value(params.clone()).map_err(|_| {
        KernelError::params(&ContractError::new(
            Code::SchemaType,
            "",
            "the session does not have the shape of a session",
        ))
    })?;
    if let Some(project) = request.project_id.as_deref() {
        context.check_project_claim(project)?;
    }
    let record = sessions::create(&context.app.ledger, &request).map_err(KernelError::from)?;
    to_value(&record)
}

/// `ledger.session_get`: one session.
pub fn session_get(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["session_id"])?;
    let session_id = id_param(params, "session_id")?;
    let record = sessions::get(&context.app.ledger, session_id).map_err(KernelError::from)?;
    to_value(&record)
}

/// `ledger.session_list`: sessions, newest first, optionally of one project.
pub fn session_list(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["project_id", "limit"])?;
    let project = match params.get("project_id") {
        Some(_) => Some(id_param(params, "project_id")?),
        None => None,
    };
    if let Some(project) = project {
        context.check_project_claim(project)?;
    }
    let limit = match params.get("limit") {
        None => DEFAULT_PAGE,
        Some(value) => match value.as_u64() {
            Some(limit) if (1..=MAX_PAGE).contains(&limit) => {
                u32::try_from(limit).unwrap_or(DEFAULT_PAGE)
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
    let records = sessions::list(&context.app.ledger, project, limit).map_err(KernelError::from)?;
    Ok(json!({"sessions": to_value(&records)?}))
}

fn to_value<T: serde::Serialize>(value: &T) -> Result<Value, KernelError> {
    serde_json::to_value(value).map_err(|_| KernelError::internal())
}

/// `ledger.session_update`: the status of one session.
#[derive(Serialize, Deserialize)]
struct SessionUpdate {
    session_id: String,
    status: SessionStatus,
}

pub fn session_update(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: SessionUpdate| {
        sessions::set_status(ledger, &request.session_id, request.status)
    })
}

#[derive(Serialize, Deserialize)]
struct TelemetryQuery {
    kind: Option<EventKind>,
    since_utc: String,
    limit: u32,
}

pub fn query_telemetry(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: TelemetryQuery| {
        telemetry::query(ledger, request.kind, &request.since_utc, request.limit)
    })
}

#[derive(Serialize, Deserialize)]
struct SinceRequest {
    since_utc: String,
}

pub fn query_gaps(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: SinceRequest| {
        telemetry::gaps(ledger, &request.since_utc)
    })
}

#[derive(Serialize, Deserialize)]
struct TraceRequest {
    trace_id: String,
}

pub fn query_trace(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: TraceRequest| {
        spans::trace(ledger, &request.trace_id)
    })
}

#[derive(Serialize, Deserialize)]
struct SnapshotRequest {
    session_id: String,
    turn_index: i64,
}

pub fn get_turn_snapshots(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: SnapshotRequest| {
        snapshots::get(ledger, &request.session_id, request.turn_index)
    })
}

#[derive(Serialize, Deserialize)]
struct ForkRequest {
    source_id: String,
    at_turn: i64,
    new_id: Option<String>,
}

pub fn fork_session(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: ForkRequest| {
        sessions::fork(ledger, &request.source_id, request.at_turn, request.new_id)
    })
}

#[derive(Serialize, Deserialize)]
struct AppendText {
    run_id: String,
    lease_epoch: i64,
    text: String,
}

pub fn append_stream_event(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: AppendText| {
        stream::append_text(ledger, &request.run_id, request.lease_epoch, &request.text)
            .map(|answer| json!({"written": answer.value, "replayed": answer.replayed}))
    })
}

#[derive(Serialize, Deserialize)]
struct ReplayRequest {
    run_id: String,
    after_seq: i64,
    limit: u32,
}

pub fn replay_stream_events(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: ReplayRequest| {
        stream::replay(ledger, &request.run_id, request.after_seq, request.limit)
    })
}

#[derive(Serialize, Deserialize)]
struct OutboxRequest {
    target: String,
    key: String,
    payload: Value,
    next_retry_utc: String,
}

pub fn outbox_enqueue(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: OutboxRequest| {
        outbox::enqueue(
            ledger,
            &request.target,
            &request.key,
            &request.payload,
            &request.next_retry_utc,
        )
        .map(|(record, created)| json!({"outbox": record, "created": created}))
    })
}

#[derive(Serialize, Deserialize)]
struct OutboxAck {
    outbox_id: String,
}

pub fn outbox_ack(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: OutboxAck| {
        outbox::ack(ledger, &request.outbox_id)
    })
}

#[derive(Serialize, Deserialize)]
struct LatestHandoff {
    session_id: String,
}

pub fn get_latest_handoff(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: LatestHandoff| {
        handoffs::latest(ledger, &request.session_id)
    })
}

#[derive(Serialize, Deserialize)]
struct BranchRequest {
    leaf_entry_id: String,
}

pub fn get_branch(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: BranchRequest| {
        entries::branch(ledger, &request.leaf_entry_id)
    })
}

#[derive(Serialize, Deserialize)]
struct EntrySearch {
    session_id: String,
    query: String,
    limit: u32,
}

pub fn session_search(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: EntrySearch| {
        entries::search(ledger, &request.session_id, &request.query, request.limit)
    })
}

/// `ledger.prune_expired`: removes what its retention class has let expire; the system only.
#[derive(Serialize, Deserialize)]
struct NoParams {}

pub fn prune_expired(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, _request: NoParams| {
        retention::prune_expired(ledger)
    })
}

pub fn record_telemetry(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: NewTelemetry| {
        telemetry::record(ledger, &request)
    })
}

pub fn write_span(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: NewSpan| {
        spans::write(ledger, &request)
    })
}

pub fn save_turn_snapshot(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: NewSnapshot| {
        snapshots::save(ledger, &request)
            .map(|(record, created)| json!({"snapshot": record, "created": created}))
    })
}

pub fn save_handoff(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: NewHandoff| {
        handoffs::write(ledger, &request)
            .map(|(record, created)| json!({"handoff": record, "created": created}))
    })
}

pub fn append_entry(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: NewEntry| {
        entries::append(ledger, &request)
    })
}
