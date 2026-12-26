//! Jobs: commands that outlive the turn that began them (plan §7.6 "Background jobs"). The row says what became of a job, where its
//! output is, and that its end was told once: the message for the session is written in the transaction that ends the row.

use crate::blobs;
use crate::codec::{from_stored, text_of};
use crate::error::{LedgerError, Result};
use crate::fault;
use crate::ledger::{Ledger, Space};
use crate::outbox;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobState {
    Running,
    Ended,
    /// The kernel ended before the job did, and the job with it.
    Lost,
}

/// How a job ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JobEnd {
    /// `exited`, `signal`, `deadline`, `output_limit` or `stopped`.
    pub end: String,
    pub code: Option<i64>,
    pub duration_ms: i64,
}

/// A part of the output, in the store.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogPiece {
    pub sha256: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JobRecord {
    pub job_id: String,
    pub run_id: String,
    pub session_id: String,
    pub project_id: String,
    /// The command as a person reads it.
    pub title: String,
    pub state: JobState,
    pub end: Option<JobEnd>,
    pub log: Vec<LogPiece>,
    pub effect_id: String,
    pub started_at: String,
    pub ended_at: Option<String>,
}

/// A job that is about to start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewJob {
    pub job_id: String,
    pub run_id: String,
    pub project_id: String,
    pub title: String,
    pub effect_id: String,
}

/// Writes the job down before its command starts, for the session of its run.
pub fn start(ledger: &Ledger, job: &NewJob) -> Result<JobRecord> {
    ledger.write(|tx| {
        let begun = tx.execute(
            "INSERT INTO jobs (job_id, run_id, session_id, project_id, title, state, effect_id, started_at)
             SELECT ?1, run_id, session_id, ?3, ?4, 'running', ?5, ?6 FROM runs WHERE run_id = ?2",
            params![job.job_id, job.run_id, job.project_id, job.title, job.effect_id, ledger.now()],
        )?;
        if begun == 0 {
            return Err(LedgerError::NotFound(format!("run {}", job.run_id)));
        }
        load(tx, &job.job_id)
    })
}

pub fn get(ledger: &Ledger, job_id: &str) -> Result<JobRecord> {
    ledger.read(|connection| load(connection, job_id))
}

/// Jobs, the newest first: those of a session (`None`: of every session) and those of a project (`None`: of every project). The
/// limit counts only the jobs that are asked for, so a page of one project is full up to its limit.
pub fn list(
    ledger: &Ledger,
    session_id: Option<&str>,
    project_id: Option<&str>,
    limit: u32,
) -> Result<Vec<JobRecord>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT job_id FROM jobs
             WHERE (?1 IS NULL OR session_id = ?1) AND (?2 IS NULL OR project_id = ?2)
             ORDER BY rowid DESC LIMIT ?3",
        )?;
        let ids: Vec<String> = statement
            .query_map(params![session_id, project_id, limit], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        ids.iter().map(|id| load(connection, id)).collect()
    })
}

/// Forgets a job whose command never began. There is nothing to tell about it.
pub fn drop_unstarted(ledger: &Ledger, job_id: &str) -> Result<()> {
    ledger.write(|tx| {
        tx.execute(
            "DELETE FROM jobs WHERE job_id = ?1 AND state = 'running'",
            [job_id],
        )?;
        Ok(())
    })
}

/// Says where the output of a running job is now. What it named before and does not name any more may go.
pub fn keep_log(ledger: &Ledger, job_id: &str, log: &[LogPiece]) -> Result<()> {
    ledger.write(|tx| log_in(tx, job_id, log))
}

fn log_in(tx: &Transaction<'_>, job_id: &str, log: &[LogPiece]) -> Result<()> {
    let changed = tx.execute(
        "UPDATE jobs SET log_json = ?2 WHERE job_id = ?1 AND state = 'running'",
        params![job_id, json!(log).to_string()],
    )?;
    if changed == 0 {
        return Err(LedgerError::NotFound(format!("running job {job_id}")));
    }
    blobs::forget(tx, "evidence", job_id)?;
    let digests = log.iter().map(|piece| piece.sha256.as_str());
    blobs::refer(tx, "evidence", job_id, digests)
}

/// The job has ended. The message for its session is written in the same step, so its end is told exactly once. It may use the reserve
/// on low disk: a job whose end is not written down would look as if it still ran.
pub fn end(
    ledger: &Ledger,
    job_id: &str,
    end: &JobEnd,
    log: &[LogPiece],
    tail: &str,
) -> Result<()> {
    ledger.write_with(Space::Reserve, |tx| {
        log_in(tx, job_id, log)?;
        close_in(ledger, tx, job_id, Some(end), tail)
    })
}

/// The job is over, and nobody saw how it ended.
pub fn lose(ledger: &Ledger, job_id: &str, tail: &str) -> Result<()> {
    ledger.write_with(Space::Reserve, |tx| {
        close_in(ledger, tx, job_id, None, tail)
    })
}

/// Called before the kernel serves: a job that is still open here ended with the kernel that ran it (`harness_trust::sandbox::warden`
/// sees to that). Nobody knows how far it came, and that is what its session is told. Gives how many there were.
pub fn lose_open(ledger: &Ledger) -> Result<usize> {
    let open: Vec<String> = ledger.read(|connection| {
        let mut statement =
            connection.prepare("SELECT job_id FROM jobs WHERE state = 'running' ORDER BY rowid")?;
        let ids = statement.query_map([], |row| row.get(0))?;
        Ok(ids.collect::<rusqlite::Result<_>>()?)
    })?;
    if open.is_empty() {
        return Ok(0);
    }
    ledger.write_with(Space::Reserve, |tx| {
        for job_id in &open {
            close_in(ledger, tx, job_id, None, "")?;
        }
        Ok(open.len())
    })
}

fn close_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    job_id: &str,
    end: Option<&JobEnd>,
    tail: &str,
) -> Result<()> {
    let state = if end.is_some() {
        JobState::Ended
    } else {
        JobState::Lost
    };
    let now = ledger.now();
    let changed = tx.execute(
        "UPDATE jobs SET state = ?2, end_json = ?3, ended_at = ?4 WHERE job_id = ?1 AND state = 'running'",
        params![job_id, text_of(&state)?, end.map(|end| json!(end).to_string()), now],
    )?;
    if changed == 0 {
        // The job has ended already. Its first end is the one that its session is told, and nothing more is written.
        return Ok(());
    }
    let job = load(tx, job_id)?;
    let payload = json!({
        "kind": "job",
        "job_id": job.job_id,
        "run_id": job.run_id,
        "title": job.title,
        "end": end.map_or("lost", |end| end.end.as_str()),
        "code": end.and_then(|end| end.code),
        "duration_ms": end.map(|end| end.duration_ms),
        "log_bytes": job.log.iter().map(|piece| piece.bytes).sum::<u64>(),
        "tail": tail,
    });
    fault::point("ledger.job.before_message");
    let target = outbox::session_target(&job.session_id);
    outbox::enqueue_in(
        ledger,
        tx,
        &target,
        &format!("job/{job_id}"),
        &payload,
        &now,
    )?;
    Ok(())
}

fn load(connection: &Connection, job_id: &str) -> Result<JobRecord> {
    let row = connection
        .query_row(
            "SELECT job_id, run_id, session_id, project_id, title, state, end_json, log_json, effect_id, started_at, ended_at
             FROM jobs WHERE job_id = ?1",
            [job_id],
            |row| {
                let (state, end, log): (String, Option<String>, String) =
                    (row.get(5)?, row.get(6)?, row.get(7)?);
                let record = JobRecord {
                    job_id: row.get(0)?,
                    run_id: row.get(1)?,
                    session_id: row.get(2)?,
                    project_id: row.get(3)?,
                    title: row.get(4)?,
                    state: JobState::Running,
                    end: None,
                    log: Vec::new(),
                    effect_id: row.get(8)?,
                    started_at: row.get(9)?,
                    ended_at: row.get(10)?,
                };
                Ok((record, state, end, log))
            },
        )
        .optional()?;
    let (record, state, end, log) =
        row.ok_or_else(|| LedgerError::NotFound(format!("job {job_id}")))?;
    Ok(JobRecord {
        state: crate::codec::enum_of(&state)?,
        end: end.as_deref().map(from_stored).transpose()?,
        log: from_stored(&log)?,
        ..record
    })
}
