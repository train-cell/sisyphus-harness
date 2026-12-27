//! The last good state and the way back to it (plan §10.4 "Drift check", Appendix J4). Many small losses can hide inside the noise of the
//! single comparisons, so the live versions of all parts together are compared with the last state that passed the full suites.
//!
//! A state is a list of parts with the digest of the version that was live, and it is kept with its own digest. One that does not read is
//! an error, and then nothing goes on by itself.

use crate::codec::{canonical, digest, parse_stored, written};
use crate::error::{LedgerError, Result, is_unreadable};
use crate::evolution::brake;
use crate::evolution::gate;
use crate::evolution::rollout::is_over;
use crate::journal;
use crate::ledger::Ledger;
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// Each part with the digest of its live version.
pub type Items = BTreeMap<String, String>;

/// The digest under which a state is known.
#[must_use]
pub fn digest_of(items: &Items) -> String {
    digest(&json!(items))
}

/// Why a state counts as good.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// It was there before the first change.
    First,
    /// It was not worse than the last good state in the full suites.
    DriftCheck,
    /// The owner has gone back to it, or has said that it is good.
    Owner,
}

impl Why {
    const fn word(self) -> &'static str {
        match self {
            Self::First => "first",
            Self::DriftCheck => "drift_check",
            Self::Owner => "owner",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GoodState {
    pub state_id: String,
    pub why: Why,
    pub items: Items,
    /// The newest end of a change that it contains.
    pub through: i64,
    pub experiment_id: Option<String>,
    pub made_at: String,
}

/// The newest good state.
pub fn newest_on(connection: &Connection) -> Result<Option<GoodState>> {
    let sql = "SELECT state_id FROM good_states ORDER BY state_number DESC LIMIT 1";
    let id: Option<String> = connection.query_row(sql, [], |row| row.get(0)).optional()?;
    id.map(|id| load_on(connection, &id)).transpose()
}

pub fn load_on(connection: &Connection, state_id: &str) -> Result<GoodState> {
    let found: Option<(String, String, String, i64, Option<String>, String)> = connection
        .query_row(
            "SELECT why, items_json, items_sha256, through, experiment_id, made_at FROM good_states WHERE state_id = ?1",
            [state_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .optional()?;
    let (why, items, sha256, through, experiment_id, made_at) =
        found.ok_or_else(|| LedgerError::NotFound(format!("the state {state_id}")))?;
    let items = parse_stored(&items)?;
    if digest(&items) != sha256 {
        return Err(LedgerError::Corrupt(format!(
            "the state {state_id} was changed outside of this program"
        )));
    }
    let broken = |error: serde_json::Error| LedgerError::Corrupt(error.to_string());
    Ok(GoodState {
        state_id: state_id.to_owned(),
        why: serde_json::from_value(Value::String(why)).map_err(broken)?,
        items: serde_json::from_value(items).map_err(broken)?,
        through,
        experiment_id,
        made_at,
    })
}

/// Keeps what is live now as good.
pub fn keep_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    why: Why,
    items: &Items,
    experiment_id: Option<&str>,
) -> Result<GoodState> {
    let state_id = ledger.new_id("good");
    let items = json!(items);
    tx.execute(
        "INSERT INTO good_states (state_id, why, items_json, items_sha256, through, experiment_id, made_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            state_id,
            why.word(),
            canonical(&items),
            digest(&items),
            brake::newest_end(tx)?,
            experiment_id,
            ledger.now()
        ],
    )?;
    load_on(tx, &state_id)
}

/// The changes that came into use after a state and still are. A merged change of the core is none of them: a state is made of parts of the
/// store, so no comparison shows that one and no way back takes it along.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Since {
    /// The newest first.
    pub changes: Vec<String>,
    /// So many of them that nobody has decided about.
    pub automatic: i64,
    /// The measured differences in success of all of them together. Below zero is worse.
    pub success: f64,
}

pub fn since_on(connection: &Connection, state: &GoodState) -> Result<Since> {
    let mut statement = connection.prepare_cached(
        "SELECT e.candidate_id, coalesce(r.decided_by, 'owner') FROM change_ends e JOIN evolution_candidates c USING (candidate_id)
         LEFT JOIN rollouts r USING (candidate_id)
         WHERE e.end_number > ?1 AND e.outcome IN ('promoted', 'taught') AND c.status = 'promoted'
           AND coalesce(c.trust_ring, '') <> 'ring_1'
         ORDER BY e.end_number DESC",
    )?;
    let rows = statement.query_map([state.through], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut since = Since::default();
    for row in rows {
        let (candidate_id, decided_by) = row?;
        since.automatic += i64::from(decided_by == "automatic");
        since.success += measured(connection, &candidate_id)?;
        since.changes.push(candidate_id);
    }
    Ok(since)
}

/// The difference in success that the gate has seen, or nothing for a change that it has not measured. A word that does not read counts as the
/// loss of everything: nothing goes on by itself then, and the owner can still see the way back.
fn measured(connection: &Connection, candidate_id: &str) -> Result<f64> {
    let said = match gate::latest_on(connection, candidate_id) {
        Err(error) if is_unreadable(&error) => return Ok(-1.0),
        said => said?.unwrap_or_default(),
    };
    let checks = said["checks"].as_array().map_or(&[][..], Vec::as_slice);
    let found = checks.iter().find(|check| check["check"] == "regression");
    Ok(found
        .and_then(|check| check["value"].as_f64())
        .unwrap_or(0.0))
}

/// Why the live state has to be compared with the last good one now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Due {
    /// So many changes came into use without anybody deciding.
    Promotions,
    /// The last good state is old, and there were changes since.
    Days,
    /// The small measured losses add up.
    Losses,
}

/// The rules for the check, from `policy/promotion.json`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct When {
    pub promotions: i64,
    pub days: i64,
    pub most_lost: f64,
}

#[must_use]
pub fn due(state: &GoodState, since: &Since, when: &When, now_ms: i64) -> Option<Due> {
    if since.changes.is_empty() {
        None
    } else if since.success < -when.most_lost {
        Some(Due::Losses)
    } else if since.automatic >= when.promotions {
        Some(Due::Promotions)
    } else if is_over(Some(&state.made_at), when.days, now_ms) {
        Some(Due::Days)
    } else {
        None
    }
}

/// How the live parts together compared with a good state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Compared {
    pub experiment_id: String,
    pub verdict: Verdict,
    pub code: String,
    /// Why, in words.
    pub reason: String,
    /// The difference in success. Below zero is worse.
    pub difference: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Fine,
    Worse,
    /// Nothing goes on by itself until the owner has said something, or other versions are live.
    Undecided,
}

impl Verdict {
    const fn word(self) -> &'static str {
        match self {
            Self::Fine => "fine",
            Self::Worse => "worse",
            Self::Undecided => "undecided",
        }
    }
}

/// Keeps what a comparison has shown. The first answer about the same two states is the only one.
pub fn note_compared_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    state_id: &str,
    live_sha256: &str,
    found: &Compared,
) -> Result<()> {
    tx.execute(
        "INSERT INTO drift_checks (state_id, live_sha256, experiment_id, verdict, code, reason, difference, decided_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            state_id,
            live_sha256,
            found.experiment_id,
            found.verdict.word(),
            found.code,
            found.reason,
            found.difference,
            ledger.now()
        ],
    )?;
    Ok(())
}

/// What is known about these two states already.
pub fn compared(ledger: &Ledger, state_id: &str, live_sha256: &str) -> Result<Option<Compared>> {
    ledger.read(|connection| {
        let found: Option<(String, String, String, String, Option<f64>)> = connection
            .query_row(
                "SELECT experiment_id, verdict, code, reason, difference FROM drift_checks WHERE state_id = ?1 AND live_sha256 = ?2",
                [state_id, live_sha256],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .optional()?;
        let Some((experiment_id, verdict, code, reason, difference)) = found else {
            return Ok(None);
        };
        let verdict = serde_json::from_value(Value::String(verdict))
            .map_err(|error| LedgerError::Corrupt(error.to_string()))?;
        Ok(Some(Compared {
            experiment_id,
            verdict,
            code,
            reason,
            difference,
        }))
    })
}

/// `due`, from the newest state. Without a state nothing was changed yet.
pub fn due_on(connection: &Connection, when: &When, now_ms: i64) -> Result<Option<Due>> {
    let Some(state) = newest_on(connection)? else {
        return Ok(None);
    };
    Ok(due(&state, &since_on(connection, &state)?, when, now_ms))
}

/// `newest_on`, for whoever holds no connection.
pub fn newest(ledger: &Ledger) -> Result<Option<GoodState>> {
    ledger.read(newest_on)
}

/// What the newest good state is, what came after it, and whether both have to be compared now.
pub fn standing(ledger: &Ledger, when: &When) -> Result<Option<(GoodState, Since, Option<Due>)>> {
    let now_ms = ledger.now_ms();
    ledger.read(|connection| {
        let Some(state) = newest_on(connection)? else {
            return Ok(None);
        };
        let since = since_on(connection, &state)?;
        let due = due(&state, &since, when, now_ms);
        Ok(Some((state, since, due)))
    })
}

// ---------- the way back ----------

/// Why everything goes back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Owner,
    /// The live versions together were worse than the last good state.
    DriftCheck,
}

impl Reason {
    const fn word(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::DriftCheck => "drift_check",
        }
    }
}

/// One part that goes back. `None` is a part that is not there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Step {
    pub artifact_id: String,
    pub from_sha256: Option<String>,
    pub to_sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Restore {
    pub restore_id: String,
    pub state_id: String,
    pub why: Reason,
    pub steps: Vec<Step>,
}

/// What has to move so that the parts are as in this state. What came after it goes. The owner also gets back what was taken away since,
/// and nobody else does: an undo of the owner is no loss that has to be repaired.
pub fn steps_on(
    connection: &Connection,
    state: &GoodState,
    live: &Items,
    is_for_the_owner: bool,
) -> Result<Vec<Step>> {
    let names: std::collections::BTreeSet<&String> =
        state.items.keys().chain(live.keys()).collect();
    let mut steps = Vec::new();
    for name in names {
        let (good, now) = (state.items.get(name), live.get(name));
        if good == now {
            continue;
        }
        let came_since = match good {
            None => true,
            Some(good) => {
                let line = journal::line_on(connection, name)?;
                now.is_some() && line.iter().any(|one| one.sha256 == *good)
            }
        };
        if came_since || is_for_the_owner {
            steps.push(Step {
                artifact_id: name.clone(),
                from_sha256: now.cloned(),
                to_sha256: good.cloned(),
            });
        }
    }
    Ok(steps)
}

/// Writes the way back down before the first part moves, with the reason at every change that goes.
pub fn begin_restore_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    state: &GoodState,
    why: Reason,
    steps: &[Step],
) -> Result<Restore> {
    let text = match why {
        Reason::Owner => "the owner went back to the last good state",
        Reason::DriftCheck => "all changes since the last good state were worse than it together",
    };
    for step in steps {
        for one in journal::line_on(tx, &step.artifact_id)?.iter().rev() {
            if step.to_sha256.as_ref() == Some(&one.sha256) {
                break;
            }
            // A version that a person has put there has no change, and nothing is said about it.
            if let Some(id) = &one.candidate_id {
                let to = step.to_sha256.as_deref();
                crate::evolution::rollout::intend_undo_in(tx, id, text, to, None)?;
            }
        }
    }
    let restore = Restore {
        restore_id: ledger.new_id("restore"),
        state_id: state.state_id.clone(),
        why,
        steps: steps.to_vec(),
    };
    tx.execute(
        "INSERT INTO restores (restore_id, state_id, why, plan_json, begun_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            restore.restore_id,
            restore.state_id,
            why.word(),
            canonical(&json!(steps)),
            ledger.now()
        ],
    )?;
    Ok(restore)
}

/// A way back that has begun and is not at its end. Whoever finds one goes on with it.
pub fn open_restore_on(connection: &Connection) -> Result<Option<Restore>> {
    let sql = "SELECT restore_id, state_id, why, plan_json FROM restores WHERE ended_at IS NULL ORDER BY rowid LIMIT 1";
    connection
        .query_row(sql, [], |row| Ok(read_restore(row)))
        .optional()?
        .transpose()
}

fn read_restore(row: &Row<'_>) -> Result<Restore> {
    let broken = |error: serde_json::Error| LedgerError::Corrupt(error.to_string());
    Ok(Restore {
        restore_id: row.get(0)?,
        state_id: row.get(1)?,
        why: serde_json::from_value(Value::String(row.get(2)?)).map_err(broken)?,
        steps: serde_json::from_value(parse_stored(&row.get::<_, String>(3)?)?).map_err(broken)?,
    })
}

/// The open ways back that nobody can go on with, by their place in the table, and who wanted each of them.
pub fn unreadable_on(connection: &Connection) -> Result<Vec<(i64, Reason)>> {
    let mut statement = connection.prepare(
        "SELECT restore_id, state_id, why, plan_json, rowid FROM restores WHERE ended_at IS NULL ORDER BY rowid",
    )?;
    let open = statement.query_map([], |row| {
        let is_from_the_owner = written(row, 2)?.as_deref() == Some(Reason::Owner.word());
        let why = if is_from_the_owner {
            Reason::Owner
        } else {
            Reason::DriftCheck
        };
        Ok((row.get(4)?, why, read_restore(row).is_err()))
    })?;
    let open: Vec<(i64, Reason, bool)> = open.collect::<rusqlite::Result<_>>()?;
    let unreadable = open
        .into_iter()
        .filter(|(.., is_unreadable)| *is_unreadable);
    Ok(unreadable.map(|(number, why, _)| (number, why)).collect())
}

/// Ends the ways back that do not read, in the transaction that begins the next one, and says how many they were. The new plan is made from
/// what is live, so it holds whatever they have left undone.
pub fn end_unreadable_in(ledger: &Ledger, tx: &Transaction<'_>) -> Result<usize> {
    let unreadable = unreadable_on(tx)?;
    let result = canonical(&json!({"code": "ERR_LEDGER_CORRUPT"}));
    for (number, _) in &unreadable {
        tx.execute(
            "UPDATE restores SET result_json = ?2, ended_at = ?3 WHERE rowid = ?1",
            params![number, result, ledger.now()],
        )?;
    }
    Ok(unreadable.len())
}

/// `open_restore_on`, for whoever holds no connection.
pub fn open_restore(ledger: &Ledger) -> Result<Option<Restore>> {
    ledger.read(open_restore_on)
}

pub fn end_restore_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    restore_id: &str,
    result: &Value,
) -> Result<()> {
    tx.execute(
        "UPDATE restores SET result_json = ?2, ended_at = ?3 WHERE restore_id = ?1 AND ended_at IS NULL",
        params![restore_id, canonical(result), ledger.now()],
    )?;
    Ok(())
}
