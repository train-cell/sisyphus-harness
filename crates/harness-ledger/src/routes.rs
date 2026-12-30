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
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;

mod charged;
mod outcomes;

pub use charged::Charged;
use charged::charged;
pub use outcomes::{Group, LOOKED_AT, Outcomes, outcomes};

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
    /// From the beginning to the end of the run. `None` while it goes on, and when the clock was set back in it.
    pub wall_ms: Option<i64>,
    pub charged: Charged,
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
    // Behind the look for a stored one: what an older program has kept is still given again.
    check_estimates(&typed)?;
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

/// The low end of an estimate is not above its high one (`estimate-low-not-above-high` in the cross-field rules of the schemas).
fn check_estimates(decision: &RouteDecision) -> Result<()> {
    let of_routes = decision.eligible.iter().enumerate();
    let of_routes = of_routes.map(|(index, route)| (format!("/eligible/{index}"), &route.estimate));
    for (place, estimate) in of_routes.chain([(String::new(), &decision.estimate)]) {
        if estimate
            .as_ref()
            .is_some_and(|estimate| estimate.input_tokens_low > estimate.input_tokens_high)
        {
            return Err(rule(
                format!("{place}/estimate/input_tokens_low"),
                "the low value is above the high value",
            ));
        }
    }
    Ok(())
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
    let wall_ms =
        receipt.and_then(|receipt| wall_ms(&receipt.started_utc.0, &receipt.finished_utc.0));
    Ok(RouteRecord {
        decision,
        decided_utc,
        state: run.state,
        state_reason: run.state_reason,
        is_verified,
        wall_ms,
        charged: charged(connection, run_id)?,
    })
}

/// What a run and its helpers have cost, or `None` when nobody knows it.
pub(crate) fn cost_of(connection: &Connection, run_id: &str) -> Result<Option<f64>> {
    Ok(charged(connection, run_id)?.cost_usd)
}

/// The time between two moments of a receipt. When the clock was set back in between, nobody knows it, and it is not zero.
pub(crate) fn wall_ms(begin: &str, end: &str) -> Option<i64> {
    let taken = contract_millis(end)?.checked_sub(contract_millis(begin)?)?;
    (taken >= 0).then_some(taken)
}

fn rule(path: impl Into<String>, message: &str) -> LedgerError {
    LedgerError::ContractRule {
        path: path.into(),
        message: message.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::{charged::sums, outcomes::ENDED};
    use crate::Ledger;
    use crate::clock::FixedClock;
    use crate::ids::FixedIds;
    use std::sync::Arc;

    /// Somebody waits for these before a task begins. A look at every entry of the ledger for each run would grow with the square of it.
    #[test]
    fn what_a_run_was_charged_is_found_by_the_index() {
        let folder = tempfile::tempdir().unwrap();
        let ledger = Ledger::open(
            &folder.path().join("state").join("ledger.sqlite"),
            Arc::new(FixedClock::new(1_798_048_800_000)),
            Arc::new(FixedIds::new()),
        )
        .unwrap();
        for sql in [sums().as_str(), ENDED] {
            let steps: Vec<String> = ledger
                .read(|connection| {
                    let mut plan = connection.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
                    let steps = plan.query_map([1], |row| row.get(3))?;
                    Ok(steps.collect::<rusqlite::Result<_>>()?)
                })
                .unwrap();
            let of_entries: Vec<&String> = steps
                .iter()
                .filter(|step| step.starts_with("SCAN b") || step.starts_with("SEARCH b "))
                .collect();
            assert!(!of_entries.is_empty(), "{steps:?}");
            for step in of_entries {
                assert!(step.contains("USING INDEX idx_budget_attempt"), "{step}");
            }
        }
    }
}
