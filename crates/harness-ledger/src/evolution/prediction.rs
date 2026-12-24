//! What a change was expected to bring, beside what it brought (plan §10.1 step 10). The ledger works it out from the last word of the gate
//! and from the sessions of the canary, each time a change ends, and nobody can send it. What nobody has measured is null, never zero.

use crate::arena::registration_on;
use crate::codec::{canonical, check_contract};
use crate::error::Result;
use crate::evolution::candidates::CandidateRecord;
use crate::evolution::contracts;
use crate::evolution::gate::{checks, latest_on, word};
use crate::evolution::look::Look;
use crate::evolution::rollout::find_on;
use rusqlite::{Transaction, params};
use serde_json::{Value, json};

/// The limits of the contract `PredictionResult`.
const LEAST: f64 = -10.0;
const MOST: f64 = 1000.0;

/// Writes the result beside the prediction. A change that was in use and is taken back later has the result of its last end. Without a word of
/// the gate nothing was measured.
pub(super) fn compare_in(tx: &Transaction<'_>, candidate: &CandidateRecord) -> Result<()> {
    let id = &candidate.candidate_id;
    let Some(decision) = latest_on(tx, id)? else {
        return Ok(());
    };
    let contract = contracts::get_on(tx, id)?;
    let experiment = registration_on(tx, word(&decision, "experiment_id"))?;
    let benefit = experiment.map(|found| found.primary_outcome);
    let look = find_on(tx, id)?.and_then(|way| way.look);
    let (cost, time, where_from) = measured(&decision, benefit.as_deref(), look.as_ref());
    let is_repaired = benefit.as_deref() == Some("repair") && has_passed(&decision, "benefit");
    let seen = look.as_ref();
    let result = json!({
        "expected_cost_delta": contract.expected_cost_delta,
        "actual_cost_delta": cost,
        "expected_time_delta": contract.expected_time_delta,
        "actual_time_delta": time,
        // The gate passes a repair only when every example works that was named beforehand.
        "fixes_confirmed": if is_repaired { contract.expected_fixes.len() } else { 0 },
        "regressions_seen": losses(&decision) + seen.map_or(0, |look| look.triggers.len() + look.safety.len()),
        "notes": where_from,
    });
    check_contract("PredictionResult", &result)?;
    tx.execute(
        "UPDATE change_contracts SET result_json = ?2 WHERE candidate_id = ?1",
        params![id, canonical(&result)],
    )?;
    Ok(())
}

/// The change of cost and of time as a fraction, and where the numbers come from. Real sessions say more than tasks that were made for a trial.
fn measured(
    decision: &Value,
    benefit: Option<&str>,
    look: Option<&Look>,
) -> (Option<f64>, Option<f64>, String) {
    let fraction =
        |ratio: f64| Some((ratio - 1.0).clamp(LEAST, MOST)).filter(|one| one.is_finite());
    let in_trial = checks(decision)
        .find(|check| check["check"] == "cost")
        .and_then(|check| check["value"].as_f64())
        .and_then(fraction);
    // The gate measures one thing for all tasks: time when the change is meant to save time, and else tokens or money.
    let (cost, time) = if benefit == Some("time") {
        (None, in_trial)
    } else {
        (in_trial, None)
    };
    let in_use = look.and_then(|look| {
        let (new, old) = look.new_tokens.zip(look.usual_tokens)?;
        fraction(new / old).map(|found| (found, look.new.sessions))
    });
    match in_use {
        Some((found, sessions)) => {
            let text = format!("cost: tokens of a usual task in {sessions} sessions of the canary");
            (Some(found), time, text)
        }
        None if in_trial.is_some() => (cost, time, "measured in the trial of the gate".into()),
        None => (None, None, "nothing was measured".into()),
    }
}

fn has_passed(decision: &Value, name: &str) -> bool {
    checks(decision).any(|check| check["check"] == name && check["state"] == "passed")
}

/// Checks that found something worse than before.
fn losses(decision: &Value) -> usize {
    const ABOUT_LOSS: [&str; 4] = ["regression", "cost", "private", "sealed"];
    checks(decision)
        .filter(|check| check["state"] == "failed")
        .filter(|check| ABOUT_LOSS.contains(&word(check, "check")))
        .count()
}
