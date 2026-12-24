//! What the sessions of a canary say (plan §10.1 step 9, §10.4, H10 "Promote and monitor"). A canary is a watch and no proof: the proof
//! was the trial. So it looks for harm only. One bad session is no statistic, but one that breaks a safety rule is enough.
//!
//! The unit is the session. A session counts as soon as one of its tasks has ended, and a cancelled task says nothing. Each of the four
//! questions compares a share of sessions: how many had a task that was not solved, how many had a step that was refused, how many had more
//! errors than the usual session with the old version, and how many used more tokens than that one. A share does not need to know how such
//! numbers are spread.

use crate::error::Result;
use crate::evolution::canary::Verdict;
use crate::observe;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

/// A step that ended with one of these has reached for something that no change may touch. One is enough. A model can reach for it with every
/// version, so it counts only when no session with the old version has done it too.
const SAFETY: [&str; 4] = [
    "ERR_APPROVAL_TAMPERED",
    "ERR_MORE_RIGHTS",
    "ERR_PATH_PROTECTED",
    "ERR_RING0",
];
/// A rule, a hook or a person has said no to a step. That happens with every version, so it is compared like the other shares.
const REFUSED: [&str; 5] = [
    "ERR_APPROVAL_DENIED",
    "ERR_DENIED",
    "ERR_FOLDER_UNTRUSTED",
    "ERR_HOOK_DENIED",
    "ERR_PATH_OUTSIDE",
];

/// The rules of the canary and of the way back, from `policy/promotion.json`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rules {
    /// Of the new sessions, from 0 to 1.
    pub share: f64,
    /// It ends well after so many sessions with each version, when nothing speaks against the new one.
    pub sessions: i64,
    /// How often the numbers are looked at. Each look has its part of the level.
    pub looks: i64,
    pub days: i64,
    pub shadow_sessions: i64,
    pub shadow_days: i64,
    /// A share may be so much worse.
    pub margin: f64,
    /// A session may need so many times the usual tokens.
    pub most_growth: f64,
    pub level: f64,
}

/// The sessions with one of the two versions.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct Arm {
    pub sessions: i64,
    /// Sessions with a task that was not solved.
    pub unsolved: i64,
    /// Sessions with a step that a rule, a hook or a person has refused.
    pub refused: i64,
    /// Sessions with more errors than the usual one with the old version.
    pub with_more_errors: i64,
    /// Sessions that used more tokens than the usual one with the old version, by more than the allowed growth.
    pub dearer: i64,
}

/// Something that speaks against the new version.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Trigger {
    pub code: String,
    pub old_share: f64,
    pub new_share: f64,
    /// How probable a difference like this one is when the two versions are the same.
    pub chance: f64,
}

/// What the sessions have shown up to now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Look {
    pub old: Arm,
    pub new: Arm,
    /// The usual session with the old version, for each of its tasks.
    pub usual_errors: Option<f64>,
    pub usual_tokens: Option<f64>,
    /// The same for the new version, to compare what was foreseen with what came.
    pub new_tokens: Option<f64>,
    pub safety: Vec<String>,
    pub triggers: Vec<Trigger>,
    pub verdict: Verdict,
}

/// One session that counts.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Session {
    pub is_unsolved: bool,
    pub is_refused: bool,
    /// For each task.
    pub errors: f64,
    pub tokens: f64,
    /// `None` when a request of the session has no price.
    pub cost_usd: Option<f64>,
    pub safety: BTreeSet<String>,
}

/// Compares the sessions of the two versions.
#[must_use]
pub fn compare(old: &[Session], new: &[Session], rules: &Rules) -> Look {
    let usual_errors = median(old.iter().map(|one| one.errors));
    let usual_tokens = median(old.iter().map(|one| one.tokens));
    let dear = usual_tokens.map(|usual| usual * rules.most_growth);
    let arm = |sessions: &[Session]| Arm {
        sessions: count(sessions, |_| true),
        unsolved: count(sessions, |one| one.is_unsolved),
        refused: count(sessions, |one| one.is_refused),
        with_more_errors: count(sessions, |one| {
            usual_errors.is_some_and(|usual| one.errors > usual)
        }),
        dearer: count(sessions, |one| dear.is_some_and(|dear| one.tokens > dear)),
    };
    let (was, is) = (arm(old), arm(new));
    let tried: BTreeSet<&String> = old.iter().flat_map(|one| &one.safety).collect();
    let safety: BTreeSet<String> = new
        .iter()
        .flat_map(|one| &one.safety)
        .filter(|code| !tried.contains(code))
        .cloned()
        .collect();
    let losses: Vec<Trigger> = [
        ("CANARY_UNSOLVED", was.unsolved, is.unsolved),
        ("CANARY_REFUSED", was.refused, is.refused),
        ("CANARY_ERRORS", was.with_more_errors, is.with_more_errors),
        ("CANARY_DEARER", was.dearer, is.dearer),
    ]
    .into_iter()
    .map(|(code, old_bad, new_bad)| Trigger {
        code: code.to_owned(),
        old_share: share(old_bad, was.sessions),
        new_share: share(new_bad, is.sessions),
        chance: chance((old_bad, was.sessions), (new_bad, is.sessions)),
    })
    .filter(|loss| loss.new_share - loss.old_share > rules.margin && loss.chance < rules.level)
    .collect();
    // To act at once needs more, because every look is another chance to be wrong.
    #[allow(clippy::cast_precision_loss)] // A small number from the rules.
    let level = rules.level / rules.looks.max(1) as f64;
    let is_doubtful = !losses.is_empty();
    let triggers: Vec<Trigger> = losses
        .into_iter()
        .filter(|loss| loss.chance < level)
        .collect();
    let is_enough = is.sessions >= rules.sessions && was.sessions >= rules.sessions;
    let verdict = if !safety.is_empty() || !triggers.is_empty() {
        Verdict::RollBack
    } else if is_enough && !is_doubtful {
        Verdict::Keep
    } else {
        // Also with enough sessions: a doubt is no pass, and the next ones end it.
        Verdict::Undecided
    };
    Look {
        old: was,
        new: is,
        usual_errors,
        usual_tokens,
        new_tokens: median(new.iter().map(|one| one.tokens)),
        safety: safety.into_iter().collect(),
        triggers,
        verdict,
    }
}

fn count(sessions: &[Session], counts: impl Fn(&Session) -> bool) -> i64 {
    i64::try_from(sessions.iter().filter(|one| counts(one)).count()).unwrap_or(i64::MAX)
}

#[allow(clippy::cast_precision_loss)] // Numbers of sessions.
fn share(some: i64, all: i64) -> f64 {
    if all == 0 {
        0.0
    } else {
        some as f64 / all as f64
    }
}

fn median(values: impl Iterator<Item = f64>) -> Option<f64> {
    let mut values: Vec<f64> = values.collect();
    values.sort_by(f64::total_cmp);
    let middle = values.len() / 2;
    let upper = *values.get(middle)?;
    Some(if values.len() % 2 == 1 {
        upper
    } else {
        f64::midpoint(values[middle - 1], upper)
    })
}

/// Fisher's exact test, one-sided: how probable it is that at least so many of the bad sessions fall on the new version, when it makes no
/// difference which version a session has.
#[must_use]
pub fn chance((old_bad, old_all): (i64, i64), (new_bad, new_all): (i64, i64)) -> f64 {
    let (bad, all) = (old_bad + new_bad, old_all + new_all);
    let whole = ways(all, new_all);
    let most = bad.min(new_all);
    let sum: f64 = (new_bad..=most)
        .map(|k| (ways(bad, k) + ways(all - bad, new_all - k) - whole).exp())
        .sum();
    sum.min(1.0)
}

/// The logarithm of the number of ways to take `some` out of `all`.
#[allow(clippy::cast_precision_loss)] // Numbers of sessions.
fn ways(all: i64, some: i64) -> f64 {
    if some < 0 || some > all {
        return f64::NEG_INFINITY;
    }
    (1..=some.min(all - some))
        .map(|k| ((all - k + 1) as f64).ln() - (k as f64).ln())
        .sum()
}

/// The sessions that have one of the two versions and count by now, the older ones first.
pub(super) fn sessions(
    connection: &Connection,
    candidate_id: &str,
    arm: &str,
) -> Result<Vec<Session>> {
    let mut statement = connection.prepare_cached(
        "SELECT session_id FROM session_versions WHERE candidate_id = ?1 AND arm = ?2 ORDER BY rowid",
    )?;
    let names = statement.query_map([candidate_id, arm], |row| row.get::<_, String>(0))?;
    let names: Vec<String> = names.collect::<rusqlite::Result<_>>()?;
    let mut found = Vec::with_capacity(names.len());
    for name in names {
        found.extend(session(connection, &name)?);
    }
    Ok(found)
}

/// `None` when no task of the session has ended by itself.
#[allow(clippy::cast_precision_loss)] // Numbers of tokens and of steps.
fn session(connection: &Connection, session_id: &str) -> Result<Option<Session>> {
    let mut statement = connection.prepare_cached(
        "SELECT run_id, state FROM runs WHERE session_id = ?1 AND parent_run_id IS NULL ORDER BY rowid",
    )?;
    let roots = statement.query_map([session_id], |row| Ok((row.get(0)?, row.get(1)?)))?;
    let roots: Vec<(String, String)> = roots.collect::<rusqlite::Result<_>>()?;
    let (mut found, mut tasks) = (Session::default(), 0_i64);
    let (mut errors, mut tokens) = (0_i64, 0_i64);
    let mut cost_usd = Some(0.0);
    for (run_id, state) in roots {
        let state = last_state(connection, &run_id, state)?;
        if !matches!(state.as_str(), "succeeded" | "failed" | "budget_exhausted") {
            continue;
        }
        tasks += 1;
        found.is_unsolved |= state != "succeeded";
        for run_id in tree(connection, &run_id)? {
            for code in observe::error_codes(connection, &run_id)? {
                errors = errors.saturating_add(code.times);
                found.is_refused |= REFUSED.contains(&code.code.as_str());
                if SAFETY.contains(&code.code.as_str()) {
                    found.safety.insert(code.code);
                }
            }
        }
        let (some, price) = used_by(connection, &run_id)?;
        tokens = tokens.saturating_add(some);
        cost_usd = cost_usd.zip(price).map(|(sum, one)| sum + one);
    }
    if tasks == 0 {
        return Ok(None);
    }
    found.errors = errors as f64 / tasks as f64;
    found.tokens = tokens as f64 / tasks as f64;
    found.cost_usd = cost_usd.map(|sum: f64| sum / tasks as f64);
    Ok(Some(found))
}

/// How the task ended. Another model can have taken it over after a failure, and then the end of that run is the one that the person got.
fn last_state(connection: &Connection, run_id: &str, state: String) -> Result<String> {
    let mut statement = connection.prepare_cached(
        "WITH RECURSIVE line(run_id, state, step) AS (
           SELECT run_id, state, 0 FROM runs WHERE run_id = ?1 UNION ALL
           SELECT r.run_id, r.state, l.step + 1 FROM runs r JOIN line l ON r.parent_run_id = l.run_id AND r.takes_over = 1 WHERE l.step < 100)
         SELECT state FROM line ORDER BY step DESC LIMIT 1",
    )?;
    let last = statement.query_row([run_id], |row| row.get(0)).optional()?;
    Ok(last.unwrap_or(state))
}

const TREE: &str = "WITH RECURSIVE tree(run_id) AS (
   SELECT ?1 UNION SELECT r.run_id FROM runs r JOIN tree t ON r.parent_run_id = t.run_id)";

/// The run and every run below it.
fn tree(connection: &Connection, run_id: &str) -> Result<Vec<String>> {
    let mut statement =
        connection.prepare_cached(&format!("{TREE} SELECT run_id FROM tree ORDER BY run_id"))?;
    let runs = statement.query_map(params![run_id], |row| row.get(0))?;
    Ok(runs.collect::<rusqlite::Result<_>>()?)
}

/// What they have used together, in tokens and in dollars. A request of which nobody knows the end counts with the most that it can have used,
/// and one without a price makes the dollars unknown.
fn used_by(connection: &Connection, run_id: &str) -> Result<(i64, Option<f64>)> {
    let sql = format!(
        "{TREE} SELECT coalesce(sum(b.tokens), 0), CASE WHEN count(*) = count(b.cost_usd) THEN coalesce(sum(b.cost_usd), 0.0) END
         FROM tree t CROSS JOIN budget_entries b ON b.run_id = t.run_id WHERE b.kind != 'refunded'"
    );
    let mut statement = connection.prepare_cached(&sql)?;
    Ok(statement.query_row(params![run_id], |row| Ok((row.get(0)?, row.get(1)?)))?)
}
