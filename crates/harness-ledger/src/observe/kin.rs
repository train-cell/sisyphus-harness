//! Whether a run asks for the same thing as an earlier one, or takes the same steps. The ledger compares the words and the calls itself and
//! says only which run was the first. The digests by which it compares live as long as one page is read and are never written down.

use super::{steps, stored};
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
pub(super) struct Page {
    /// So many events of earlier runs may still be read.
    left: i64,
    requests: BTreeMap<Option<String>, Firsts>,
    /// By project and number of steps.
    works: BTreeMap<(Option<String>, i64), Firsts>,
}

impl Page {
    pub(super) const fn new(left: i64) -> Self {
        Self {
            left,
            requests: BTreeMap::new(),
            works: BTreeMap::new(),
        }
    }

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
            Entry::Vacant(new) => {
                new.insert(stored_works(connection, project_id, steps, &mut self.left)?)
            }
        };
        let first = firsts
            .entry(words(work.iter().map(String::as_str)))
            .or_insert_with(|| run_id.to_owned());
        Ok(Some(first.clone()))
    }
}

fn stored_requests(connection: &Connection, project_id: Option<&str>) -> Result<Firsts> {
    let mut earlier = connection.prepare_cached(
        "SELECT request_of, CASE WHEN json_valid(contract_json)
                                 THEN CASE json_type(contract_json, '$.goal') WHEN 'text' THEN contract_json ->> '$.goal' END END
         FROM observed_runs o JOIN runs r USING (run_id)
         WHERE o.project_id IS ?1 AND o.request_of IS NOT NULL ORDER BY o.seq DESC LIMIT ?2",
    )?;
    let mut rows = earlier.query(params![project_id, LOOKED_AT])?;
    let mut firsts = Firsts::new();
    while let Some(row) = rows.next()? {
        if let Some((first, goal)) = stored::text(row, 0).zip(stored::text(row, 1)) {
            firsts.entry(words([goal.trim()])).or_insert(first);
        }
    }
    Ok(firsts)
}

/// The newest ones first, as far as the events that may still be read go. A run with more than those is passed over.
fn stored_works(
    connection: &Connection,
    project_id: Option<&str>,
    steps: i64,
    left: &mut i64,
) -> Result<Firsts> {
    let mut firsts = Firsts::new();
    if *left <= 0 {
        return Ok(firsts);
    }
    let mut earlier = connection.prepare_cached(
        "SELECT o.run_id, (SELECT max(run_seq) FROM stream_events WHERE run_id = o.run_id) FROM observed_runs o
         WHERE o.project_id IS ?1 AND o.work_steps = ?2 AND o.work_of = o.run_id ORDER BY o.seq DESC LIMIT ?3",
    )?;
    let runs: Vec<(String, Option<i64>)> = earlier
        .query_map(params![project_id, steps, LOOKED_AT], |row| {
            Ok((row.get(0)?, stored::number(row, 1)))
        })?
        .collect::<rusqlite::Result<_>>()?;
    for (run_id, events) in runs {
        let Some(rest) = events
            .map(|events| *left - events)
            .filter(|rest| *rest >= 0)
        else {
            continue;
        };
        *left = rest;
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
