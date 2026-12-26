//! `jobs.*` (plan §7.6 "Background jobs"): starts a command that goes on when the turn is over, and lists, reads and stops it.
//!
//! A job goes through the same rules, approval and sandbox as `trust.run_sandboxed`, in the same order. The difference is who waits:
//! the answer comes when the command has started, and its end is told to the session as a message.

use super::guarded::at_once;
use super::run::to_value;
use super::trust::{command_line, value_of, wrong};
use super::trust_run::{self, RunAsk};
use super::{Context, command_key, decode, id_param, only_keys};
use crate::errors::KernelError;
use crate::fault;
use crate::jobs::{Jobs, follow, new_job};
use harness_ledger::commands::Begun;
use harness_ledger::effects;
use harness_ledger::jobs::{self, JobRecord};
use harness_ledger::{LedgerError, Space};
use harness_protocol::error::Code;
use harness_trust::sandbox::Stop;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fmt::Write as _;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

const METHOD: &str = "jobs.start";
/// The most bytes that one read gives back.
const MOST_BYTES: usize = 1 << 20;
/// The most jobs that one list gives back.
const MOST_LISTED: u32 = 200;

/// `jobs.start`: once for its command. The answer is the job as it is right after its start.
pub fn start(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let mut ask: RunAsk = decode(params)?;
    ask.command.background = true;
    let app = context.app;
    let Some(command_id) = context.command_id.as_deref() else {
        let text = "a job that starts has a command ID";
        return Err(wrong(Code::SchemaRequired, "/command_id", text));
    };
    let key = command_key(context, METHOD, params, command_id);
    let call = format!("{}/{}", key.principal, key.command_id);
    // Entered first: the job is in the list of commands until its end, so a stop of the run or of the kernel finds it.
    let entry = match app
        .guards
        .enter(&ask.command.run_id, ask.command.lease_epoch, &call)
    {
        // Both this call and the thread of the job keep it. A short job is over before its answer is written down, and until then nobody
        // else may take the open intent for one that was left behind.
        Ok(entry) => Arc::new(entry),
        // The job of the first call runs on, and its answer may be there already.
        Err(refused) => {
            return match app.ledger.command_replay(&key, params) {
                Ok(Some(answer)) => Ok(answer),
                // Nobody has to wait for the end of the job to hear this. It stays so.
                Err(last @ (LedgerError::CommandConflict | LedgerError::NeedsReview)) => {
                    Err(last.into())
                }
                Ok(None) | Err(_) => Err(refused),
            };
        }
    };
    // No other call with this key starts a job now, so an open intent is one whose outcome could not be written down.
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
    // Everything that can refuse the job comes first, and nothing waits meanwhile (as for a command).
    let only_a_look = Stop::default();
    only_a_look.now();
    trust_run::prepare(context, &ask, &entry, &only_a_look)?;
    let (ready, prepared) = trust_run::prepare(context, &ask, &entry, &entry.stop)?;
    // A job always writes down its effect: the job row names it, and its end is written against it.
    let job_id = format!("job-{:016x}", rand::random::<u64>());
    let place = Jobs::place(
        app,
        (&job_id, &ask.command.run_id, &ready.project),
        &entry.stop,
        &ready.redactor,
    )?;
    let before = effects::list_for_run(&app.ledger, &ask.command.run_id)?.len();
    let decision = json!({
        "run_id": ask.command.run_id,
        "effects": before,
        "changes": true,
    });
    if let Begun::Replayed(answer) =
        app.ledger
            .command_begin(Space::Normal, &key, params, &decision)?
    {
        return Ok(answer);
    }
    fault::point("kernel.job.after_intent");
    let effect_id = match trust_run::begin(context, &ask, &ready, &key, true, &entry.stop) {
        Ok(Some(effect_id)) => {
            entry.is_effect(&effect_id);
            effect_id
        }
        Ok(None) => {
            trust_run::leave(context, &key, false);
            return Err(KernelError::internal());
        }
        Err(error) => {
            trust_run::leave(context, &key, false);
            return Err(error);
        }
    };
    let lease_epoch = ask.command.lease_epoch;
    let title = command_line(&ask.command.request);
    let started = (|| -> Result<Value, KernelError> {
        fault::point("kernel.job.after_effect");
        effects::dispatch(&app.ledger, &effect_id, lease_epoch)?;
        fault::point("kernel.job.after_dispatch");
        let record = new_job(
            &job_id,
            &ask.command.run_id,
            &ready.project,
            &title,
            &effect_id,
        );
        jobs::start(&app.ledger, &record)?;
        fault::point("kernel.job.after_row");
        let (running, kept) = (Arc::clone(&place.job), Arc::clone(&entry));
        let spawned = thread::Builder::new()
            .name("job".to_owned())
            .spawn(move || follow(place, kept, prepared))
            .map_err(|_| KernelError::internal());
        let thread = match spawned {
            Ok(thread) => thread,
            Err(error) => {
                jobs::drop_unstarted(&app.ledger, &job_id)?;
                return Err(error);
            }
        };
        while !running.has_started() && !thread.is_finished() {
            thread::sleep(Duration::from_millis(2));
        }
        if !running.has_started() {
            jobs::drop_unstarted(&app.ledger, &job_id)?;
            return match thread.join() {
                Ok(Ok(())) => Err(KernelError::paused("the job was stopped before it began")),
                Ok(Err(error)) => Err(error),
                Err(_) => Err(KernelError::internal()),
            };
        }
        fault::point("kernel.job.after_start");
        // What the run is about to do has happened: the job runs. What becomes of it is written with the job.
        if let Err(error) = effects::confirm(&app.ledger, &effect_id, lease_epoch) {
            running.stop();
            return Err(error.into());
        }
        fault::point("kernel.job.after_confirm");
        value_of(&jobs::get(&app.ledger, &job_id)?)
    })();
    match started {
        Ok(answer) => {
            app.ledger.command_finish(&key, &answer)?;
            Ok(answer)
        }
        Err(error) => {
            trust_run::nobody_knows(app, &effect_id, lease_epoch);
            trust_run::leave(context, &key, true);
            Err(error)
        }
    }
}

/// A job that the caller may see. One of another project is as if it was not there.
fn find(context: &Context<'_>, job_id: &str) -> Result<JobRecord, KernelError> {
    let job = jobs::get(&context.app.ledger, job_id)?;
    if context.check_project_claim(&job.project_id).is_err() {
        return Err(LedgerError::NotFound(format!("job {job_id}")).into());
    }
    Ok(job)
}

#[derive(Debug, Serialize, Deserialize)]
struct JobQuery {
    #[serde(default)]
    session_id: Option<String>,
    limit: u32,
}

/// `jobs.list`: the jobs of a session or of all sessions, the newest first, also those that have ended.
pub fn list(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let query: JobQuery = decode(params)?;
    // The project that the caller claims is taken in the ledger, so that the limit counts only the jobs of that project.
    let all = jobs::list(
        &context.app.ledger,
        query.session_id.as_deref(),
        context.caller.project_id.as_deref(),
        query.limit.clamp(1, MOST_LISTED),
    )?;
    value_of(&all)
}

#[derive(Debug, Serialize, Deserialize)]
struct JobRead {
    job_id: String,
    /// The first byte. Without it the answer has the last bytes.
    #[serde(default)]
    offset: Option<usize>,
    limit: usize,
}

/// `jobs.read`: a part of the output, while the job runs and afterwards. The bytes come as hex text.
pub fn read(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let query: JobRead = decode(params)?;
    let limit = query.limit.clamp(1, MOST_BYTES);
    // Asked in this order: a job leaves the list only after its row and its last output are written.
    let running = context.app.jobs.get(&query.job_id);
    let job = find(context, &query.job_id)?;
    let part = |total: usize| {
        let from = query
            .offset
            .unwrap_or(total.saturating_sub(limit))
            .min(total);
        from..total.min(from + limit)
    };
    let (total, range, bytes) = match running {
        Some(running) => running.show(|clean| {
            let range = part(clean.len());
            (clean.len(), range.clone(), clean[range].to_vec())
        }),
        None => {
            let total: usize = job
                .log
                .iter()
                .map(|piece| usize::try_from(piece.bytes).unwrap_or(0))
                .sum();
            let range = part(total);
            (total, range.clone(), stored(context, &job, range)?)
        }
    };
    let mut data = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        // intentionally ignored: writing to a String cannot fail.
        let _ = write!(data, "{byte:02x}");
    }
    Ok(json!({
        "job": to_value(&job)?,
        "offset": range.start,
        "total": total,
        "data_hex": data,
    }))
}

/// A part of the output of a job that has ended, read from the store.
fn stored(
    context: &Context<'_>,
    job: &JobRecord,
    range: std::ops::Range<usize>,
) -> Result<Vec<u8>, KernelError> {
    let mut found = Vec::new();
    let mut begin = 0;
    for piece in &job.log {
        let end = begin + usize::try_from(piece.bytes).unwrap_or(0);
        let (from, to) = (range.start.max(begin), range.end.min(end));
        if from < to {
            let blobs = &context.app.store.blobs;
            let (from, length) = ((from - begin) as u64, (to - from) as u64);
            found.extend(
                blobs
                    .read_range(&piece.sha256, &job.project_id, from, length)?
                    .bytes,
            );
        }
        begin = end;
    }
    Ok(found)
}

/// `jobs.stop`: asks one job to end through its sandbox. Its end is told as every other one.
pub fn stop(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["job_id"])?;
    let job_id = id_param(params, "job_id")?;
    find(context, job_id)?;
    at_once(context, "jobs.stop", params, || {
        let running = context.app.jobs.get(job_id);
        if let Some(job) = &running {
            job.stop();
        }
        Ok(json!({"job_id": job_id, "stopped": running.is_some()}))
    })
}
