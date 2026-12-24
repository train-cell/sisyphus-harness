//! What a run was charged, by the entries of the budget. The entries alone cannot say that nothing was used, so the ends of the
//! runs are asked too: an entry that is missing for a run that did something makes the cost unknown.

use crate::error::Result;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

/// What the attempts of a run and of the runs below it were charged. A run below it that chose its own model has its own record.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Charged {
    pub attempts: i64,
    /// Attempts of these that go on, or of which nobody has said what they used.
    pub uncertain: i64,
    /// The uncertain ones count with the most that they can have used.
    pub tokens: i64,
    /// The part of `tokens` that belongs to the uncertain ones.
    pub uncertain_tokens: i64,
    /// `None`: nobody knows the cost of at least one attempt, or one of these runs has succeeded or has used something and no attempt of
    /// it is there. It is zero without an attempt only when no run shows any use: none was made, or the provider refused every one.
    pub cost_usd: Option<f64>,
    /// With the most that the uncertain ones can have cost. `None` when that has no bound either.
    pub cost_usd_at_most: Option<f64>,
}

/// The run and every run below it that has no decision of its own. UNION, because a damaged run can stand below itself.
const TREE: &str = "WITH RECURSIVE tree(run_id) AS (
   SELECT ?1 UNION
   SELECT r.run_id FROM runs r JOIN tree t ON r.parent_run_id = t.run_id
   WHERE NOT EXISTS (SELECT 1 FROM route_decisions d WHERE d.run_id = r.run_id))";

/// Runs that did something and have no attempt that counts tokens. A list of models is an attempt too, and it counts none. A use that
/// the receipt calls unknown shows nothing: without a reservation the kernel has sent no request. A receipt that nobody can read can hide a use.
const WITHOUT_AN_ATTEMPT: &str = "SELECT count(*) FROM tree t JOIN runs r ON r.run_id = t.run_id
   WHERE (r.state = 'succeeded' OR (r.receipt_json IS NOT NULL AND NOT json_valid(r.receipt_json)) OR EXISTS (
       SELECT 1 FROM json_each(CASE WHEN json_valid(r.receipt_json) THEN r.receipt_json ELSE '{}' END, '$.usage') used
       WHERE used.type IN ('integer', 'real') AND used.value > 0))
     AND NOT EXISTS (
       SELECT 1 FROM budget_entries b WHERE b.run_id = r.run_id AND b.kind != 'refunded' AND b.tokens > 0)";

/// The entries of these runs. A number that is none counts as unknown, like one that nobody has written.
const ENTRIES: &str =
    "entries AS (SELECT b.kind, CASE WHEN typeof(b.tokens) = 'integer' AND b.tokens >= 0 THEN b.tokens END AS tokens,
                        CASE WHEN typeof(b.cost_usd) = 'real' AND b.cost_usd >= 0 THEN b.cost_usd END AS cost_usd
                 FROM tree t CROSS JOIN budget_entries b ON b.run_id = t.run_id WHERE b.kind != 'refunded')";

/// CROSS JOIN keeps the order: first the runs, then their entries by the index. Left to itself, SQLite reads every entry of the
/// ledger for each run. A sum of tokens stops at the largest number that every program reads as the same one.
pub(super) fn sums() -> String {
    format!(
        "{TREE}, {ENTRIES} SELECT count(*), CAST(min(total(tokens), 9007199254740991) AS INTEGER), COALESCE(sum(cost_usd), 0.0),
           count(cost_usd), ({WITHOUT_AN_ATTEMPT}), count(*) FILTER (WHERE kind != 'settled'),
           CAST(min(total(tokens) FILTER (WHERE kind != 'settled'), 9007199254740991) AS INTEGER),
           count(*) FILTER (WHERE kind != 'settled' AND cost_usd > 0)
         FROM entries"
    )
}

pub(super) fn charged(connection: &Connection, run_id: &str) -> Result<Charged> {
    Ok(connection
        .prepare_cached(&sums())?
        .query_row([run_id], |row| {
            let (attempts, with_a_cost, uncovered): (i64, i64, i64) =
                (row.get(0)?, row.get(3)?, row.get(4)?);
            let has_a_bound = with_a_cost == attempts && uncovered == 0;
            // What can cost nothing at most has cost nothing.
            let is_known = has_a_bound && row.get::<_, i64>(7)? == 0;
            let cost: f64 = row.get(2)?;
            Ok(Charged {
                attempts,
                uncertain: row.get(5)?,
                tokens: row.get(1)?,
                uncertain_tokens: row.get(6)?,
                cost_usd: is_known.then_some(cost),
                cost_usd_at_most: has_a_bound.then_some(cost),
            })
        })?)
}
