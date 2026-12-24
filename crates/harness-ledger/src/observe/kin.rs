//! Whether a run asks for the same thing as an earlier one, or takes the same steps. The ledger compares the words and the calls itself and
//! says only which run was the first. The digests by which it compares live as long as one page is read and are never written down.

use super::steps;
use crate::error::Result;
use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::collections::btree_map::Entry;

/// How many earlier runs of a project are compared. Each of them is read once for a page.
const LOOKED_AT: u32 = 200;
/// Fewer steps are no way of working: everybody reads a file and runs the tests.
const FEWEST_STEPS: usize = 3;

type Words = [u8; 32];
/// The first run of each request, or of each way of working.
type Firsts = BTreeMap<Words, String>;

/// What the runs of one page are compared with: the runs before the page, and those of the page itself.
#[derive(Default)]
pub(super) struct Page {
    requests: BTreeMap<Option<String>, Firsts>,
    /// By project and number of steps.
    works: BTreeMap<(Option<String>, i64), Firsts>,
}

impl Page {
    /// The first run of the project that was asked for the same thing, which can be this one.
    pub(super) fn request(
        &mut self,
        connection: &Connection,
        project_id: Option<&str>,
        run_id: &str,
        goal: &str,
    ) -> Result<String> {
        let firsts = match self.requests.entry(project_id.map(str::to_owned)) {
            Entry::Occupied(known) => known.into_mut(),
            Entry::Vacant(new) => new.insert(stored_requests(connection, project_id)?),
        };
        let first = firsts
            .entry(words([goal.trim()]))
            .or_insert_with(|| run_id.to_owned());
        Ok(first.clone())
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
        let steps = i64::try_from(work.len()).unwrap_or(i64::MAX);
        let firsts = match self.works.entry((project_id.map(str::to_owned), steps)) {
            Entry::Occupied(known) => known.into_mut(),
            Entry::Vacant(new) => new.insert(stored_works(connection, project_id, steps)?),
        };
        let first = firsts
            .entry(words(work.iter().map(String::as_str)))
            .or_insert_with(|| run_id.to_owned());
        Ok(Some(first.clone()))
    }
}

fn stored_requests(connection: &Connection, project_id: Option<&str>) -> Result<Firsts> {
    let mut earlier = connection.prepare_cached(
        "SELECT request_of, CASE WHEN json_valid(contract_json) THEN contract_json ->> '$.goal' END
         FROM observed_runs o JOIN runs r USING (run_id)
         WHERE o.project_id IS ?1 AND o.request_of IS NOT NULL ORDER BY o.seq DESC LIMIT ?2",
    )?;
    let mut rows = earlier.query(params![project_id, LOOKED_AT])?;
    let mut firsts = Firsts::new();
    while let Some(row) = rows.next()? {
        if let Some(goal) = row.get::<_, Option<String>>(1)? {
            firsts.entry(words([goal.trim()])).or_insert(row.get(0)?);
        }
    }
    Ok(firsts)
}

fn stored_works(connection: &Connection, project_id: Option<&str>, steps: i64) -> Result<Firsts> {
    let mut earlier = connection.prepare_cached(
        "SELECT run_id FROM observed_runs WHERE project_id IS ?1 AND work_steps = ?2 AND work_of = run_id
         ORDER BY seq DESC LIMIT ?3",
    )?;
    let runs: Vec<String> = earlier
        .query_map(params![project_id, steps, LOOKED_AT], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut firsts = Firsts::new();
    for run_id in runs {
        let work = steps::of(connection, &run_id)?.work;
        firsts
            .entry(words(work.iter().map(String::as_str)))
            .or_insert(run_id);
    }
    Ok(firsts)
}

/// Each part with its length, so that no two lists of parts give the same bytes.
fn words<'a>(parts: impl IntoIterator<Item = &'a str>) -> Words {
    let mut digest = Sha256::new();
    for part in parts {
        digest.update(part.len().to_le_bytes());
        digest.update(part.as_bytes());
    }
    digest.finalize().into()
}
