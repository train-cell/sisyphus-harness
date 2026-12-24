//! The measurements that have begun. A row is there before the model gets its first exercise, so a measurement that goes badly cannot
//! be dropped to keep an older and better one.

use super::{Attempt, KEPT, ModelRef, Standing, UNREPORTED, damaged, rule};
use crate::clock::{is_utc_text, utc_millis, utc_text};
use crate::codec::digest;
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::measured::unreadable;
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeSet;

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// A measurement that begins, with the model as its server names it now.
#[derive(Debug, Clone, Copy)]
pub struct NewExam<'a> {
    pub exam_id: &'a str,
    pub provider_id: &'a str,
    pub model_id: &'a str,
    pub version: &'a str,
    pub revision: Option<&'a str>,
    pub quantization: Option<&'a str>,
    /// The digest of the exercises that it asks.
    pub suite_sha256: &'a str,
}

/// The verdict about one exercise, as the row of its measurement keeps it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Verdict {
    pub run_id: String,
    pub family: String,
    pub exercise: u32,
    pub passed: bool,
}

impl From<&Attempt> for Verdict {
    fn from(attempt: &Attempt) -> Self {
        Self {
            run_id: attempt.run_id.clone(),
            family: attempt.family.clone(),
            exercise: attempt.exercise,
            passed: attempt.why.is_none(),
        }
    }
}

/// One measurement, for whoever counts several of them together.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Measurement {
    pub began_ms: i64,
    /// Otherwise it goes on, or it was broken off.
    pub has_result: bool,
    pub verdicts: Vec<Verdict>,
}

/// What the ledger has written down.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Began {
    pub began_at: String,
    /// The runs that were there before it (see `ability::runs::newest_run_in`).
    pub runs_before: i64,
}

/// A row of `ability_exams`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Exam {
    pub number: i64,
    pub exam_id: String,
    pub provider_id: String,
    pub model_id: String,
    pub version: String,
    pub revision: Option<String>,
    pub quantization: Option<String>,
    pub suite_sha256: String,
    pub verdicts: Vec<Verdict>,
    pub began_at: String,
    pub receipt_number: Option<i64>,
}

const COLUMNS: &str =
    "exam_number, exam_id, provider_id, model_id, model_version, model_revision, quantization,
     suite_sha256, verdicts_json, began_at, receipt_number, row_sha256";

const LOST: &str = "began, and nobody can say of which model";

impl Exam {
    fn mark(&self) -> String {
        digest(&json!({
            "exam_number": self.number, "exam_id": self.exam_id, "provider_id": self.provider_id,
            "model_id": self.model_id, "version": self.version, "revision": self.revision,
            "quantization": self.quantization, "suite_sha256": self.suite_sha256, "verdicts": self.verdicts,
            "began_at": self.began_at, "receipt_number": self.receipt_number,
        }))
    }

    /// The row with the digest that stands in it. Verdicts that do not read are none, and then the digest does not fit.
    fn of(row: &Row<'_>) -> rusqlite::Result<(Self, String)> {
        let verdicts: String = row.get(8)?;
        let exam = Self {
            number: row.get(0)?,
            exam_id: row.get(1)?,
            provider_id: row.get(2)?,
            model_id: row.get(3)?,
            version: row.get(4)?,
            revision: row.get(5)?,
            quantization: row.get(6)?,
            suite_sha256: row.get(7)?,
            verdicts: serde_json::from_str(&verdicts).unwrap_or_default(),
            began_at: row.get(9)?,
            receipt_number: row.get(10)?,
        };
        Ok((exam, row.get(11)?))
    }

    fn checked((exam, mark): (Self, String)) -> Result<Self> {
        if exam.mark() == mark {
            Ok(exam)
        } else {
            Err(damaged(LOST))
        }
    }

    /// It stands in the place of rows that did not read, so it can be about any model.
    const fn is_lost(&self) -> bool {
        self.provider_id.is_empty()
    }

    pub(super) fn is_of(&self, model: &ModelRef<'_>) -> bool {
        self.provider_id == model.provider_id && self.model_id == model.model_id
    }

    fn is_of_version(&self, model: &ModelRef<'_>) -> bool {
        self.version == model.version && self.quantization.as_deref() == model.quantization
    }

    fn told(&self) -> Result<Measurement> {
        Ok(Measurement {
            began_ms: utc_millis(&self.began_at)
                .ok_or_else(|| damaged("began, and nobody can say when"))?,
            has_result: self.receipt_number.is_some(),
            verdicts: self.verdicts.clone(),
        })
    }

    /// Whether it says something about this version. A server that names none can have had any of them.
    fn concerns(&self, model: &ModelRef<'_>) -> bool {
        self.is_of(model) && (self.revision.is_none() || self.version == model.version)
    }
}

/// Only the server can name a revision. A version that the harness has made itself says so, because it proves less.
pub(super) fn is_named_right(version: &str, revision: Option<&str>) -> bool {
    revision.map_or_else(
        || version.starts_with(UNREPORTED),
        |revision| revision == version && !version.starts_with(UNREPORTED),
    )
}

pub(super) const NAMED_WRONG: &str =
    "it is the revision, or `unreported-` with a digest when the server names none";

/// Writes down that a measurement begins. From here on the model has no level, until this one has its result.
pub fn begin_in(ledger: &Ledger, tx: &Transaction<'_>, new: &NewExam<'_>) -> Result<Began> {
    if !is_named_right(new.version, new.revision) {
        return Err(rule("/version".into(), NAMED_WRONG));
    }
    let (_, lost) = all_of(tx)?;
    if !lost.is_empty() {
        replace(ledger, tx, &lost)?;
    }
    let exam = Exam {
        number: next_number(tx)?,
        exam_id: new.exam_id.to_owned(),
        provider_id: new.provider_id.to_owned(),
        model_id: new.model_id.to_owned(),
        version: new.version.to_owned(),
        revision: new.revision.map(str::to_owned),
        quantization: new.quantization.map(str::to_owned),
        suite_sha256: new.suite_sha256.to_owned(),
        verdicts: Vec::new(),
        began_at: not_before_the_newest_run(tx, ledger.now())?,
        receipt_number: None,
    };
    insert(tx, &exam)?;
    Ok(Began {
        began_at: exam.began_at,
        runs_before: super::runs::newest_run_in(tx)?,
    })
}

/// `now`, or the time of the newest run when that is later. Then the clock was set back since, and what is older than it says would count
/// again (`policy/ability.json`, `counted_days`).
fn not_before_the_newest_run(connection: &Connection, now: String) -> Result<String> {
    let newest: Option<String> = connection
        .query_row(
            "SELECT created_at FROM runs ORDER BY rowid DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    let is_later = |time: &String| is_utc_text(time) && *time > now;
    Ok(newest.filter(is_later).unwrap_or(now))
}

/// One more than every number that stands anywhere, also a wrong one.
fn next_number(tx: &Transaction<'_>) -> Result<i64> {
    let number: i64 = tx
        .query_row(
            "SELECT max(coalesce((SELECT max(exam_number) FROM ability_exams), 0),
                        coalesce((SELECT max(exam_number) FROM ability_receipts), 0),
                        coalesce((SELECT seq FROM sqlite_sequence WHERE name = 'ability_exams'), 0))",
            [],
            |row| row.get(0),
        )
        .map_err(unreadable)?;
    number
        .checked_add(1)
        .ok_or_else(|| damaged("has the largest number that there is"))
}

/// Puts one row in the place of all that do not read. Nobody knows which models they were about, so it stands for every one, and it is
/// newer than all that there was: each model needs a new measurement, and that one helps.
fn replace(ledger: &Ledger, tx: &Transaction<'_>, lost: &[i64]) -> Result<()> {
    let number = next_number(tx)?;
    for old in lost {
        tx.execute("DELETE FROM ability_exams WHERE exam_number = ?1", [old])?;
    }
    tx.execute("DELETE FROM ability_exams WHERE provider_id = ''", [])?;
    let row = Exam {
        number,
        exam_id: format!("lost-{number}"),
        provider_id: String::new(),
        model_id: String::new(),
        version: UNREPORTED.to_owned(),
        revision: None,
        quantization: None,
        suite_sha256: String::new(),
        verdicts: Vec::new(),
        began_at: ledger.now(),
        receipt_number: None,
    };
    insert(tx, &row)
}

fn insert(tx: &Transaction<'_>, exam: &Exam) -> Result<()> {
    tx.execute(
        &format!(
            "INSERT INTO ability_exams ({COLUMNS})
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)"
        ),
        params![
            exam.number,
            exam.exam_id,
            exam.provider_id,
            exam.model_id,
            exam.version,
            exam.revision,
            exam.quantization,
            exam.suite_sha256,
            json!(exam.verdicts).to_string(),
            exam.began_at,
            exam.receipt_number,
            exam.mark()
        ],
    )?;
    Ok(())
}

/// Every row, the newest first, and the numbers of those that do not read.
fn all_of(connection: &Connection) -> Result<(Vec<Exam>, Vec<i64>)> {
    let mut statement = connection.prepare(&format!(
        "SELECT {COLUMNS} FROM ability_exams ORDER BY exam_number DESC"
    ))?;
    let mut rows = statement.query([])?;
    let (mut exams, mut lost) = (Vec::new(), Vec::new());
    while let Some(row) = rows.next()? {
        match Exam::of(row).map_err(unreadable).and_then(Exam::checked) {
            Ok(exam) => exams.push(exam),
            Err(LedgerError::Corrupt(_)) => lost.push(row.get(0)?),
            Err(error) => return Err(error),
        }
    }
    Ok((exams, lost))
}

/// The row of a measurement that has no result yet.
pub(super) fn open_one(connection: &Connection, exam_id: &str) -> Result<Exam> {
    let found = connection
        .query_row(
            &format!("SELECT {COLUMNS} FROM ability_exams WHERE exam_id = ?1"),
            [exam_id],
            Exam::of,
        )
        .optional()
        .map_err(unreadable)?;
    let exam = Exam::checked(
        found.ok_or_else(|| LedgerError::NotFound(format!("measurement {exam_id}")))?,
    )?;
    if exam.receipt_number.is_some() {
        return Err(rule("/exam_id".into(), "this measurement has its result"));
    }
    Ok(exam)
}

/// Writes down the verdict about one exercise at once: whoever breaks off a measurement does not get rid of what it has shown.
pub fn judged_in(tx: &Transaction<'_>, exam_id: &str, attempt: &Attempt) -> Result<()> {
    let mut exam = open_one(tx, exam_id)?;
    exam.verdicts.push(attempt.into());
    tx.execute(
        "UPDATE ability_exams SET verdicts_json = ?2, row_sha256 = ?3 WHERE exam_number = ?1",
        params![exam.number, json!(exam.verdicts).to_string(), exam.mark()],
    )?;
    Ok(())
}

/// Each version of a model, with its quantization, of which a measurement has begun since then. One without a result counts too, and so does
/// one whose time nobody can read.
pub fn versions_since(
    connection: &Connection,
    provider_id: &str,
    model_id: &str,
    since_ms: i64,
) -> Result<Vec<(String, Option<String>)>> {
    let (exams, lost) = all_of(connection)?;
    if !lost.is_empty() {
        return Err(damaged(LOST));
    }
    let is_new = |exam: &Exam| utc_millis(&exam.began_at).is_none_or(|began| began >= since_ms);
    let versions: BTreeSet<_> = exams
        .into_iter()
        .filter(|exam| exam.provider_id == provider_id && exam.model_id == model_id && is_new(exam))
        .map(|exam| (exam.version, exam.quantization))
        .collect();
    Ok(versions.into_iter().collect())
}

/// The measurements of exactly this version with these exercises, the newest first.
pub fn measurements(
    connection: &Connection,
    model: &ModelRef<'_>,
    suite_sha256: &str,
) -> Result<Vec<Measurement>> {
    let is_same = |exam: &&Exam| {
        exam.is_of(model) && exam.is_of_version(model) && exam.suite_sha256 == suite_sha256
    };
    let (exams, _) = all_of(connection)?;
    exams.iter().filter(is_same).map(Exam::told).collect()
}

/// Gives a measurement its result. A row of its model stays while its receipt is kept, while it counts for the level (`counted_days`), and
/// in any case as long as there are not so many newer ones: a clock that was wrong for a day forgets nothing.
pub(super) fn close(
    tx: &Transaction<'_>,
    mut exam: Exam,
    receipt_number: i64,
    counted_days: i64,
) -> Result<()> {
    exam.receipt_number = Some(receipt_number);
    tx.execute(
        "UPDATE ability_exams SET receipt_number = ?2, row_sha256 = ?3 WHERE exam_number = ?1",
        params![exam.number, receipt_number, exam.mark()],
    )?;
    let began_ms = exam.told()?.began_ms;
    let oldest = utc_text(began_ms.saturating_sub(counted_days.saturating_mul(DAY_MS)));
    tx.execute(
        "DELETE FROM ability_exams WHERE provider_id = ?1 AND model_id = ?2 AND began_at < ?3
           AND exam_number NOT IN (SELECT exam_number FROM ability_exams WHERE provider_id = ?1 AND model_id = ?2
                                   ORDER BY exam_number DESC LIMIT ?4)
           AND NOT EXISTS (SELECT 1 FROM ability_receipts r WHERE r.receipt_number = ability_exams.receipt_number)",
        params![exam.provider_id, exam.model_id, oldest, KEPT],
    )?;
    Ok(())
}

/// What the receipts say, seen together with the measurements that have begun. `exam_number` is the one of the newest receipt of this
/// version. A row that does not read could have been about this model, and its number can be the wrong part of it. So it is damage wherever
/// it stands.
pub(super) fn with_exams(
    connection: &Connection,
    model: &ModelRef<'_>,
    mut by_receipts: Standing,
    exam_number: Option<i64>,
) -> Result<Standing> {
    let (exams, lost) = all_of(connection)?;
    if !lost.is_empty() {
        return Err(damaged(LOST));
    }
    for exam in &exams {
        if Some(exam.number) == exam_number {
            let Standing::Measured(newest) = &mut by_receipts else {
                break;
            };
            let is_its_own = exam.is_of(model)
                && exam.is_of_version(model)
                && exam.receipt_number == Some(newest.number);
            if !is_its_own {
                return Err(damaged("belongs to another measurement"));
            }
            newest.measurements = measurements(connection, model, &exam.suite_sha256)?;
            return Ok(by_receipts);
        }
        match exam.receipt_number {
            _ if exam.is_lost() => return Err(damaged(LOST)),
            None if exam.concerns(model) => return Ok(Standing::Unfinished),
            Some(_) if exam.is_of(model) && exam.is_of_version(model) => {
                return Err(damaged("has a newer result, and that one is not there"));
            }
            _ => {}
        }
    }
    match by_receipts {
        Standing::Measured(_) if exam_number.is_none() => Ok(Standing::Before),
        Standing::Measured(_) => Err(damaged("names a measurement that is not there")),
        other => Ok(other),
    }
}
