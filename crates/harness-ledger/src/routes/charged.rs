//! What a run was charged, by the entries of the budget. The entries alone cannot say that nothing was used, so the ends of the
//! runs are asked too: an entry that is missing for a run that did something makes the cost unknown.

use crate::error::Result;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

/// What the attempts of a run and of the runs below it were charged. A run below it that chose its own model has its own record.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Charged {
    pub attempts: i64,
    pub tokens: i64,
    /// `None`: nobody knows the cost of at least one attempt, or one of these runs has succeeded or has used something and no attempt of
    /// it is there. It is zero without an attempt only when no run shows any use: none was made, or the provider refused every one.
    pub cost_usd: Option<f64>,
}

/// The run and every run below it that has no decision of its own.
const TREE: &str = "WITH RECURSIVE tree(run_id) AS (
   SELECT ?1 UNION ALL
   SELECT r.run_id FROM runs r JOIN tree t ON r.parent_run_id = t.run_id
   WHERE NOT EXISTS (SELECT 1 FROM route_decisions d WHERE d.run_id = r.run_id))";

/// Runs that did something and have no attempt that counts tokens. A list of models is an attempt too, and it counts none. A use that
/// the receipt calls unknown shows nothing: without a reservation the kernel has sent no request.
const WITHOUT_AN_ATTEMPT: &str = "SELECT count(*) FROM tree t JOIN runs r ON r.run_id = t.run_id
   WHERE (r.state = 'succeeded' OR EXISTS (
       SELECT 1 FROM json_each(r.receipt_json, '$.usage') used WHERE used.type IN ('integer', 'real') AND used.value > 0))
     AND NOT EXISTS (
       SELECT 1 FROM budget_entries b WHERE b.run_id = r.run_id AND b.kind != 'refunded' AND b.tokens > 0)";

pub(super) fn charged(connection: &Connection, run_id: &str) -> Result<Charged> {
    let sql = format!(
        "{TREE} SELECT count(*), COALESCE(sum(b.tokens), 0), COALESCE(sum(b.cost_usd), 0.0), count(b.cost_usd), ({WITHOUT_AN_ATTEMPT})
         FROM budget_entries b JOIN tree t ON b.run_id = t.run_id WHERE b.kind != 'refunded'"
    );
    Ok(connection
        .prepare_cached(&sql)?
        .query_row([run_id], |row| {
            let (attempts, with_a_cost, uncovered): (i64, i64, i64) =
                (row.get(0)?, row.get(3)?, row.get(4)?);
            let is_known = with_a_cost == attempts && uncovered == 0;
            Ok(Charged {
                attempts,
                tokens: row.get(1)?,
                cost_usd: is_known.then_some(row.get(2)?),
            })
        })?)
}
