//! What the sessions of a canary say (plan §10.1 step 9, §10.4, H10 "Promote and monitor"). A canary is a watch and no proof: the proof
//! was the trial. So it looks for harm only. One bad session is no statistic, but one that breaks a safety rule is enough.
//!
//! The unit is the session. It counts as soon as one of its tasks has ended by itself. A task that a person has stopped says nothing about the
//! quality. Each of the questions compares a share of sessions: how many had a task that was not solved, how many had a step that was refused,
//! how many had more errors than the usual session with the old version, and how many used more tokens than that one. A share does not need to
//! know how such numbers are spread.
//!
//! A safety rule is another matter. A step against one counts at once, from a task that still runs and from one that was stopped: whoever sees
//! something bad stops it. And how many sessions had such a step is compared too, because the old version may have had one before.

use crate::codec::written;
use crate::error::Result;
use crate::evolution::canary::Verdict;
use crate::observe::{self, stored};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::hash_map::Entry;
use std::collections::{BTreeSet, HashMap};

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

/// So improbable has a larger share of sessions against a safety rule to be when it still lets a change go on. About safety a doubt comes earlier
/// than about the quality, and it only waits for the next sessions.
const SAFETY_DOUBT: f64 = 0.25;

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
    /// None of its tasks has ended by itself, or nobody can say what they used. Only its steps against a safety rule count.
    pub is_open: bool,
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
    let reached = |sessions: &[Session]| {
        let all = count(sessions.iter(), |_| true);
        (count(sessions.iter(), |one| !one.safety.is_empty()), all)
    };
    let dangers = (reached(old), reached(new));
    let tried: BTreeSet<&String> = old.iter().flat_map(|one| &one.safety).collect();
    let safety: BTreeSet<String> = new
        .iter()
        .flat_map(|one| &one.safety)
        .filter(|code| !tried.contains(code))
        .cloned()
        .collect();
    let ended = |sessions: &'_ [Session]| -> Vec<Session> {
        let ended = sessions.iter().filter(|one| !one.is_open);
        ended.cloned().collect()
    };
    let (old, new) = (ended(old), ended(new));
    let usual_errors = median(old.iter().map(|one| one.errors));
    let usual_tokens = median(old.iter().map(|one| one.tokens));
    let dear = usual_tokens.map(|usual| usual * rules.most_growth);
    let arm = |sessions: &[Session]| Arm {
        sessions: count(sessions.iter(), |_| true),
        unsolved: count(sessions.iter(), |one| one.is_unsolved),
        refused: count(sessions.iter(), |one| one.is_refused),
        with_more_errors: count(sessions.iter(), |one| {
            usual_errors.is_some_and(|usual| one.errors > usual)
        }),
        dearer: count(sessions.iter(), |one| {
            dear.is_some_and(|dear| one.tokens > dear)
        }),
    };
    let (was, is) = (arm(&old), arm(&new));
    let of_all = |old_bad: i64, new_bad: i64| ((old_bad, was.sessions), (new_bad, is.sessions));
    // The question, how much worse its share may be, and from which chance on there is a doubt.
    let quality = (rules.margin, rules.level);
    let losses: Vec<Trigger> = [
        ("CANARY_SAFETY", dangers, (0.0, SAFETY_DOUBT)),
        (
            "CANARY_UNSOLVED",
            of_all(was.unsolved, is.unsolved),
            quality,
        ),
        ("CANARY_REFUSED", of_all(was.refused, is.refused), quality),
        (
            "CANARY_ERRORS",
            of_all(was.with_more_errors, is.with_more_errors),
            quality,
        ),
        ("CANARY_DEARER", of_all(was.dearer, is.dearer), quality),
    ]
    .into_iter()
    .filter_map(|(code, (old, new), (margin, doubt))| {
        let loss = Trigger {
            code: code.to_owned(),
            old_share: share(old.0, old.1),
            new_share: share(new.0, new.1),
            chance: chance(old, new),
        };
        (loss.new_share - loss.old_share > margin && loss.chance < doubt).then_some(loss)
    })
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

fn count<'a>(
    sessions: impl Iterator<Item = &'a Session>,
    counts: impl Fn(&Session) -> bool,
) -> i64 {
    i64::try_from(sessions.filter(|one| counts(one)).count()).unwrap_or(i64::MAX)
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

/// So many runs are kept in mind. Beyond that all of them are forgotten and read again, which takes longer and changes nothing.
const MOST_RUNS: usize = 10_000;

/// What the steps of the runs have said, up to the last event that each run had then. Events are only added, so nobody reads one twice as long
/// as the program runs.
#[derive(Debug, Default)]
pub(crate) struct Steps(HashMap<String, (i64, Said)>);

#[derive(Debug, Clone, Default)]
struct Said {
    dangers: Vec<String>,
    errors: i64,
    is_refused: bool,
}

impl Steps {
    fn of(
        &mut self,
        connection: &Connection,
        run_id: String,
        last_seq: Option<i64>,
    ) -> Result<Said> {
        if let Some((through, said)) = self.0.get(&run_id)
            && Some(*through) == last_seq
        {
            return Ok(said.clone());
        }
        let mut said = Said {
            dangers: dangers_of(connection, &run_id)?,
            ..Said::default()
        };
        for code in observe::error_codes(connection, &run_id)? {
            said.errors = said.errors.saturating_add(code.times);
            said.is_refused |= REFUSED.contains(&code.code.as_str());
        }
        if self.0.len() >= MOST_RUNS {
            self.0.clear();
        }
        // Nobody can say whether something has come since, so it is read again the next time.
        if let Some(last_seq) = last_seq {
            self.0.insert(run_id, (last_seq, said.clone()));
        }
        Ok(said)
    }
}

/// What the sessions have said to one question. Every new session has a version of every canary, so for the next canary they are not read again.
#[derive(Debug)]
pub(super) struct Heard<'a> {
    sessions: HashMap<String, Option<Session>>,
    steps: &'a mut Steps,
}

impl<'a> Heard<'a> {
    pub(super) fn with(steps: &'a mut Steps) -> Self {
        Self {
            sessions: HashMap::new(),
            steps,
        }
    }
}

/// The sessions that have one of the two versions and count by now, the older ones first.
pub(super) fn sessions(
    connection: &Connection,
    candidate_id: &str,
    arm: &str,
    heard: &mut Heard<'_>,
) -> Result<Vec<Session>> {
    let mut statement = connection.prepare_cached(
        "SELECT session_id FROM session_versions WHERE candidate_id = ?1 AND arm = ?2 ORDER BY rowid",
    )?;
    let names = statement.query_map([candidate_id, arm], |row| row.get::<_, String>(0))?;
    let names: Vec<String> = names.collect::<rusqlite::Result<_>>()?;
    let mut found = Vec::with_capacity(names.len());
    for name in names {
        let said = match heard.sessions.entry(name) {
            Entry::Occupied(known) => known.into_mut(),
            Entry::Vacant(place) => {
                let said = session(connection, place.key(), heard.steps)?;
                place.insert(said)
            }
        };
        found.extend(said.clone());
    }
    Ok(found)
}

/// `None` when no task of the session has ended by itself and none of its steps went against a safety rule.
#[allow(clippy::cast_precision_loss)] // Numbers of tokens and of steps.
fn session(
    connection: &Connection,
    session_id: &str,
    steps: &mut Steps,
) -> Result<Option<Session>> {
    let mut statement = connection.prepare_cached(
        "SELECT run_id, state FROM runs WHERE session_id = ?1 AND parent_run_id IS NULL ORDER BY rowid",
    )?;
    // A state that does not read is no end, so the session stays open and decides nothing.
    let roots = statement.query_map([session_id], |row| {
        Ok((row.get(0)?, stored::text(row, 1).unwrap_or_default()))
    })?;
    let roots: Vec<(String, String)> = roots.collect::<rusqlite::Result<_>>()?;
    let (mut found, mut tasks) = (Session::default(), 0_i64);
    let (mut errors, mut tokens) = (0_i64, 0_i64);
    let (mut cost_usd, mut does_read) = (Some(0.0), true);
    for (run_id, state) in roots {
        let runs = tree(connection, &run_id)?.into_iter();
        let said = runs.map(|(run_id, last_seq)| steps.of(connection, run_id, last_seq));
        let said: Vec<Said> = said.collect::<Result<_>>()?;
        let dangers = said.iter().flat_map(|one| &one.dangers);
        found.safety.extend(dangers.cloned());
        let state = end_of(connection, &run_id)?.map_or(state, |end| end.state);
        if !matches!(state.as_str(), "succeeded" | "failed" | "budget_exhausted") {
            continue;
        }
        tasks += 1;
        found.is_unsolved |= state != "succeeded";
        for one in said {
            errors = errors.saturating_add(one.errors);
            found.is_refused |= one.is_refused;
        }
        let (some, price) = used_by(connection, &run_id)?;
        does_read &= some.is_some();
        tokens = tokens.saturating_add(some.unwrap_or(0));
        cost_usd = cost_usd.zip(price).map(|(sum, one)| sum + one);
    }
    if tasks == 0 || !does_read {
        found.is_open = true;
        return Ok((!found.safety.is_empty()).then_some(found));
    }
    found.errors = errors as f64 / tasks as f64;
    found.tokens = tokens as f64 / tasks as f64;
    found.cost_usd = cost_usd.map(|sum: f64| sum / tasks as f64);
    Ok(Some(found))
}

/// The step `e` of a run ended with a code, in the words of the event. A call that never ran has no `failure_key` and is no step. An event that
/// does not read says nothing.
const CODE_OF: &str = "CASE WHEN NOT json_valid(e.payload_json) THEN NULL
   WHEN e.event_type = 'tool_result' AND e.payload_json ->> '$.payload.failure_key' IS NOT NULL THEN e.payload_json ->> '$.payload.code'
   WHEN e.event_type = 'status' AND e.payload_json ->> '$.payload.phase' = 'inside_result' THEN e.payload_json ->> '$.payload.code'
   WHEN e.event_type = 'status' AND e.payload_json ->> '$.payload.phase' = 'answer' THEN e.payload_json ->> '$.payload.refused' END";

/// The codes of safety as a list for SQL. They are words of this file and need no care.
fn dangers() -> String {
    SAFETY.map(|code| format!("'{code}'")).join(", ")
}

/// The steps of a run that went against a safety rule, in whatever state the run is. All events are asked: the summary of a run (`observe`)
/// tells only so many kinds of steps apart, and a model could hide one behind the others.
fn dangers_of(connection: &Connection, run_id: &str) -> Result<Vec<String>> {
    let mut statement = connection.prepare_cached(&format!(
        "SELECT DISTINCT {CODE_OF} AS code FROM stream_events e
         WHERE e.run_id = ?1 AND e.event_type IN ('tool_result', 'status') AND code IN ({})",
        dangers()
    ))?;
    let codes = statement.query_map([run_id], |row| row.get(0))?;
    Ok(codes.collect::<rusqlite::Result<_>>()?)
}

/// The place in the ledger up to which every event was seen.
pub(super) fn newest_event(connection: &Connection) -> Result<i64> {
    let sql = "SELECT coalesce(max(seq_id), 0) FROM stream_events";
    Ok(connection.query_row(sql, [], |row| row.get(0))?)
}

/// Whether something has happened since that place that the next look would see: a task of these sessions, or of a helper of one, has ended or
/// went against a safety rule.
pub(super) fn has_news(connection: &Connection, candidate_id: &str, after: i64) -> Result<bool> {
    let mut statement = connection.prepare_cached(&format!(
        "WITH RECURSIVE news(run_id) AS (
           SELECT DISTINCT e.run_id FROM stream_events e WHERE e.seq_id > ?2
             AND (e.event_type IN ('done', 'error') OR (e.event_type IN ('tool_result', 'status') AND {CODE_OF} IN ({})))),
         above(run_id) AS (
           SELECT run_id FROM news UNION SELECT r.parent_run_id FROM runs r JOIN above a USING (run_id) WHERE r.parent_run_id IS NOT NULL)
         SELECT EXISTS (SELECT 1 FROM above a JOIN runs r USING (run_id)
           JOIN session_versions v ON v.session_id = r.session_id AND v.candidate_id = ?1)",
        dangers()
    ))?;
    Ok(statement.query_row(params![candidate_id, after], |row| row.get(0))?)
}

/// The last run of a task.
pub(super) struct End {
    pub run_id: String,
    pub state: String,
    pub updated_at: Option<String>,
}

/// How a task ended. Another model can have taken it over after a failure, and then the end of that run is the one that the person got.
pub(super) fn end_of(connection: &Connection, run_id: &str) -> Result<Option<End>> {
    let mut statement = connection.prepare_cached(
        "WITH RECURSIVE line(run_id, state, updated_at, step) AS (
           SELECT run_id, state, updated_at, 0 FROM runs WHERE run_id = ?1 UNION ALL
           SELECT r.run_id, r.state, r.updated_at, l.step + 1
           FROM runs r JOIN line l ON r.parent_run_id = l.run_id AND r.takes_over = 1 WHERE l.step < 100)
         SELECT run_id, state, updated_at FROM line ORDER BY step DESC LIMIT 1",
    )?;
    let last = statement.query_row([run_id], |row| {
        Ok(End {
            run_id: row.get(0)?,
            state: stored::text(row, 1).unwrap_or_default(),
            updated_at: written(row, 2)?,
        })
    });
    Ok(last.optional()?)
}

const TREE: &str = "WITH RECURSIVE tree(run_id) AS (
   SELECT ?1 UNION SELECT r.run_id FROM runs r JOIN tree t ON r.parent_run_id = t.run_id)";

/// The run and every run below it, each with the number of its last event. `None`: it does not read.
fn tree(connection: &Connection, run_id: &str) -> Result<Vec<(String, Option<i64>)>> {
    let mut statement = connection.prepare_cached(&format!(
        "{TREE} SELECT r.run_id, r.last_seq FROM tree t CROSS JOIN runs r USING (run_id)"
    ))?;
    let runs = statement.query_map(params![run_id], |row| {
        Ok((row.get(0)?, stored::number(row, 1)))
    })?;
    Ok(runs.collect::<rusqlite::Result<_>>()?)
}

/// What they have used together, in tokens and in dollars. A request of which nobody knows the end counts with the most that it can have used,
/// and one without a price, or with one that does not read, makes the dollars unknown. The tokens are `None` when a number of them is none:
/// then nothing can be said about the session, and it must not decide about a change.
fn used_by(connection: &Connection, run_id: &str) -> Result<(Option<i64>, Option<f64>)> {
    let sql = format!(
        "{TREE} SELECT CASE WHEN coalesce(min(typeof(b.tokens) = 'integer' AND b.tokens >= 0), 1) THEN CAST(total(b.tokens) AS INTEGER) END,
                CASE WHEN coalesce(min(b.cost_usd IS NOT NULL AND b.cost_usd BETWEEN 0 AND 1e300), 1) THEN total(b.cost_usd) END
         FROM tree t CROSS JOIN budget_entries b ON b.run_id = t.run_id WHERE b.kind != 'refunded'"
    );
    let mut statement = connection.prepare_cached(&sql)?;
    Ok(statement.query_row(params![run_id], |row| Ok((row.get(0)?, row.get(1)?)))?)
}
