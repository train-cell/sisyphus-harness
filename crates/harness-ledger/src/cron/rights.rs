//! What the run of a job may do (plan §13, H9). The scheduler names the run after the execution, so a run finds the row of its job again, and
//! whoever judges what it wants asks here and never the worker.

use super::rows::load_job;
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::runs::{is_real_work, origins_in};
use harness_protocol::contracts_generated::organ_generated::PermissionGrant;
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use rusqlite::{Connection, OptionalExtension};

/// The name of the run of an execution is this and the ID of the execution.
const RUN: &str = "run-";

/// The execution of which this is the run: its job and its status. A run that has another name, as every run of a person, has none.
fn execution_of(connection: &Connection, run_id: &str) -> Result<Option<(String, String)>> {
    let Some(exec_id) = run_id.strip_prefix(RUN) else {
        return Ok(None);
    };
    let sql = "SELECT job_id, status FROM cron_executions WHERE exec_id = ?1";
    let found = connection.query_row(sql, [exec_id], |row| Ok((row.get(0)?, row.get(1)?)));
    Ok(found.optional()?)
}

/// Refuses the run of an execution that is over. The worker of a scheduler that is gone may come late, and nobody would look after its run.
pub(crate) fn check_begins(connection: &Connection, run_id: &str) -> Result<()> {
    match execution_of(connection, run_id)? {
        Some((_, status)) if status != "running" => Err(LedgerError::InvalidTransition {
            from: status,
            to: "running".into(),
        }),
        _ => Ok(()),
    }
}

/// The permissions in the row of each job for which this run works: its own, and those of the runs above it, because whoever helps a job has no
/// more rights than the job. Empty for a run of a person. A row that cannot be read refuses the question, and with it whatever was asked for.
///
/// A run of the calendar whose line has no execution is held to a row without a permission: its name should have led to a job, and a wrong name
/// takes no limit away. What tries something is no such run, whatever its session is for.
pub fn permissions_above(ledger: &Ledger, run_id: &str) -> Result<Vec<Vec<PermissionGrant>>> {
    ledger.read(|connection| {
        let mut found: Vec<Vec<PermissionGrant>> = Vec::new();
        let asked = run_id;
        let mut next = Some(run_id.to_owned());
        while let Some(run_id) = next {
            if let Some((job_id, _)) = execution_of(connection, &run_id)? {
                let job = load_job(connection, &job_id)?;
                found.push(serde_json::from_value(job.permissions).map_err(|error| {
                    LedgerError::Corrupt(format!("the permissions of job {job_id}: {error}"))
                })?);
            }
            next = connection.query_row(
                "SELECT parent_run_id FROM runs WHERE run_id = ?1",
                [&run_id],
                |row| row.get(0),
            )?;
        }
        if found.is_empty() {
            let origins = origins_in(connection, asked)?;
            if origins.contains(&OriginId::CronRun) && is_real_work(&origins) {
                found.push(Vec::new());
            }
        }
        Ok(found)
    })
}
