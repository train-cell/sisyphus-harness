//! Route decisions: which model a step used, why, and what else could have done it (plan §8.2 and H8, Appendix A "Route
//! decisions"). A decision is written once, before the work. What the work used comes from the receipt of its run, so nobody can
//! send another number for it.

use crate::clock::contract_millis;
use crate::codec::{canonical, check_contract, from_stored, text_of, to_json};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::runs::{self, RunRecord, is_terminal};
use harness_protocol::contracts_generated::run_generated::{
    CheckOutcome, RouteDecision, RouteOption, RunState,
};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// How many of the newest decisions the counts of outcomes look at.
pub const LOOKED_AT: u32 = 5_000;

/// What the attempts of a run and of the runs below it were charged. A run below it that chose its own model has its own record.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Charged {
    pub attempts: i64,
    pub tokens: i64,
    /// `None`: the cost of at least one attempt is not known, or the run has an answer for which nobody has reserved a request. Without a
    /// request that counts it is zero: none was made, or the provider refused every one.
    pub cost_usd: Option<f64>,
}

/// A decision and what became of it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RouteRecord {
    /// With `actual` from the receipt, when the run has ended and used no other route.
    pub decision: RouteDecision,
    pub decided_utc: String,
    pub state: RunState,
    pub state_reason: Option<String>,
    /// The run succeeded, and at least one check of it passed.
    pub is_verified: bool,
    /// From the beginning to the end of the run. `None` while it goes on.
    pub wall_ms: Option<i64>,
    pub charged: Charged,
}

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

/// Which decisions are asked for.
#[derive(Debug, Clone, Default)]
pub struct Asked<'a> {
    pub run_id: Option<&'a str>,
    pub project_id: Option<&'a str>,
    pub limit: u32,
    /// Only what was decided before this place, which is the `next_cursor` of the page before.
    pub before: Option<&'a str>,
}

/// Records a decision.
pub fn record(ledger: &Ledger, decision: &Value) -> Result<RouteRecord> {
    ledger.write(|tx| record_in(ledger, tx, decision))
}

/// The change of `record`, in a transaction that the caller holds. The same decision again gives the stored one. Another one for the same
/// step is a conflict: what was decided is not written anew when it turned out badly.
pub fn record_in(ledger: &Ledger, tx: &Transaction<'_>, decision: &Value) -> Result<RouteRecord> {
    check_contract("RouteDecision", decision)?;
    let typed: RouteDecision = serde_json::from_value(decision.clone())
        .map_err(|error| LedgerError::Internal(error.to_string()))?;
    if typed.actual.is_some() {
        return Err(rule(
            "/actual",
            "what a run has used comes from its receipt",
        ));
    }
    let run = runs::load(tx, &typed.run_id.0)?;
    let selected = check(&typed, &run)?;
    let text = canonical(&to_json(&typed)?);
    let stored: Option<String> = tx
        .query_row(
            "SELECT decision_json FROM route_decisions WHERE run_id = ?1 AND step = ?2",
            params![run.run_id, typed.step],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(stored) = stored {
        if stored != text {
            return Err(LedgerError::CommandConflict);
        }
        return load(tx, &run.run_id, typed.step);
    }
    if is_terminal(run.state) {
        return Err(rule("/run_id", "this run is over"));
    }
    tx.execute(
        "INSERT INTO route_decisions (run_id, step, task_class, language, project_type, policy, provider_id, model_id,
             model_revision, decision_json, decided_utc)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            run.run_id,
            typed.step,
            text_of(&typed.task_class)?,
            typed.language.as_ref().map(text_of).transpose()?,
            typed.project_type,
            typed.policy,
            selected.provider_id.0,
            selected.model_id.0,
            selected.model_revision,
            text,
            ledger.now(),
        ],
    )?;
    load(tx, &run.run_id, typed.step)
}

/// A route may reduce what the contract of the run allows and never extend it (plan §8.2). Gives the chosen route.
fn check<'a>(decision: &'a RouteDecision, run: &RunRecord) -> Result<&'a RouteOption> {
    let privacy = &run.contract.privacy;
    let mut eligible = BTreeSet::new();
    for (index, route) in decision.eligible.iter().enumerate() {
        let at = |member: &str| format!("/eligible/{index}/{member}");
        if !eligible.insert(route.route_id.0.as_str()) {
            return Err(rule(at("route_id"), "this route is there twice"));
        }
        if privacy.local_only && !route.local {
            return Err(rule(at("local"), "this run stays on this computer"));
        }
        // An empty list leaves the models of this computer, as the loop has it.
        let is_open = route.local && privacy.allowed_providers.is_empty();
        if !is_open && !privacy.allowed_providers.contains(&route.provider_id) {
            return Err(rule(
                at("provider_id"),
                "the contract of the run does not allow this provider",
            ));
        }
    }
    let refused = decision.refused.iter().flatten();
    for (index, route) in refused.enumerate() {
        if eligible.contains(route.route_id.0.as_str()) {
            return Err(rule(
                format!("/refused/{index}/route_id"),
                "this route is eligible too",
            ));
        }
    }
    if let Some(shadow) = &decision.shadow_choice
        && !eligible.contains(shadow.0.as_str())
    {
        return Err(rule("/shadow_choice", "this route was not eligible"));
    }
    decision
        .eligible
        .iter()
        .find(|route| route.route_id == decision.selected)
        .ok_or_else(|| rule("/selected", "the chosen route was not eligible"))
}

/// Decisions with what became of them, the newest first, and where the next page begins.
pub fn list(ledger: &Ledger, asked: &Asked<'_>) -> Result<crate::lists::Page<RouteRecord>> {
    let limit = crate::lists::check_limit(asked.limit)?;
    let before = asked.before.map(place_of).transpose()?;
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT d.rowid, d.run_id, d.step FROM route_decisions d JOIN runs r ON r.run_id = d.run_id
             WHERE (?1 IS NULL OR d.run_id = ?1) AND (?2 IS NULL OR r.project_id = ?2) AND (?3 IS NULL OR d.rowid < ?3)
             ORDER BY d.rowid DESC LIMIT ?4",
        )?;
        let mut found: Vec<(i64, String, i64)> = statement
            .query_map(params![asked.run_id, asked.project_id, before, asked.limit + 1], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let has_more = found.len() > limit;
        found.truncate(limit);
        let next_cursor = found
            .last()
            .filter(|_| has_more)
            .map(|(place, _, _)| place.to_string());
        let items = found
            .iter()
            .map(|(_, run_id, step)| load(connection, run_id, *step))
            .collect::<Result<_>>()?;
        Ok(crate::lists::Page { items, next_cursor })
    })
}

fn place_of(cursor: &str) -> Result<i64> {
    cursor
        .parse()
        .map_err(|_| rule("/cursor", "this is no place in the list"))
}

/// What became of tasks on each model, from the newest decisions. Only work of the person counts: a trial or a test of the harness itself
/// says nothing about real tasks. A run that used two routes is a proof for neither of them, and one that a person stopped is no failure.
pub fn outcomes(ledger: &Ledger) -> Result<Vec<Outcomes>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT d.run_id, d.step, d.provider_id, d.model_id, d.model_revision, d.policy, d.task_class, d.language,
                    d.project_type
             FROM (SELECT * FROM route_decisions ORDER BY rowid DESC LIMIT ?1) d
             JOIN runs r ON r.run_id = d.run_id
             WHERE r.state IN ('succeeded', 'failed', 'budget_exhausted')
               AND d.policy IS NOT NULL AND d.language IS NOT NULL AND d.project_type IS NOT NULL
               AND (SELECT count(*) FROM route_decisions other WHERE other.run_id = d.run_id) = 1",
        )?;
        let found: Vec<(String, i64, Group)> = statement
            .query_map([LOOKED_AT], |row| {
                let group = Group {
                    provider_id: row.get(2)?,
                    model_id: row.get(3)?,
                    model_revision: row.get(4)?,
                    policy: row.get(5)?,
                    task_class: row.get(6)?,
                    language: row.get(7)?,
                    project_type: row.get(8)?,
                };
                Ok((row.get(0)?, row.get(1)?, group))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut groups: BTreeMap<Group, Outcomes> = BTreeMap::new();
        for (run_id, step, group) in found {
            let origins = runs::origins_in(connection, &run_id)?;
            if origins.iter().any(|origin| *origin != OriginId::User) {
                continue;
            }
            let record = load(connection, &run_id, step)?;
            let known = groups.entry(group.clone()).or_insert(Outcomes {
                group,
                tries: 0,
                verified: 0,
                cost_usd: Some(0.0),
                wall_ms: Some(0),
            });
            known.tries += 1;
            known.verified += i64::from(record.is_verified);
            known.cost_usd = known
                .cost_usd
                .zip(record.charged.cost_usd)
                .map(|(sum, one)| sum + one);
            known.wall_ms = known
                .wall_ms
                .zip(record.wall_ms)
                .map(|(sum, one)| sum.saturating_add(one));
        }
        Ok(groups.into_values().collect())
    })
}

fn load(connection: &Connection, run_id: &str, step: i64) -> Result<RouteRecord> {
    let (text, decided_utc, steps): (String, String, i64) = connection
        .query_row(
            "SELECT decision_json, decided_utc, (SELECT count(*) FROM route_decisions WHERE run_id = ?1)
             FROM route_decisions WHERE run_id = ?1 AND step = ?2",
            params![run_id, step],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("a route decision for step {step} of {run_id}")))?;
    let mut decision: RouteDecision = from_stored(&text)?;
    let run = runs::load(connection, run_id)?;
    let receipt = run.receipt.as_ref();
    if steps == 1 {
        decision.actual = receipt.map(|receipt| receipt.usage.clone());
    }
    let is_verified = run.state == RunState::Succeeded
        && receipt.is_some_and(|receipt| {
            let mut checks = receipt.checks.iter();
            checks.any(|check| check.outcome == CheckOutcome::Passed)
        });
    let wall_ms = receipt.and_then(|receipt| {
        let begin = contract_millis(&receipt.started_utc.0)?;
        let end = contract_millis(&receipt.finished_utc.0)?;
        Some(end.saturating_sub(begin).max(0))
    });
    Ok(RouteRecord {
        decision,
        decided_utc,
        state: run.state,
        state_reason: run.state_reason,
        is_verified,
        wall_ms,
        charged: charged(connection, run_id, run.state == RunState::Succeeded)?,
    })
}

fn charged(connection: &Connection, run_id: &str, has_answer: bool) -> Result<Charged> {
    let row = connection.query_row(
        "WITH RECURSIVE tree(run_id) AS (
           SELECT ?1 UNION ALL
           SELECT r.run_id FROM runs r JOIN tree t ON r.parent_run_id = t.run_id
           WHERE NOT EXISTS (SELECT 1 FROM route_decisions d WHERE d.run_id = r.run_id))
         SELECT count(*), COALESCE(sum(b.tokens), 0), sum(b.cost_usd), count(b.cost_usd)
         FROM budget_entries b JOIN tree t ON b.run_id = t.run_id WHERE b.kind != 'refunded'",
        [run_id],
        |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<f64>>(2)?,
                row.get::<_, i64>(3)?,
            ))
        },
    )?;
    let (attempts, tokens, cost_usd, with_a_cost) = row;
    let is_known = with_a_cost == attempts && (attempts > 0 || !has_answer);
    Ok(Charged {
        attempts,
        tokens,
        cost_usd: is_known.then(|| cost_usd.unwrap_or(0.0)),
    })
}

fn rule(path: impl Into<String>, message: &str) -> LedgerError {
    LedgerError::ContractRule {
        path: path.into(),
        message: message.into(),
    }
}
