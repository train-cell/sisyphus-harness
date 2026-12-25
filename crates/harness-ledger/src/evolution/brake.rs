//! The brake against getting worse (plan Appendix J4). It has no counter of its own: how changes have ended stands in one table, in the
//! order in which they ended, and everything here is worked out from it. What cannot be read is an error, and then no change goes on.
//!
//! A model that has failed three times in a row has level 0, and after five in a row by anybody nothing goes on until the owner has looked.
//! A failure is a change that the gate, the canary or a person has refused or taken back. A trial that ended without a word about the
//! change is none, and neither is a lesson of a person.

use crate::codec::{text_of, to_json};
use crate::error::{Result, is_unreadable};
use crate::evolution::candidates::{Columns, TrustRing};
use crate::evolution::prediction;
use crate::ledger::Ledger;
use rusqlite::{Connection, Transaction, params};
use serde::{Deserialize, Serialize};

/// The case of a lesson that a person has taught begins like this (`python/harness_evolve/propose/learned.py`).
const LESSON: &str = "lesson-";
/// The rows are few, so one that is much older than any run of failures is not looked at.
const FAR_BACK: i64 = 1000;

/// The kind and the ring of the only thing that can be a lesson: lines in words, which a person can read and judge.
const TAUGHT: (&str, TrustRing) = ("prompt_module", TrustRing::Ring2a);
/// The names of such parts begin like this.
const RULE: &str = "rule.";

/// Whether a change is what a person has taught. The gate never sees one: the person reads its lines and says yes or no. Whoever proposes
/// names the case, so the name alone opens no door. A skill, a hook or a setting goes through the gate, whatever its case is called.
#[must_use]
pub fn is_lesson(cluster_id: &str, artifact_type: &str, ring: Option<TrustRing>) -> bool {
    cluster_id.starts_with(LESSON) && (artifact_type, ring) == (TAUGHT.0, Some(TAUGHT.1))
}

/// The same before there is a version, when only the names are known. What comes of it is looked at again (`is_lesson`).
#[must_use]
pub fn can_be_lesson(cluster_id: &str, artifact_id: &str) -> bool {
    cluster_id.starts_with(LESSON) && artifact_id.starts_with(RULE)
}

/// How a change has ended. One that was taken back later has two ends, and the last one counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Promoted,
    Failed,
    /// It went together with a change before it. Nothing is known against it.
    Undone,
    /// A lesson is in use, or is no longer. It counts for nobody.
    Taught,
}

impl Outcome {
    const fn word(self) -> &'static str {
        match self {
            Self::Promoted => "promoted",
            Self::Failed => "failed",
            Self::Undone => "undone",
            Self::Taught => "taught",
        }
    }
}

/// Why somebody may go on again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// The owner has looked.
    Owner,
    /// The model has passed a new measurement.
    Measured,
}

/// Changes that failed one after the other, the newest first.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Row {
    pub failed: u32,
    pub candidates: Vec<String>,
}

/// Writes down how a change has ended, and what it has brought. A contract or a word of the gate that does not read says nothing about what
/// it brought, and it keeps nobody from ending the change.
pub(super) fn note_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate: &Columns,
    outcome: Outcome,
) -> Result<()> {
    let outcome = if candidate.is_lesson() {
        Outcome::Taught
    } else {
        outcome
    };
    tx.execute(
        "INSERT INTO change_ends (candidate_id, outcome, ended_at) VALUES (?1, ?2, ?3)",
        params![candidate.candidate_id, outcome.word(), ledger.now()],
    )?;
    match prediction::compare_in(tx, &candidate.candidate_id) {
        Err(error) if is_unreadable(&error) => Ok(()),
        other => other,
    }
}

/// The newest end.
pub(super) fn newest_end(connection: &Connection) -> Result<i64> {
    let sql = "SELECT coalesce(max(end_number), 0) FROM change_ends";
    Ok(connection.query_row(sql, [], |row| row.get(0))?)
}

/// The failures in a row of one model, or of everybody when none is named. A failure whose authors do not read counts for every model, and a
/// success of nobody knows whom ends no row.
pub fn in_a_row(connection: &Connection, model: Option<(&str, &str)>) -> Result<Row> {
    let (provider_id, model_id) = model.unzip();
    // A change counts once, with its last end. One that was in use for a while and was taken back is a failure.
    let mut statement = connection.prepare_cached(
        "SELECT e.candidate_id, e.outcome FROM change_ends e JOIN evolution_candidates c USING (candidate_id)
         WHERE e.end_number > coalesce((SELECT max(through) FROM brake_releases WHERE provider_id IS ?1 AND model_id IS ?2), 0)
           AND e.outcome IN ('promoted', 'failed')
           AND NOT EXISTS (SELECT 1 FROM change_ends later WHERE later.candidate_id = e.candidate_id AND later.end_number > e.end_number)
           AND (?1 IS NULL OR (e.outcome = 'failed' AND NOT json_valid(coalesce(c.authors_json, '[]'))) OR EXISTS (
             SELECT 1 FROM json_each(iif(json_valid(c.authors_json), c.authors_json, '[]')) a
             WHERE a.value ->> '$.provider_id' = ?1 AND a.value ->> '$.model_id' = ?2))
         ORDER BY e.end_number DESC LIMIT ?3",
    )?;
    let mut rows = statement.query(params![provider_id, model_id, FAR_BACK])?;
    let mut found = Row::default();
    while let Some(row) = rows.next()? {
        let outcome: String = row.get(1)?;
        if outcome != Outcome::Failed.word() {
            break;
        }
        found.failed += 1;
        found.candidates.push(row.get(0)?);
    }
    Ok(found)
}

/// `in_a_row`, for whoever holds no connection.
pub fn failures(ledger: &Ledger, model: Option<(&str, &str)>) -> Result<Row> {
    ledger.read(|connection| in_a_row(connection, model))
}

/// The failures in a row of each model that has any, by its provider and its name.
pub fn of_models(ledger: &Ledger) -> Result<Vec<(String, String, Row)>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare_cached(
            "SELECT DISTINCT CAST(a.value ->> '$.provider_id' AS TEXT) AS provider, CAST(a.value ->> '$.model_id' AS TEXT) AS model
             FROM (SELECT candidate_id FROM change_ends ORDER BY end_number DESC LIMIT ?1) e
             JOIN evolution_candidates c USING (candidate_id)
             JOIN json_each(iif(json_valid(c.authors_json), c.authors_json, '[]')) a
             WHERE provider IS NOT NULL AND model IS NOT NULL ORDER BY provider, model",
        )?;
        let names = statement.query_map([FAR_BACK], |row| Ok((row.get(0)?, row.get(1)?)))?;
        let names: Vec<(String, String)> = names.collect::<rusqlite::Result<_>>()?;
        let mut found = Vec::new();
        for (provider, model) in names {
            let row = in_a_row(connection, Some((&provider, &model)))?;
            if row.failed > 0 {
                found.push((provider, model, row));
            }
        }
        Ok(found)
    })
}

/// Lets a model go on, or everybody. What has failed up to now no longer counts.
pub fn release_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    model: Option<(&str, &str)>,
    why: Why,
) -> Result<Row> {
    let before = in_a_row(tx, model)?;
    let (provider_id, model_id) = model.unzip();
    let why = to_json(&why)?;
    tx.execute(
        "INSERT INTO brake_releases (provider_id, model_id, through, why, released_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            provider_id,
            model_id,
            newest_end(tx)?,
            why.as_str(),
            ledger.now()
        ],
    )?;
    Ok(before)
}

/// How many changes have come into use since a moment. A clock that was set back makes none of them forgotten.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Promoted {
    /// Whoever wrote them, also when no model did. A lesson is no change of the harness.
    pub all: i64,
    /// So many of them by models that may do only small ones.
    pub of_level_1: i64,
}

pub fn promoted_since(connection: &Connection, since_utc: &str) -> Result<Promoted> {
    let sql = "SELECT count(*), coalesce(sum(r.level <= 1), 0) FROM rollouts r JOIN evolution_candidates c USING (candidate_id)
               WHERE r.promoted_at >= ?1 AND NOT (c.cluster_id GLOB ?2 AND c.artifact_type = ?3 AND c.trust_ring = ?4)";
    let (kind, ring) = (TAUGHT.0, text_of(&TAUGHT.1)?);
    let given = params![since_utc, format!("{LESSON}*"), kind, ring];
    Ok(connection.query_row(sql, given, |row| {
        Ok(Promoted {
            all: row.get(0)?,
            of_level_1: row.get(1)?,
        })
    })?)
}
