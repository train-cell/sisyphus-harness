//! Change contracts: what a change is expected to fix and risk, its cost and time, and how to undo it. The
//! result is written once, so the prediction can be compared with what happened (plan §10.1 and Appendix A).

use crate::blobs;
use crate::codec::{canonical, check_contract, from_stored, parse_stored, to_json};
use crate::error::{LedgerError, Result};
use crate::evolution::candidates::{self, Mode};
use crate::ledger::Ledger;
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The contract of one candidate, which is the contract type `ChangeContract`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChangeContract {
    pub candidate_id: String,
    pub mode: Mode,
    pub weakness: String,
    /// The one change, in plain words.
    pub change: String,
    /// The tasks that it should fix, each with the outcome.
    pub expected_fixes: Vec<Value>,
    /// The tasks that it might harm, each with the risk.
    pub expected_risks: Vec<Value>,
    /// The expected change of cost and of time, as a fraction. `None` is unknown.
    pub expected_cost_delta: Option<f64>,
    pub expected_time_delta: Option<f64>,
    /// How to undo it, step by step.
    pub undo: Vec<Value>,
    /// What really happened.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
}

/// Writes the contract of a candidate. Only one per candidate, and it has no result yet.
pub fn write(ledger: &Ledger, input: &ChangeContract) -> Result<()> {
    ledger.write(|tx| write_in(tx, input))
}

/// The change of `write`, inside a transaction that the caller holds.
pub fn write_in(tx: &Transaction<'_>, input: &ChangeContract) -> Result<()> {
    check_contract("ChangeContract", &to_json(input)?)?;
    let refused = |path: &str, message: &str| LedgerError::ContractRule {
        path: path.into(),
        message: message.into(),
    };
    if input.result.is_some() {
        return Err(refused("/result", "nothing has happened yet"));
    }
    check_words(input)?;
    if candidates::load(tx, &input.candidate_id)?.mode != input.mode {
        return Err(refused("/mode", "the candidate has another mode"));
    }
    let is_taken: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM change_contracts WHERE candidate_id = ?1)",
        [&input.candidate_id],
        |row| row.get(0),
    )?;
    if is_taken {
        return Err(LedgerError::CommandConflict);
    }
    let list = |values: &[Value]| canonical(&Value::Array(values.to_vec()));
    tx.execute(
        "INSERT INTO change_contracts (candidate_id, weakness, change_text, expected_fixes_json, expected_risks_json,
             expected_cost_delta, expected_time_delta, undo_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            input.candidate_id,
            input.weakness,
            input.change,
            list(&input.expected_fixes),
            list(&input.expected_risks),
            input.expected_cost_delta,
            input.expected_time_delta,
            list(&input.undo)
        ],
    )?;
    blobs::refer_in(tx, "evidence", &input.candidate_id, &input.undo)
}

/// A person decides after these words and goes back after these steps. So each of them says something, and nothing stands there twice.
fn check_words(input: &ChangeContract) -> Result<()> {
    let of = |list: &str, items: &[Value], name: &str| -> Vec<(String, String)> {
        let texts = items.iter().enumerate().map(|(at, item)| {
            let text = item[name].as_str().unwrap_or_default();
            (format!("/{list}/{at}/{name}"), text.to_owned())
        });
        texts.collect()
    };
    let mut texts = vec![
        ("/weakness".to_owned(), input.weakness.clone()),
        ("/change".to_owned(), input.change.clone()),
    ];
    texts.extend(of("expected_fixes", &input.expected_fixes, "outcome"));
    texts.extend(of("expected_risks", &input.expected_risks, "risk"));
    texts.extend(of("undo", &input.undo, "action"));
    if let Some((path, _)) = texts.into_iter().find(|(_, text)| !says_something(text)) {
        return Err(LedgerError::ContractRule {
            path,
            message: "nobody can read anything in this text".into(),
        });
    }
    for (list, items, name) in [
        ("expected_fixes", &input.expected_fixes, "task_id"),
        ("expected_risks", &input.expected_risks, "task_id"),
        ("undo", &input.undo, "step"),
    ] {
        let twice = items
            .iter()
            .enumerate()
            .find(|(at, item)| items[..*at].iter().any(|other| other[name] == item[name]));
        if let Some((at, _)) = twice {
            return Err(LedgerError::ContractRule {
                path: format!("/{list}/{at}/{name}"),
                message: "this stands there twice".into(),
            });
        }
    }
    Ok(())
}

/// Whether there is a letter or a digit in a text. Some letters of Hangul have no form of their own, and nobody sees them.
pub(super) fn says_something(text: &str) -> bool {
    text.chars().any(|sign| {
        sign.is_alphanumeric() && !matches!(sign, '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}')
    })
}

/// Writes the measured result next to the prediction, once. It is a `PredictionResult`.
pub fn record_result(ledger: &Ledger, candidate_id: &str, result: &Value) -> Result<()> {
    check_contract("PredictionResult", result)?;
    ledger.write(|tx| {
        let changed = tx.execute(
            "UPDATE change_contracts SET result_json = ?2 WHERE candidate_id = ?1 AND result_json IS NULL",
            params![candidate_id, canonical(result)],
        )?;
        if changed == 1 {
            return blobs::refer_in(tx, "evidence", candidate_id, [result]);
        }
        get_on(tx, candidate_id)?;
        Err(LedgerError::CommandConflict)
    })
}

/// Reads the contract of a candidate, with its result if written.
pub fn get(ledger: &Ledger, candidate_id: &str) -> Result<ChangeContract> {
    ledger.read(|connection| get_on(connection, candidate_id))
}

/// `get`, on a connection that the caller holds.
pub(super) fn get_on(connection: &Connection, candidate_id: &str) -> Result<ChangeContract> {
    let mode = candidates::load(connection, candidate_id)?.mode;
    let row = connection.query_row(
        "SELECT weakness, coalesce(change_text, ''), expected_fixes_json, expected_risks_json, expected_cost_delta,
                expected_time_delta, undo_json, result_json FROM change_contracts WHERE candidate_id = ?1",
        [candidate_id],
        |row| Ok(read(row, candidate_id, mode)),
    );
    row.optional()?
        .unwrap_or_else(|| Err(LedgerError::NotFound(format!("contract of {candidate_id}"))))
}

fn read(row: &Row<'_>, candidate_id: &str, mode: Mode) -> Result<ChangeContract> {
    let text = |at: usize| row.get::<_, String>(at);
    let result: Option<String> = row.get(7)?;
    Ok(ChangeContract {
        candidate_id: candidate_id.to_owned(),
        mode,
        weakness: text(0)?,
        change: text(1)?,
        expected_fixes: from_stored(&text(2)?)?,
        expected_risks: from_stored(&text(3)?)?,
        expected_cost_delta: row.get(4)?,
        expected_time_delta: row.get(5)?,
        undo: from_stored(&text(6)?)?,
        result: result.as_deref().map(parse_stored).transpose()?,
    })
}
