//! What became of tasks on each model, counted from what the ledger knows about each run.
//!
//! A person waits for this before a task begins, so a run is not read as a whole: only the members that count are taken out of it.

use super::charged::charged;
use super::wall_ms;
use crate::error::Result;
use crate::ledger::Ledger;
use crate::runs;
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// How many of the newest decisions the counts look at.
pub const LOOKED_AT: u32 = 2_000;

/// Finished tasks of one kind on one model.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Outcomes {
    #[serde(flatten)]
    pub group: Group,
    pub tries: i64,
    pub verified: i64,
    /// Of all tries, also the failed ones. `None` when one of them is not known.
    pub cost_usd: Option<f64>,
    /// In the same way.
    pub wall_ms: Option<i64>,
}

/// What a count of outcomes belongs to.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Group {
    pub provider_id: String,
    pub model_id: String,
    pub model_revision: String,
    pub policy: String,
    pub task_class: String,
    pub language: String,
    pub project_type: String,
}

/// The runs that have ended, with one decision each. `asked` says whom the requests of the run have asked: `chosen`, or nobody, or
/// `another`. A summary by a second model of the chosen provider is no work of another one.
pub(super) const ENDED: &str = "SELECT d.run_id, r.parent_run_id IS NOT NULL OR o.origin_id IS NOT 'user' OR s.surface IN ('cron', 'eval'),
       d.provider_id, d.model_id, d.model_revision, d.policy, d.task_class, d.language, d.project_type,
       r.state = 'succeeded',
       EXISTS (SELECT 1 FROM json_each(r.receipt_json, '$.checks') c WHERE c.value ->> '$.outcome' = 'passed'),
       r.receipt_json ->> '$.started_utc', r.receipt_json ->> '$.finished_utc',
       (SELECT CASE WHEN count(*) = 0 THEN 'nobody'
                    WHEN total(b.provider_id != d.provider_id) > 0 THEN 'another'
                    WHEN total(b.model_id IS NULL OR b.model_id = d.model_id) = 0 THEN 'another'
                    ELSE 'chosen' END
        FROM budget_entries b WHERE b.run_id = d.run_id AND b.kind != 'refunded' AND b.tokens > 0)
     FROM (SELECT * FROM route_decisions ORDER BY rowid DESC LIMIT ?1) d
     JOIN runs r ON r.run_id = d.run_id
     JOIN sessions s ON s.session_id = r.session_id
     LEFT JOIN run_origins o ON o.run_id = d.run_id
     WHERE r.state IN ('succeeded', 'failed', 'budget_exhausted')
       AND d.policy IS NOT NULL AND d.language IS NOT NULL AND d.project_type IS NOT NULL
       AND (SELECT count(*) FROM route_decisions other WHERE other.run_id = d.run_id) = 1";

struct Ended {
    run_id: String,
    /// Its origin has to be asked for at the runs above it too.
    is_below: bool,
    group: Group,
    has_succeeded: bool,
    has_a_passed_check: bool,
    times: Option<(String, String)>,
    asked: String,
}

/// What became of tasks on each model, from the newest decisions. Only work of the person counts: a trial or a test of the harness itself
/// says nothing about real tasks. A run that used two routes is a proof for neither of them, and one that a person stopped is no failure.
/// A decision can be written after the work, so a run is no proof for a model that it has not asked.
pub fn outcomes(ledger: &Ledger) -> Result<Vec<Outcomes>> {
    ledger.read(|connection| {
        let mut groups: BTreeMap<Group, Outcomes> = BTreeMap::new();
        for run in ended(connection)? {
            let is_a_proof = match run.asked.as_str() {
                "chosen" => true,
                "nobody" => !run.has_succeeded,
                _ => false,
            };
            if !is_a_proof || (run.is_below && !is_for_the_person(connection, &run.run_id)?) {
                continue;
            }
            let cost_usd = charged(connection, &run.run_id)?.cost_usd;
            let times = run.times.as_ref();
            let wall_ms = times.and_then(|(begin, end)| wall_ms(begin, end));
            let known = groups.entry(run.group.clone()).or_insert(Outcomes {
                group: run.group,
                tries: 0,
                verified: 0,
                cost_usd: Some(0.0),
                wall_ms: Some(0),
            });
            known.tries += 1;
            known.verified += i64::from(run.has_succeeded && run.has_a_passed_check);
            known.cost_usd = known.cost_usd.zip(cost_usd).map(|(sum, one)| sum + one);
            known.wall_ms = known
                .wall_ms
                .zip(wall_ms)
                .map(|(sum, one)| sum.saturating_add(one));
        }
        Ok(groups.into_values().collect())
    })
}

fn ended(connection: &Connection) -> Result<Vec<Ended>> {
    let mut statement = connection.prepare_cached(ENDED)?;
    let found = statement.query_map([LOOKED_AT], |row| {
        let (begin, end): (Option<String>, Option<String>) = (row.get(11)?, row.get(12)?);
        Ok(Ended {
            run_id: row.get(0)?,
            is_below: row.get(1)?,
            group: Group {
                provider_id: row.get(2)?,
                model_id: row.get(3)?,
                model_revision: row.get(4)?,
                policy: row.get(5)?,
                task_class: row.get(6)?,
                language: row.get(7)?,
                project_type: row.get(8)?,
            },
            has_succeeded: row.get(9)?,
            has_a_passed_check: row.get(10)?,
            times: begin.zip(end),
            asked: row.get(13)?,
        })
    })?;
    Ok(found.collect::<rusqlite::Result<_>>()?)
}

fn is_for_the_person(connection: &Connection, run_id: &str) -> Result<bool> {
    let origins = runs::origins_in(connection, run_id)?;
    Ok(origins.iter().all(|origin| *origin == OriginId::User))
}
