//! `ledger.*` handlers: thin functions over the ledger's sessions (plan Appendix B). Only the system
//! principal may call them (table), so a caller of another kind never reaches this code.

use super::{Context, command_key, decode, id_param, ledger_call, only_keys, write, write_with};
use crate::errors::KernelError;
use crate::session::HOME_PROJECT;
use harness_ledger::entries::NewEntry;
use harness_ledger::error::LedgerError;
use harness_ledger::handoffs::NewHandoff;
use harness_ledger::observe::{self, Findings};
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::snapshots::NewSnapshot;
use harness_ledger::spans::NewSpan;
use harness_ledger::telemetry::{EventKind, NewTelemetry};
use harness_ledger::{
    Space, blobs, entries, entry_tree, handoffs, outbox, retention, snapshots, spans, stream,
    telemetry,
};
use harness_protocol::contracts_generated::run_generated::SessionStatus;
use harness_protocol::error::{Code, ContractError};
use harness_store::PutOptions;
use harness_store::ports::RetentionClass;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::Cursor;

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
    write(
        context,
        "ledger.session_create",
        params,
        |ledger, tx, request: NewSession| stored(&sessions::create_in(ledger, tx, &request)?),
    )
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

/// A stored record as the answer of a write's change.
fn stored<T: Serialize>(value: &T) -> harness_ledger::error::Result<Value> {
    serde_json::to_value(value)
        .map_err(|_| LedgerError::Internal("a stored record does not serialize".into()))
}

/// `ledger.session_update`: the status of one session.
#[derive(Serialize, Deserialize)]
struct SessionUpdate {
    session_id: String,
    status: SessionStatus,
    expected: Option<SessionStatus>,
}

pub fn session_update(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "ledger.session_update",
        params,
        |ledger, tx, request: SessionUpdate| {
            stored(&sessions::set_status_in(
                ledger,
                tx,
                &request.session_id,
                request.status,
                request.expected,
            )?)
        },
    )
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
struct ObserveRequest {
    limit: u32,
}

/// `ledger.observe`: the runs that have ended and that the observer has not looked at, in codes and numbers.
pub fn observe(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: ObserveRequest| {
        observe::unread(ledger, request.limit)
    })
}

/// `ledger.keep_findings`: what the observer found, and the place where it goes on. On low disk both stay as they were, so nothing is lost.
pub fn keep_findings(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let nothing = json!({"is_kept": false});
    if let Some(answer) = shed(context, "ledger.keep_findings", params, nothing)? {
        return Ok(answer);
    }
    write_with(
        Space::Diagnostic,
        context,
        "ledger.keep_findings",
        params,
        |ledger, tx, request: Findings| {
            observe::keep_in(ledger, tx, &request)?;
            Ok(json!({"is_kept": true}))
        },
    )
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
    at_entry: Option<String>,
    new_id: Option<String>,
}

pub fn fork_session(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "ledger.fork_session",
        params,
        |ledger, tx, request: ForkRequest| {
            stored(&sessions::fork_in(
                ledger,
                tx,
                &request.source_id,
                request.at_turn,
                request.at_entry.as_deref(),
                request.new_id,
            )?)
        },
    )
}

#[derive(Serialize, Deserialize)]
struct AppendText {
    run_id: String,
    lease_epoch: i64,
    text: String,
}

pub fn append_stream_event(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    // Token frames are shed on low disk: nothing is stored or counted.
    let none = json!({"written": 0, "replayed": false});
    if let Some(answer) = shed(context, "ledger.append_stream_event", params, none)? {
        return Ok(answer);
    }
    write_with(
        Space::Diagnostic,
        context,
        "ledger.append_stream_event",
        params,
        |ledger, tx, request: AppendText| {
            stream::append_text_in(
                ledger,
                tx,
                &request.run_id,
                request.lease_epoch,
                &request.text,
            )
            .map(|answer| json!({"written": answer.value, "replayed": answer.replayed}))
        },
    )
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

/// `ledger.outbox_enqueue`. A message leaves this computer or waits for a person, so no stored secret of the owner is in it (plan Appendix B,
/// "Redaction"). Only what goes to a session stays as it was written: it is for the model of that session, and nothing delivers it outward.
pub fn outbox_enqueue(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let target = params.get("target").and_then(Value::as_str).unwrap_or("");
    let redactor = if target.starts_with(&outbox::session_target("")) {
        None
    } else {
        Some(context.app.trust.redactor()?)
    };
    let clean = |payload: &Value| match &redactor {
        Some(redactor) => redactor.value(payload),
        None => payload.clone(),
    };
    write(
        context,
        "ledger.outbox_enqueue",
        params,
        |ledger, tx, request: OutboxRequest| {
            let payload = clean(&request.payload);
            let (key, target) = (&request.key, &request.target);
            let (record, repeated) = match outbox::enqueue_in(
                ledger,
                tx,
                target,
                key,
                &payload,
                &request.next_retry_utc,
            ) {
                Err(LedgerError::CommandConflict) => {
                    // The same words, and a secret that was stored after the first time: it still stands in that row.
                    let first = outbox::under_key_in(tx, key)?;
                    if first.target != *target || clean(&first.payload) != payload {
                        return Err(LedgerError::CommandConflict);
                    }
                    (first, true)
                }
                done => done?,
            };
            Ok(json!({"outbox": stored(&record)?, "created": !repeated}))
        },
    )
}

#[derive(Serialize, Deserialize)]
struct OutboxPending {
    target: String,
    limit: u32,
    #[serde(default)]
    after: Option<String>,
}

/// `ledger.outbox_pending`: what waits for one target, oldest first. `after` is the last row of the page before.
pub fn outbox_pending(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: OutboxPending| {
        outbox::pending_after(
            ledger,
            &request.target,
            request.after.as_deref(),
            request.limit,
        )
    })
}

#[derive(Serialize, Deserialize)]
struct OutboxAck {
    outbox_id: String,
}

pub fn outbox_ack(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write_with(
        Space::Reserve,
        context,
        "ledger.outbox_ack",
        params,
        |ledger, tx, request: OutboxAck| stored(&outbox::ack_in(ledger, tx, &request.outbox_id)?),
    )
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
struct SessionEntries {
    session_id: String,
    after: i64,
    limit: u32,
}

/// `ledger.session_entries`: the tree of a session, every branch of it, a page at a time.
pub fn session_entries(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: SessionEntries| {
        sessions::get(ledger, &request.session_id)?;
        entry_tree::nodes(ledger, &request.session_id, request.after, request.limit)
    })
}

/// `ledger.prune_expired`: removes what its retention class has let expire; the system only.
#[derive(Serialize, Deserialize)]
struct NoParams {}

pub fn prune_expired(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    // A cleanup frees space, so it works on low disk.
    write_with(
        Space::Reserve,
        context,
        "ledger.prune_expired",
        params,
        |ledger, tx, _request: NoParams| stored(&retention::prune_expired_in(ledger, tx)?),
    )
}

/// On low disk a diagnostic is shed before the write that would be refused, and the answer is `nothing`. A repeat of
/// one that was stored before still gets its stored answer. `None` when there is space, so the write goes on.
fn shed(
    context: &Context<'_>,
    method: &str,
    params: &Value,
    nothing: Value,
) -> Result<Option<Value>, KernelError> {
    let ledger = context.app.ledger.as_ref();
    if !ledger.disk_is_low().map_err(KernelError::from)? {
        return Ok(None);
    }
    let stored = replayed(context, method, params)?;
    Ok(Some(stored.unwrap_or(nothing)))
}

/// The stored answer of a write that was applied before under this command ID.
fn replayed(
    context: &Context<'_>,
    method: &str,
    params: &Value,
) -> Result<Option<Value>, KernelError> {
    let Some(id) = context.command_id.as_deref() else {
        return Ok(None);
    };
    context
        .app
        .ledger
        .command_replay(&command_key(context, method, params, id), params)
        .map_err(KernelError::from)
}

pub fn record_telemetry(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    if let Some(answer) = shed(context, "ledger.record_telemetry", params, Value::Null)? {
        return Ok(answer);
    }
    write_with(
        Space::Diagnostic,
        context,
        "ledger.record_telemetry",
        params,
        |ledger, tx, request: NewTelemetry| stored(&telemetry::record_in(ledger, tx, &request)?),
    )
}

pub fn write_span(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    if let Some(answer) = shed(context, "ledger.write_span", params, Value::Null)? {
        return Ok(answer);
    }
    write_with(
        Space::Diagnostic,
        context,
        "ledger.write_span",
        params,
        |ledger, tx, request: NewSpan| stored(&spans::write_in(ledger, tx, &request)?),
    )
}

pub fn save_turn_snapshot(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "ledger.save_turn_snapshot",
        params,
        |ledger, tx, request: NewSnapshot| {
            snapshots::save_in(ledger, tx, &request).and_then(|(record, repeated)| {
                Ok(json!({"snapshot": stored(&record)?, "created": !repeated}))
            })
        },
    )
}

pub fn save_handoff(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "ledger.save_handoff",
        params,
        |ledger, tx, request: NewHandoff| {
            handoffs::write_in(ledger, tx, &request).and_then(|(record, repeated)| {
                Ok(json!({"handoff": stored(&record)?, "created": !repeated}))
            })
        },
    )
}

/// `ledger.append_entry`: the entry, and its body in the blob store (plan Appendix A). The file is written first; the
/// row of the body, the entry and its reference to the body are one transaction. The body belongs to the project
/// that the request names, else to the project of the session, else to the reserved `home` project.
pub fn append_entry(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    const METHOD: &str = "ledger.append_entry";
    let request: NewEntry = decode(params)?;
    // A repeat needs no file, so it also works on a full disk.
    if let Some(answer) = replayed(context, METHOD, params)? {
        return Ok(answer);
    }
    let project = match &request.project_id {
        Some(named) => id_param(params, "project_id").map(|_| named.clone())?,
        None => sessions::get(&context.app.ledger, &request.session_id)
            .map_err(KernelError::from)?
            .project_id
            .unwrap_or_else(|| HOME_PROJECT.to_owned()),
    };
    let body = request.body.clone();
    let options = PutOptions {
        project: &project,
        retention: RetentionClass::Session,
        limit: u64::MAX,
    };
    context
        .app
        .store
        .blobs
        .put_with(Cursor::new(body.as_bytes()), &options, |blob| {
            write(context, METHOD, params, |ledger, tx, request: NewEntry| {
                let bytes = i64::try_from(blob.bytes)
                    .map_err(|_| LedgerError::Internal("a body has no such size".into()))?;
                let class = blob.retention.as_str();
                blobs::put_in(ledger, tx, &blob.sha256, &project, bytes, class)?;
                stored(&entries::append_in(ledger, tx, &request)?)
            })
        })
}
