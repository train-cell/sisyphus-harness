//! Runs: submit, read, lease, resume and the receipt (decision 0002, "Durable changes" and plan H1).
//!
//! Each function here is one transaction. `transitions` holds the state table, `finish` the moves to a
//! state that the receipt ends, `events` the run events with their state changes and effects, `lost` a run without its
//! worker.

mod below;
mod commands;
mod events;
mod finish;
mod folder;
mod list;
mod lost;
mod message;
mod origins;
mod places;
mod transitions;

pub use crate::stream::{Feed, feed};
pub use below::{ABOVE_ENDED, WRITE_TAKEN, Workplace, below, check_no_wider, of_task};
pub use commands::{Answer, CommandKey};
pub use events::{
    EventDraft, EventReceipt, RunEventRequest, append_event, append_event_with, events_after,
    replayed_event,
};
pub use finish::{CancelRun, FinishRun, TransitionRun, cancel, finish, finish_with, transition};
pub use folder::{Folder, folder_of, folders_of_projects, open_folders};
pub use list::{MAX_RUNS, RunPage, RunQuery, RunSummary, list, page, plan as list_plan};
pub use lost::{
    CLOSED_BY_RECONCILE, CRASHED, WORKER_LOST, Worker, abandon_ended, close, has_worker, take_over,
};
pub use message::{EventMessage, RunEntry};
pub use origins::{
    foreground, is_for_a_person, is_led_by_a_person, is_real_work, origins, origins_in, working,
};
pub use transitions::{ALL_STATES, allowed, is_terminal};

pub(crate) use below::check_waits;
pub(crate) use commands::{fresh, lookup, request_digest, store};
pub(crate) use events::{insert_event, insert_state_event};
pub(crate) use finish::open_effects;

use crate::clock::utc_input;
use crate::codec::{canonical, enum_of, from_stored, text_of, to_json};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use harness_protocol::contracts_generated::run_generated::{ResultReceipt, RunState, TaskContract};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use harness_protocol::decode::decode;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

/// The reserved project of a session that belongs to no project (decision 0002, "No project").
pub const HOME_PROJECT: &str = "home";

/// A run as the ledger stores it. Its receipt is present only once it has ended.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RunRecord {
    /// The run.
    pub run_id: String,
    /// The session that the run belongs to.
    pub session_id: String,
    /// The run that this one forks or retries, when there is one.
    pub parent_run_id: Option<String>,
    /// The project the run works on.
    pub project_id: Option<String>,
    /// The git commit the run started from, when the project is a repository.
    pub base_revision: Option<String>,
    /// The task contract, as it was submitted.
    pub contract: TaskContract,
    /// The revision of the contract.
    pub contract_revision: i64,
    /// The current state.
    pub state: RunState,
    /// Why the run is in this state, in the form of a state reason.
    pub state_reason: Option<String>,
    /// The last run sequence number that was committed.
    pub last_seq: i64,
    /// The lease epoch. A write with an older epoch is refused.
    pub lease_epoch: i64,
    /// The deadline, in UTC, when the contract has one.
    pub deadline_utc: Option<String>,
    /// The receipt, written once when the run ends.
    pub receipt: Option<ResultReceipt>,
    /// When the run was submitted.
    pub created_at: String,
    /// When the run last changed.
    pub updated_at: String,
}

/// A request to submit a run. The contract carries the run and session IDs.
#[derive(Debug, Clone)]
pub struct SubmitRun {
    /// Who submits the run, and the ID of the command.
    pub key: CommandKey,
    /// The task contract. Its run ID is the ID of the new run.
    pub contract: TaskContract,
    /// The run that this one forks or retries, when there is one.
    pub parent_run_id: Option<String>,
}

/// Creates a run that comes from what its parent or its session comes from. See [`submit_from`].
pub fn submit(ledger: &Ledger, request: SubmitRun) -> Result<Answer<RunRecord>> {
    submit_from(ledger, request, None)
}

/// Creates a run whose folder nobody has looked at, so no tool works for it. See [`submit_in`].
pub fn submit_from(
    ledger: &Ledger,
    request: SubmitRun,
    origin: Option<OriginId>,
) -> Result<Answer<RunRecord>> {
    submit_in(ledger, request, origin, None)
}

/// Creates a run in state `accepted`, for the folder that its project is in now. The key, the run and its origin are stored in one
/// transaction, so a repeated submit with the same content returns the first receipt and never creates a second run.
pub fn submit_in(
    ledger: &Ledger,
    request: SubmitRun,
    origin: Option<OriginId>,
    workplace: Option<&Workplace<'_>>,
) -> Result<Answer<RunRecord>> {
    let contract_value = to_json(&request.contract)?;
    decode::<TaskContract>(&contract_value)?;
    let run_id = request.contract.run_id.0.clone();
    let mut said = serde_json::json!({
        "kind": "submit",
        "contract": contract_value,
        "parent_run_id": request.parent_run_id,
    });
    if let Some(origin) = origin {
        said["origin_id"] = to_json(&origin)?;
    }
    let digest = request_digest(&said);
    // A replay only reads its stored receipt, so it works on low disk too.
    if let Some(stored) =
        ledger.read(|connection| lookup(connection, &request.key, "run.submit", &digest))?
    {
        return Ok(stored);
    }
    let deadline_utc = request
        .contract
        .deadline_utc
        .as_ref()
        .map(|time| utc_input("/contract/deadline_utc", &time.0))
        .transpose()?;
    let now = ledger.now();
    ledger.write(|tx| {
        if let Some(stored) = lookup(tx, &request.key, "run.submit", &digest)? {
            return Ok(stored);
        }
        let taken = exists(tx, "runs", "run_id", &run_id)?;
        if taken {
            return Err(LedgerError::CommandConflict);
        }
        crate::cron::check_begins(tx, &run_id)?;
        check_session(tx, &request.contract)?;
        let takes_over = match &request.parent_run_id {
            Some(parent) => below::check(tx, &request.contract, workplace, parent)?,
            None => false,
        };
        let project_id = request.contract.project.project_id.0.clone();
        let base_revision = request.contract.base_revision.clone();
        tx.execute(
            "INSERT INTO runs (run_id, session_id, parent_run_id, project_id, base_revision, contract_json,
                               contract_revision, state, state_reason, last_seq, lease_epoch, deadline_utc,
                               receipt_json, created_at, updated_at, takes_over)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'accepted', NULL, 0, 0, ?8, NULL, ?9, ?9, ?10)",
            params![
                run_id,
                request.contract.session_id.0,
                request.parent_run_id,
                project_id,
                base_revision,
                canonical(&contract_value),
                request.contract.contract_revision,
                deadline_utc,
                now,
                takes_over,
            ],
        )?;
        if let Some(place) = workplace {
            folder::keep(tx, &run_id, place.folder)?;
        }
        origins::insert(tx, &run_id, request.parent_run_id.as_deref(), origin)?;
        crate::blobs::refer_in(tx, "run", &run_id, [&contract_value])?;
        let record = load(tx, &run_id)?;
        store(tx, &request.key, "run.submit", &digest, &record, &now)?;
        Ok(fresh(record))
    })
}

/// The messages of a run go into its session, so the session must be one of the same project. A session of another project is
/// as unknown to the caller as one that does not exist.
fn check_session(tx: &Transaction<'_>, contract: &TaskContract) -> Result<()> {
    let session = &contract.session_id.0;
    let found: Option<Option<String>> = tx
        .query_row(
            "SELECT project_id FROM sessions WHERE session_id = ?1",
            [session],
            |row| row.get(0),
        )
        .optional()?;
    match found {
        Some(project)
            if project.as_deref().unwrap_or(HOME_PROJECT) == contract.project.project_id.0 =>
        {
            Ok(())
        }
        _ => Err(LedgerError::NotFound(format!("session {session}"))),
    }
}

/// Reads one run.
pub fn get(ledger: &Ledger, run_id: &str) -> Result<RunRecord> {
    ledger.read(|connection| load(connection, run_id))
}

/// The receipt of a run that has ended. `None` while the run is still open.
pub fn receipt(ledger: &Ledger, run_id: &str) -> Result<Option<ResultReceipt>> {
    Ok(get(ledger, run_id)?.receipt)
}

/// Gives a worker the lease of a run. The epoch grows, so the earlier worker can no longer write.
pub fn take_lease(ledger: &Ledger, run_id: &str) -> Result<RunRecord> {
    let now = ledger.now();
    ledger.write(|tx| {
        let record = load(tx, run_id)?;
        if is_terminal(record.state) {
            return Err(LedgerError::InvalidTransition {
                from: text_of(&record.state)?,
                to: "leased".into(),
            });
        }
        tx.execute(
            "UPDATE runs SET lease_epoch = lease_epoch + 1, updated_at = ?2 WHERE run_id = ?1",
            params![run_id, now],
        )?;
        crate::budget::abandon_reservations(tx, Some(run_id))?;
        load(tx, run_id)
    })
}

/// Makes a waiting run runnable again and gives it to a new worker: it moves to `queued`. A worker that waits still holds its
/// run, so `worker` is asked, as for `take_over`. What was on its way when the run waited becomes `unknown`, and the new worker
/// looks at it first. A run that waits for reconciliation can resume only when none of its effects is still open.
pub fn resume<W: Into<Worker>>(
    ledger: &Ledger,
    key: &CommandKey,
    run_id: &str,
    worker: impl FnOnce(&RunRecord) -> W,
) -> Result<Answer<RunRecord>> {
    let digest = request_digest(&serde_json::json!({"kind": "resume", "run_id": run_id}));
    ledger.write(|tx| {
        if let Some(stored) = lookup(tx, key, "run.resume", &digest)? {
            return Ok(stored);
        }
        let record = load(tx, run_id)?;
        let resumable = matches!(
            record.state,
            RunState::WaitingInput
                | RunState::WaitingApproval
                | RunState::Paused
                | RunState::Reconciling
        );
        if !resumable {
            return Err(LedgerError::InvalidTransition {
                from: text_of(&record.state)?,
                to: "queued".into(),
            });
        }
        if record.state == RunState::Reconciling && finish::open_effects(tx, run_id)? > 0 {
            return Err(LedgerError::ReconcileRequired(format!(
                "run {run_id} still has effects that are not reconciled"
            )));
        }
        let running = worker(&record).into().running()?;
        let now = ledger.now();
        lost::abandon_effects(tx, run_id, &running, &now)?;
        let (state, reason) = if finish::open_effects(tx, run_id)? > 0 {
            (RunState::Reconciling, Some(WORKER_LOST))
        } else {
            (RunState::Queued, None)
        };
        // A resume is a new lease epoch: the worker that held the run before is stale from now on.
        tx.execute(
            "UPDATE runs SET state = ?2, state_reason = ?3, lease_epoch = lease_epoch + 1, updated_at = ?4
             WHERE run_id = ?1",
            params![run_id, text_of(&state)?, reason, now],
        )?;
        crate::budget::abandon_reservations(tx, Some(run_id))?;
        events::insert_state_event(tx, run_id, Some(&key.command_id), &now)?;
        let updated = load(tx, run_id)?;
        store(tx, key, "run.resume", &digest, &updated, &now)?;
        Ok(fresh(updated))
    })
}

/// Reads a run inside a transaction or on a connection.
pub(crate) fn load(connection: &Connection, run_id: &str) -> Result<RunRecord> {
    type Row = (
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
        i64,
        String,
        Option<String>,
        i64,
        i64,
        Option<String>,
        Option<String>,
        String,
        String,
    );
    let row: Option<Row> = connection
        .query_row(
            "SELECT session_id, parent_run_id, project_id, base_revision, contract_json, contract_revision,
                    state, state_reason, last_seq, lease_epoch, deadline_utc, receipt_json, created_at, updated_at
             FROM runs WHERE run_id = ?1",
            [run_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                    row.get(9)?,
                    row.get(10)?,
                    row.get(11)?,
                    row.get(12)?,
                    row.get(13)?,
                ))
            },
        )
        .optional()?;
    let (
        session_id,
        parent_run_id,
        project_id,
        base_revision,
        contract_json,
        contract_revision,
        state,
        state_reason,
        last_seq,
        lease_epoch,
        deadline_utc,
        receipt_json,
        created_at,
        updated_at,
    ) = row.ok_or_else(|| LedgerError::NotFound(format!("run {run_id}")))?;
    let contract_value = crate::codec::parse_stored(&contract_json)?;
    let contract: TaskContract = decode(&contract_value)
        .map_err(|error| LedgerError::Corrupt(format!("stored contract: {error}")))?;
    let receipt = receipt_json
        .map(|text| from_stored::<ResultReceipt>(&text))
        .transpose()?;
    Ok(RunRecord {
        run_id: run_id.to_owned(),
        session_id,
        parent_run_id,
        project_id,
        base_revision,
        contract,
        contract_revision,
        state: enum_of(&state)?,
        state_reason,
        last_seq,
        lease_epoch,
        deadline_utc,
        receipt,
        created_at,
        updated_at,
    })
}

/// True when a row with this key exists in the table.
/// Whether a row with `value` in `column` exists. The table and column are constant names in the code, so they
/// are typed as `'static`; the value only ever reaches the statement as a parameter.
pub(crate) fn exists(
    transaction: &Transaction<'_>,
    table: &'static str,
    column: &'static str,
    value: &str,
) -> Result<bool> {
    let count: i64 = transaction.query_row(
        &format!("SELECT count(*) FROM {table} WHERE {column} = ?1"),
        [value],
        |row| row.get(0),
    )?;
    Ok(count > 0)
}
