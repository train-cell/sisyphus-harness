//! Whether a run asks for the same thing as an earlier one, or takes the same steps. The ledger compares the words and the calls itself and
//! says only which run was the first.

use super::steps;
use crate::error::Result;
use rusqlite::{Connection, params};

/// How many earlier runs of a project are compared. Each comparison reads what a run was asked for.
const LOOKED_AT: u32 = 200;
/// Fewer steps are no way of working: everybody reads a file and runs the tests.
const FEWEST_STEPS: usize = 3;

struct Seen {
    project_id: Option<String>,
    goal: String,
    request_of: String,
    work: Vec<String>,
    work_of: Option<String>,
}

/// The runs of the page that is being read. They are not in the table yet.
#[derive(Default)]
pub(super) struct Page {
    seen: Vec<Seen>,
}

impl Page {
    /// The first run of the project that was asked for the same thing, or `None` when this is the first one.
    pub(super) fn same_request(
        &mut self,
        connection: &Connection,
        project_id: Option<&str>,
        run_id: &str,
        goal: &str,
    ) -> Result<Option<String>> {
        let goal = goal.trim();
        let here = self
            .seen
            .iter()
            .find(|seen| seen.project_id.as_deref() == project_id && seen.goal == goal)
            .map(|seen| seen.request_of.clone());
        let found = match here {
            Some(first) => Some(first),
            None => stored_request(connection, project_id, goal)?,
        };
        self.seen.push(Seen {
            project_id: project_id.map(str::to_owned),
            goal: goal.to_owned(),
            request_of: found.clone().unwrap_or_else(|| run_id.to_owned()),
            work: Vec::new(),
            work_of: None,
        });
        Ok(found)
    }

    /// The first run of the project that took the same steps, which can be this one. `None` when it took too few.
    pub(super) fn same_work(
        &mut self,
        connection: &Connection,
        project_id: Option<&str>,
        run_id: &str,
        work: &[String],
    ) -> Result<Option<String>> {
        if work.len() < FEWEST_STEPS {
            return Ok(None);
        }
        let here = self
            .seen
            .iter()
            .find(|seen| seen.project_id.as_deref() == project_id && seen.work == work)
            .and_then(|seen| seen.work_of.clone());
        let first = match here {
            Some(first) => first,
            None => stored_work(connection, project_id, work)?.unwrap_or_else(|| run_id.to_owned()),
        };
        if let Some(seen) = self.seen.last_mut() {
            seen.work = work.to_vec();
            seen.work_of = Some(first.clone());
        }
        Ok(Some(first))
    }
}

fn stored_request(
    connection: &Connection,
    project_id: Option<&str>,
    goal: &str,
) -> Result<Option<String>> {
    let mut earlier = connection.prepare_cached(
        "SELECT request_of, contract_json ->> '$.goal' FROM observed_runs o JOIN runs r USING (run_id)
         WHERE o.project_id IS ?1 ORDER BY o.seq DESC LIMIT ?2",
    )?;
    let mut rows = earlier.query(params![project_id, LOOKED_AT])?;
    while let Some(row) = rows.next()? {
        let other: String = row.get(1)?;
        if other.trim() == goal {
            return Ok(Some(row.get(0)?));
        }
    }
    Ok(None)
}

fn stored_work(
    connection: &Connection,
    project_id: Option<&str>,
    work: &[String],
) -> Result<Option<String>> {
    let mut earlier = connection.prepare_cached(
        "SELECT run_id FROM observed_runs WHERE project_id IS ?1 AND work_steps = ?2 AND work_of = run_id
         ORDER BY seq DESC LIMIT ?3",
    )?;
    let steps = i64::try_from(work.len()).unwrap_or(i64::MAX);
    let first: Vec<String> = earlier
        .query_map(params![project_id, steps, LOOKED_AT], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for run_id in first {
        if steps::of(connection, &run_id)?.work == work {
            return Ok(Some(run_id));
        }
    }
    Ok(None)
}
