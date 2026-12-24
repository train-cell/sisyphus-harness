//! What a model can do, as it was measured (plan Appendix J2 and J3, decision D21). The ledger keeps the receipts of the
//! measurements and what the owner has lowered.
//!
//! This module checks what a receipt says about itself against the runs that it names, and counts again. It never says what a
//! model may do with it: that needs the policy, which the kernel has.

use crate::clock::utc_input;
use crate::codec::{check_contract, digest, parse_stored};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::measured::{age_seconds, time_of, unreadable};
use crate::runs::{is_terminal, load};
use crate::sessions;
use harness_protocol::contracts_generated::ability_generated::{AbilityFamily, AbilityReceipt};
use harness_protocol::contracts_generated::run_generated::{RunState, Surface};
use rusqlite::{Connection, Row, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// How many receipts of one model stay, the newest among them. All its versions count together.
pub const KEPT: u32 = 20;

/// The project that every run of a measurement names. A run of a person or of another evaluation has another one.
pub const PROJECT: &str = "model-measurement";

/// 95 % of the possible results lie inside this many standard deviations.
const Z: f64 = 1.96;

/// How the version of a model begins whose server names no revision.
const UNREPORTED: &str = "unreported-";

/// How far a bound in a receipt may lie from the one that is counted here. It was worked out by another program.
const SAME: f64 = 1e-6;

/// One exact model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelRef<'a> {
    pub provider_id: &'a str,
    pub model_id: &'a str,
    pub version: &'a str,
    pub quantization: Option<&'a str>,
}

/// What `ability.record_model` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Recorded {
    /// SHA-256 of the canonical text of the receipt.
    pub receipt_sha256: String,
    pub recorded_at: String,
    /// Receipts of this model that are kept now, this one among them.
    pub kept: u32,
}

/// The newest measurement of one exact model.
#[derive(Debug, Clone, PartialEq)]
pub struct Newest {
    pub receipt: Value,
    /// The time of the measurement in the form that the ledger stores.
    pub measured_utc: String,
    pub recorded_at: String,
    pub lowered: Option<Lowered>,
    number: i64,
}

impl Newest {
    /// A measurement that no ledger has kept, for the tests of whoever judges one.
    #[doc(hidden)]
    #[must_use]
    pub const fn for_test(receipt: Value, measured_utc: String) -> Self {
        Self {
            receipt,
            measured_utc,
            recorded_at: String::new(),
            lowered: None,
            number: 0,
        }
    }

    /// Seconds since the measurement, or `None` when it lies ahead of the clock.
    #[must_use]
    pub fn age_seconds(&self, now_ms: i64) -> Option<i64> {
        age_seconds(&self.measured_utc, now_ms)
    }
}

/// What the owner has said about a measurement.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Lowered {
    pub level: u8,
    pub reason: String,
    pub lowered_at: String,
}

/// What the ledger knows about a model.
#[derive(Debug, Clone, PartialEq)]
pub enum Standing {
    /// Nobody has measured it in any version.
    Never,
    /// Only another version or quantization of it was measured.
    Another,
    Measured(Box<Newest>),
}

/// The lower end of the 95 % Wilson interval: what a model can do at least, as far as so few attempts can tell. Nothing is
/// known without attempts, and that is 0.
#[must_use]
pub fn lower_bound(passed: u32, attempts: u32) -> f64 {
    if attempts == 0 {
        return 0.0;
    }
    let (passed, attempts) = (f64::from(passed.min(attempts)), f64::from(attempts));
    let share = passed / attempts;
    let square = Z * Z / attempts;
    let spread = Z * ((share * (1.0 - share) + square / 4.0) / attempts).sqrt();
    ((share + square / 2.0 - spread) / (1.0 + square)).max(0.0)
}

/// Keeps a receipt as the newest one of its model.
pub fn record(ledger: &Ledger, receipt: &Value) -> Result<Recorded> {
    ledger.write(|tx| record_in(ledger, tx, receipt))
}

/// The change of `record`, in a transaction that the caller holds.
pub fn record_in(ledger: &Ledger, tx: &Transaction<'_>, receipt: &Value) -> Result<Recorded> {
    check_contract("AbilityReceipt", receipt)?;
    let typed: AbilityReceipt = serde_json::from_value(receipt.clone())
        .map_err(|error| LedgerError::Internal(error.to_string()))?;
    check_version(&typed)?;
    check_counts(&typed)?;
    check_seed(tx, &typed)?;
    let oldest = check_runs(tx, &typed)?;
    let measured_utc = time_of(receipt, ledger.now_ms())?;
    // Both are in the stored form, where the order of the letters is the order of the times.
    if measured_utc < oldest {
        return Err(rule(
            "/measured_utc".into(),
            "the first of its runs began later",
        ));
    }
    let recorded_at = ledger.now();
    let model = &typed.model;
    let (provider_id, model_id) = (model.provider_id.0.as_str(), model.model_id.0.as_str());
    let number = next_number(tx)?;
    tx.execute(
        "INSERT INTO ability_receipts
             (receipt_number, provider_id, model_id, model_version, quantization, receipt_json, measured_utc, recorded_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            number,
            provider_id,
            model_id,
            model.version,
            model.quantization,
            receipt.to_string(),
            measured_utc,
            recorded_at
        ],
    )?;
    for attempt in &typed.attempts {
        tx.execute(
            "INSERT INTO ability_runs (run_id, receipt_number) VALUES (?1, ?2)",
            params![attempt.run_id.0.as_str(), number],
        )?;
    }
    tx.execute(
        "INSERT INTO ability_seeds (provider_id, model_id, seed, receipt_number) VALUES (?1, ?2, ?3, ?4)",
        params![provider_id, model_id, typed.suite.seed, number],
    )?;
    let of_model = params![provider_id, model_id, KEPT];
    tx.execute(
        "DELETE FROM ability_receipts WHERE provider_id = ?1 AND model_id = ?2 AND receipt_number NOT IN
             (SELECT receipt_number FROM ability_receipts WHERE provider_id = ?1 AND model_id = ?2
              ORDER BY receipt_number DESC LIMIT ?3)",
        of_model,
    )?;
    let kept = tx.query_row(
        "SELECT count(*) FROM ability_receipts WHERE provider_id = ?1 AND model_id = ?2",
        params![provider_id, model_id],
        |row| row.get(0),
    )?;
    Ok(Recorded {
        receipt_sha256: digest(receipt),
        recorded_at,
        kept,
    })
}

/// One more than every number that stands anywhere, also a wrong one: then the new measurement is the newest, whatever was damaged.
fn next_number(tx: &Transaction<'_>) -> Result<i64> {
    let last: i64 = tx
        .query_row(
            "SELECT max(coalesce((SELECT max(receipt_number) FROM ability_receipts), 0),
                        coalesce((SELECT max(receipt_number) FROM ability_seeds), 0),
                        coalesce((SELECT seq FROM sqlite_sequence WHERE name = 'ability_receipts'), 0))",
            [],
            |row| row.get(0),
        )
        .map_err(unreadable)?;
    last.checked_add(1)
        .ok_or_else(|| damaged("has the largest number that there is"))
}

/// What is known about a model. A row that does not read is an error: it must not look like a model that nobody has measured.
pub fn standing(ledger: &Ledger, model: &ModelRef<'_>) -> Result<Standing> {
    ledger.read(|connection| standing_on(connection, model))
}

/// `standing`, in a transaction that the caller holds.
pub fn standing_in(tx: &Transaction<'_>, model: &ModelRef<'_>) -> Result<Standing> {
    standing_on(tx, model)
}

/// Lowers what the newest measurement of a model gives. It can only go down; more comes only from a new measurement.
pub fn lower_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    model: &ModelRef<'_>,
    level: u8,
    reason: &str,
) -> Result<Lowered> {
    let Standing::Measured(newest) = standing_on(tx, model)? else {
        return Err(LedgerError::NotFound(
            "a measurement of this model, so there is nothing to lower".into(),
        ));
    };
    if newest
        .lowered
        .as_ref()
        .is_some_and(|before| before.level <= level)
    {
        return Err(rule(
            "/level".into(),
            "it is as low already, and only a new measurement can raise it",
        ));
    }
    let lowered = Lowered {
        level,
        reason: reason.to_owned(),
        lowered_at: ledger.now(),
    };
    tx.execute(
        "INSERT INTO ability_lowered (receipt_number, level, reason, lowered_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (receipt_number) DO UPDATE SET level = ?2, reason = ?3, lowered_at = ?4",
        params![newest.number, lowered.level, lowered.reason, lowered.lowered_at],
    )?;
    tx.execute(
        "UPDATE ability_receipts SET lowered_sha256 = ?2 WHERE receipt_number = ?1",
        params![newest.number, mark_of(newest.number, &lowered)],
    )?;
    Ok(lowered)
}

/// Looks from the newest measurement of a model back to the one of this version. SQLite does not notice a wrong bit, so a row counts
/// only when all that is known twice says the same. A newer one that is damaged ends the search: it may have been the one that was
/// asked for. An older one does not matter, so a new measurement always helps.
fn standing_on(connection: &Connection, model: &ModelRef<'_>) -> Result<Standing> {
    let mut statement = connection.prepare(
        "SELECT r.receipt_number, r.model_version, r.quantization, r.receipt_json, r.measured_utc, r.recorded_at,
                r.lowered_sha256, l.level, l.reason, l.lowered_at
         FROM ability_receipts r LEFT JOIN ability_lowered l USING (receipt_number)
         WHERE r.provider_id = ?1 AND r.model_id = ?2 ORDER BY r.receipt_number DESC",
    )?;
    let mut rows = statement.query(params![model.provider_id, model.model_id])?;
    // Each measurement has left its seed too.
    let last: Option<i64> = connection
        .query_row(
            "SELECT max(receipt_number) FROM ability_seeds WHERE provider_id = ?1 AND model_id = ?2",
            params![model.provider_id, model.model_id],
            |row| row.get(0),
        )
        .map_err(unreadable)?;
    let mut newest = None;
    while let Some(row) = rows.next()? {
        let kept = Kept::of(row).map_err(unreadable)?;
        if newest.is_none() {
            newest = Some(kept.number);
            if last != newest {
                break;
            }
        }
        if let Some(found) = kept.checked(model)? {
            return Ok(Standing::Measured(Box::new(found)));
        }
    }
    if last != newest {
        return Err(damaged("is not the newest one that there was"));
    }
    Ok(if newest.is_some() {
        Standing::Another
    } else {
        Standing::Never
    })
}

/// A row of `ability_receipts` with what was lowered.
struct Kept {
    number: i64,
    version: String,
    quantization: Option<String>,
    text: String,
    measured_utc: String,
    recorded_at: String,
    mark: Option<String>,
    lowered: Option<Lowered>,
}

impl Kept {
    fn of(row: &Row<'_>) -> rusqlite::Result<Self> {
        let lowered = match row.get::<_, Option<u8>>(7)? {
            None => None,
            Some(level) => Some(Lowered {
                level,
                reason: row.get(8)?,
                lowered_at: row.get(9)?,
            }),
        };
        Ok(Self {
            number: row.get(0)?,
            version: row.get(1)?,
            quantization: row.get(2)?,
            text: row.get(3)?,
            measured_utc: row.get(4)?,
            recorded_at: row.get(5)?,
            mark: row.get(6)?,
            lowered,
        })
    }

    /// The measurement, or `None` when it belongs to another version of the model. It is an error when the row is damaged.
    fn checked(self, model: &ModelRef<'_>) -> Result<Option<Newest>> {
        let receipt = parse_stored(&self.text)?;
        check_contract("AbilityReceipt", &receipt)
            .map_err(|error| damaged(&format!("does not fit: {error}")))?;
        // One wrong bit in a number would give a right that nobody has earned.
        let typed: AbilityReceipt = serde_json::from_value(receipt.clone())
            .map_err(|error| damaged(&format!("does not fit: {error}")))?;
        check_version(&typed)
            .and_then(|()| check_counts(&typed))
            .map_err(|error| damaged(&format!("does not agree with itself: {error}")))?;
        let named = &typed.model;
        let is_its_own = named.provider_id.0.as_str() == model.provider_id
            && named.model_id.0.as_str() == model.model_id
            && named.version == self.version
            && named.quantization == self.quantization;
        if !is_its_own {
            return Err(damaged("belongs to another model"));
        }
        let time = receipt["measured_utc"].as_str().unwrap_or_default();
        if utc_input("/measured_utc", time).ok().as_ref() != Some(&self.measured_utc) {
            return Err(damaged("has two times"));
        }
        let mark = self.lowered.as_ref().map(|one| mark_of(self.number, one));
        if mark != self.mark {
            return Err(damaged("was lowered, and nobody can say how far"));
        }
        if self.version != model.version || self.quantization.as_deref() != model.quantization {
            return Ok(None);
        }
        Ok(Some(Newest {
            receipt,
            measured_utc: self.measured_utc,
            recorded_at: self.recorded_at,
            lowered: self.lowered,
            number: self.number,
        }))
    }
}

/// What the receipt keeps of its lowering.
fn mark_of(receipt_number: i64, lowered: &Lowered) -> String {
    let Lowered {
        level,
        reason,
        lowered_at,
    } = lowered;
    digest(
        &json!({"receipt_number": receipt_number, "level": level, "reason": reason, "lowered_at": lowered_at}),
    )
}

/// Only the server can name a revision. A version that the harness has made itself says so, because it proves less.
fn check_version(receipt: &AbilityReceipt) -> Result<()> {
    let model = &receipt.model;
    let is_right = match &model.revision {
        Some(revision) => *revision == model.version && !model.version.starts_with(UNREPORTED),
        None => model.version.starts_with(UNREPORTED),
    };
    if is_right {
        return Ok(());
    }
    Err(rule(
        "/model/version".into(),
        "it is the revision, or `unreported-` with a digest when the server names none",
    ))
}

/// Counts the attempts again. What a receipt says about itself must be exactly that.
fn check_counts(receipt: &AbilityReceipt) -> Result<()> {
    let mut exercises = BTreeSet::new();
    // Of each family: attempts, those that passed, and the highest number of an exercise.
    let mut counted: BTreeMap<String, (u32, u32, i64)> = BTreeMap::new();
    for (index, attempt) in receipt.attempts.iter().enumerate() {
        let family = name_of(&attempt.task_family)?;
        if !exercises.insert((family.clone(), attempt.exercise)) {
            return Err(rule(
                format!("/attempts/{index}/exercise"),
                "one exercise counts once",
            ));
        }
        if attempt.passed == attempt.why.is_some() {
            return Err(rule(
                format!("/attempts/{index}/why"),
                "an exercise that did not pass needs a reason, and one that passed has none",
            ));
        }
        let (attempts, passed, last) = counted.entry(family).or_default();
        *attempts += 1;
        *passed += u32::from(attempt.passed);
        *last = attempt.exercise.max(*last);
    }
    for (index, result) in receipt.results.iter().enumerate() {
        let Some((attempts, passed, last)) = counted.remove(&name_of(&result.task_family)?) else {
            return Err(rule(
                format!("/results/{index}/task_family"),
                "there is no attempt of this kind, or it is there twice",
            ));
        };
        let is_same = i64::from(attempts) == result.attempts
            && i64::from(passed) == result.passed
            && (lower_bound(passed, attempts) - result.lower_bound).abs() < SAME;
        if !is_same {
            return Err(rule(
                format!("/results/{index}"),
                "the attempts say something else",
            ));
        }
        if last + 1 != i64::from(attempts) {
            return Err(rule(
                format!("/results/{index}"),
                "an exercise before the last one is missing, and nobody knows how it went",
            ));
        }
    }
    if let Some(family) = counted.keys().next() {
        return Err(rule(
            "/results".into(),
            &format!("the result of {family} is missing"),
        ));
    }
    Ok(())
}

/// Exercises that a model has had before are no new ones.
fn check_seed(connection: &Connection, receipt: &AbilityReceipt) -> Result<()> {
    let model = &receipt.model;
    let is_used: bool = connection.query_row(
        "SELECT EXISTS (SELECT 1 FROM ability_seeds WHERE provider_id = ?1 AND model_id = ?2 AND seed = ?3)",
        params![
            model.provider_id.0.as_str(),
            model.model_id.0.as_str(),
            receipt.suite.seed
        ],
        |row| row.get(0),
    )?;
    if is_used {
        return Err(rule(
            "/suite/seed".into(),
            "this model has had the exercises of this seed before",
        ));
    }
    Ok(())
}

/// Every attempt is a run of its own that has ended, that worked with this model for a measurement on an exercise of its own, and that
/// proved nothing before. Gives the time when the first of them was made.
fn check_runs(connection: &Connection, receipt: &AbilityReceipt) -> Result<String> {
    let model = format!(
        "{}/{}",
        receipt.model.provider_id.0.as_str(),
        receipt.model.model_id.0.as_str()
    );
    let (mut runs, mut goals) = (BTreeSet::new(), BTreeSet::new());
    let mut oldest: Option<String> = None;
    for (index, attempt) in receipt.attempts.iter().enumerate() {
        let wrong = |message: &str| Err(rule(format!("/attempts/{index}/run_id"), message));
        if !runs.insert(attempt.run_id.0.as_str()) {
            return wrong("this run is there twice");
        }
        let run = match load(connection, attempt.run_id.0.as_str()) {
            Err(LedgerError::NotFound(_)) => return wrong("there is no such run"),
            found => found?,
        };
        if !is_terminal(run.state) {
            return wrong("this run has not ended");
        }
        if attempt.passed && run.state != RunState::Succeeded {
            return wrong("this run did not succeed, so its exercise cannot have passed");
        }
        let session = sessions::load_on(connection, &run.session_id)?;
        if session.surface != Surface::Eval || session.project_id.as_deref() != Some(PROJECT) {
            return wrong("this run was no measurement of a model");
        }
        if session.model_profile != model {
            return wrong("this run worked with another model");
        }
        let versions = versions_of(connection, attempt.run_id.0.as_str())?;
        if versions.is_empty() || versions.iter().any(|one| *one != receipt.model.version) {
            return wrong("this run did not work with this version of the model");
        }
        let is_used: bool = connection.query_row(
            "SELECT EXISTS (SELECT 1 FROM ability_runs WHERE run_id = ?1)",
            [attempt.run_id.0.as_str()],
            |row| row.get(0),
        )?;
        if is_used {
            return wrong("this run belongs to an earlier measurement");
        }
        if !goals.insert(run.contract.goal) {
            return wrong("another attempt had the same exercise");
        }
        if oldest.as_ref().is_none_or(|time| run.created_at < *time) {
            oldest = Some(run.created_at);
        }
    }
    oldest.ok_or_else(|| rule("/attempts".into(), "there is no attempt"))
}

/// The versions of the model that a run has written down, one each time that it began to work. Such an event is never thinned out.
fn versions_of(connection: &Connection, run_id: &str) -> Result<Vec<Value>> {
    let mut statement = connection.prepare(
        "SELECT payload_json FROM stream_events WHERE run_id = ?1 AND event_type = 'status' ORDER BY run_seq",
    )?;
    let rows = statement.query_map([run_id], |row| row.get::<_, String>(0))?;
    let mut versions = Vec::new();
    for text in rows {
        let event = parse_stored(&text?)?;
        let payload = &event["payload"];
        if payload["phase"] == "setup" {
            versions.push(payload["model_version"].clone());
        }
    }
    Ok(versions)
}

/// The name of a family as the contract writes it.
fn name_of(family: &AbilityFamily) -> Result<String> {
    match serde_json::to_value(family) {
        Ok(Value::String(name)) => Ok(name),
        other => Err(LedgerError::Internal(format!("a family is {other:?}"))),
    }
}

fn damaged(what: &str) -> LedgerError {
    LedgerError::Corrupt(format!("the stored measurement of a model {what}"))
}

fn rule(path: String, message: &str) -> LedgerError {
    LedgerError::ContractRule {
        path,
        message: message.into(),
    }
}
