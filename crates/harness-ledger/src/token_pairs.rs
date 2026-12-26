//! What a request was guessed to have in tokens and what its provider has counted (plan H3, H6), and what a compaction says about the guess.
//! The ledger keeps the numbers. What follows from them is worked out in `harness-tokenizer`.

use crate::clock::{utc_millis, utc_text};
use crate::codec::parse_stored;
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

/// How many pairs stay for a model of a provider, the newest among them.
pub const KEPT: u32 = 500;

/// A model as its server has it now. Another version or quantization can count in another way.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelOf {
    pub provider_id: String,
    pub model_id: String,
    pub model_version: String,
    /// `None` when the server does not say it, as with every model of a cloud.
    pub quantization: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenPair {
    /// The plain guess: Greek, English, code, mixed, tool schemas.
    pub guesses: [i64; 5],
    /// The plain upper bound of the whole request.
    pub bound: i64,
    /// The whole input. `None`: the provider has refused the request as too long.
    pub reported: Option<i64>,
    pub window: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Kept {
    pub model: ModelOf,
    pub pair: TokenPair,
    pub at_ms: i64,
}

/// Keeps a pair, in a transaction that the caller holds. The oldest ones of the same model go when there are too many, whatever its version.
pub fn keep_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    model: &ModelOf,
    pair: &TokenPair,
) -> Result<()> {
    let [greek, english, code, mixed, tools] = pair.guesses;
    tx.execute(
        "INSERT INTO token_pairs (provider_id, model_id, model_version, quantization, greek_tokens, english_tokens,
             code_tokens, mixed_tokens, tool_tokens, bound_tokens, reported_tokens, window_tokens, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            model.provider_id,
            model.model_id,
            model.model_version,
            model.quantization,
            greek,
            english,
            code,
            mixed,
            tools,
            pair.bound,
            pair.reported,
            pair.window,
            ledger.now(),
        ],
    )?;
    tx.execute(
        "DELETE FROM token_pairs WHERE provider_id = ?1 AND model_id = ?2 AND pair_number <=
             (SELECT pair_number FROM token_pairs WHERE provider_id = ?1 AND model_id = ?2
              ORDER BY pair_number DESC LIMIT 1 OFFSET ?3)",
        params![model.provider_id, model.model_id, KEPT],
    )?;
    Ok(())
}

/// The number of the newest pair of a model and what the model was then. A pair that is new has another number, so whoever has worked
/// something out of the pairs sees by it whether that still holds.
pub fn newest(
    ledger: &Ledger,
    provider_id: &str,
    model_id: &str,
) -> Result<Option<(i64, ModelOf)>> {
    ledger.read(|connection| {
        Ok(connection
            .prepare_cached(
                "SELECT pair_number, model_version, quantization FROM token_pairs
                 WHERE provider_id = ?1 AND model_id = ?2 ORDER BY pair_number DESC LIMIT 1",
            )?
            .query_row([provider_id, model_id], |row| {
                let model = ModelOf {
                    provider_id: provider_id.to_owned(),
                    model_id: model_id.to_owned(),
                    model_version: row.get(1)?,
                    quantization: row.get(2)?,
                };
                Ok((row.get(0)?, model))
            })
            .optional()?)
    })
}

/// All pairs of a model, the newest first.
pub fn of_model(ledger: &Ledger, provider_id: &str, model_id: &str) -> Result<Vec<Kept>> {
    let rows: Vec<(Kept, String)> = ledger.read(|connection| {
        let mut statement = connection.prepare_cached(
            "SELECT model_version, quantization, greek_tokens, english_tokens, code_tokens, mixed_tokens, tool_tokens,
                 bound_tokens, reported_tokens, window_tokens, created_at
             FROM token_pairs WHERE provider_id = ?1 AND model_id = ?2 ORDER BY pair_number DESC",
        )?;
        let rows = statement.query_map([provider_id, model_id], |row| {
            let model = ModelOf {
                provider_id: provider_id.to_owned(),
                model_id: model_id.to_owned(),
                model_version: row.get(0)?,
                quantization: row.get(1)?,
            };
            let pair = TokenPair {
                guesses: [row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?],
                bound: row.get(7)?,
                reported: row.get(8)?,
                window: row.get(9)?,
            };
            Ok((Kept { model, pair, at_ms: 0 }, row.get(10)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })?;
    rows.into_iter()
        .map(|(kept, at)| {
            Ok(Kept {
                at_ms: millis(&at)?,
                ..kept
            })
        })
        .collect()
}

/// What the worker of a run has said about its model before its first request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Setup {
    /// As a person names it: the provider and the model.
    pub model: String,
    pub model_version: String,
    pub quantization: Option<String>,
    pub window: Option<i64>,
}

/// What was read of a run so far. A run has thousands of events, and each of its requests reads only the new ones.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Told {
    /// The newest event that was read.
    pub upto: i64,
    /// The newest setup: another worker can have gone on with another model. `None` when it says nothing that can be used.
    pub setup: Option<Setup>,
}

/// What a run has said about its model, going on from what is already known.
pub fn setup_of(ledger: &Ledger, run_id: &str, known: &Told) -> Result<Told> {
    let (newest, text): (Option<i64>, Option<String>) = ledger.read(|connection| {
        let newest = connection
            .prepare_cached("SELECT max(run_seq) FROM stream_events WHERE run_id = ?1")?
            .query_row([run_id], |row| row.get(0))?;
        let text = connection
            .prepare_cached(
                "SELECT payload_json FROM stream_events
                 WHERE run_id = ?1 AND run_seq > ?2 AND event_type = 'status'
                     AND payload_json ->> '$.payload.phase' = 'setup'
                 ORDER BY run_seq DESC LIMIT 1",
            )?
            .query_row(params![run_id, known.upto], |row| row.get(0))
            .optional()?;
        Ok((newest, text))
    })?;
    let setup = match text {
        Some(text) => setup_in(&parse_stored(&text)?["payload"]),
        None => known.setup.clone(),
    };
    Ok(Told {
        upto: newest.unwrap_or(0),
        setup,
    })
}

fn setup_in(payload: &serde_json::Value) -> Option<Setup> {
    let word = |name: &str| payload[name].as_str().map(str::to_owned);
    Some(Setup {
        model: word("model")?,
        model_version: word("model_version")?,
        quantization: word("model_quantization"),
        window: payload["context_window"]
            .as_i64()
            .filter(|window| *window > 0),
    })
}

/// A conversation that was shortened, and what the program believed about its size in the request before.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Compaction {
    /// The tokens of the request, by the upper bound with which the context is counted.
    pub believed: i64,
    /// What was kept free for the answer.
    pub reserve: i64,
    pub at_ms: i64,
}

/// The compactions of a model since then, as far as they were counted with this tokenizer profile.
pub fn compactions(
    ledger: &Ledger,
    model_id: &str,
    profile_id: &str,
    since_ms: i64,
) -> Result<Vec<Compaction>> {
    let since = utc_text(since_ms);
    // The snapshot of the turn of a compaction has the size after it. The one before it in the session has what led to it.
    let rows: Vec<(String, String)> = ledger.read(|connection| {
        let mut statement = connection.prepare_cached(
            "SELECT s.ts_utc,
                 (SELECT b.context_budget_json FROM session_turn_snapshots b
                  WHERE b.session_id = s.session_id AND b.turn_index < s.turn_index AND b.tokenizer_profile_id = ?2
                  ORDER BY b.turn_index DESC LIMIT 1) AS before
             FROM session_turn_snapshots s
             WHERE s.model_id = ?1 AND s.tokenizer_profile_id = ?2 AND s.ts_utc >= ?3
                 AND s.compaction_diff_json IS NOT NULL AND before IS NOT NULL
             ORDER BY s.ts_utc, s.snapshot_id",
        )?;
        let rows = statement.query_map([model_id, profile_id, since.as_str()], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })?;
    rows.iter()
        .map(|(at, budget)| {
            let budget = parse_stored(budget)?;
            let tokens = |slot: &str| budget[slot].as_i64().unwrap_or(0);
            let slots = ["system", "procedural", "working", "skills", "history"];
            Ok(Compaction {
                believed: slots.into_iter().map(tokens).sum(),
                reserve: tokens("output_reserve"),
                at_ms: millis(at)?,
            })
        })
        .collect()
}

fn millis(text: &str) -> Result<i64> {
    utc_millis(text).ok_or_else(|| LedgerError::Corrupt("a stored time is no time".into()))
}
