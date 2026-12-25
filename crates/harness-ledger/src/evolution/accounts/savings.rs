//! What the changes in use have saved (plan §10.5, H11 "eligible success"): what one task needs less with a change, times the tasks that
//! ended well with it at work.
//!
//! A saving is claimed only where nothing speaks against it. A task that nobody could finish has saved nothing. A part that was not at work in a
//! task has changed nothing in it, and only the run itself knows what it worked with (`used`). A change that is no longer in use saves nothing
//! from that moment on. The moment is a place in the list of events, because a clock can be wrong.

use super::{EachTask, Saving, Spent, Window};
use crate::clock::utc_millis;
use crate::error::Result;
use crate::evolution::look::{self, Heard, Session, Steps};
use crate::observe::stored;
use crate::used;
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::{BTreeMap, HashMap, HashSet};

/// The one-sided 95 % point of the normal distribution.
const Z: f64 = 1.644_853_626_951_472_2;
/// The newest sessions of each version are enough, and all pairs of them are compared.
const MOST_SESSIONS: usize = 2_000;

/// One task of real work that ended well.
struct Task {
    session_id: String,
    /// The place of its session among all sessions, and of its last event among all events.
    session: i64,
    last_event: i64,
    at_ms: Option<i64>,
}

/// A change that has had a canary.
struct Change {
    part: String,
    /// Two changes for one case claim the same saving.
    case: String,
    is_exempt: bool,
    each: Option<EachTask>,
    /// The sessions of its last canary that got it.
    had_it: HashSet<String>,
    /// Every session after this one has it. `None` as long as it is only in its canary.
    for_all_after: Option<i64>,
    /// The last event up to which it was in use. `None`: nobody knows it, so nothing counts.
    through: Option<i64>,
}

impl Change {
    fn was_in(&self, task: &Task) -> bool {
        self.through.is_some_and(|last| task.last_event <= last)
            && (self.had_it.contains(&task.session_id)
                || self.for_all_after.is_some_and(|there| task.session > there))
    }
}

/// All changes that have had a canary, and the tasks in which a part was at work.
#[derive(Default)]
pub(super) struct Savings {
    changes: BTreeMap<String, Change>,
    /// By the part that was at work in them.
    tasks: HashMap<String, Vec<usize>>,
    all: Vec<Task>,
}

impl Savings {
    /// `from_ms`: no older task is asked for.
    pub(super) fn on(connection: &Connection, from_ms: i64) -> Result<Self> {
        let (changes, first) = changes_on(connection)?;
        let mut savings = Self {
            changes,
            tasks: HashMap::new(),
            all: Vec::new(),
        };
        if !savings.changes.is_empty() {
            savings.read_tasks(connection, first, from_ms)?;
        }
        Ok(savings)
    }

    /// What a change has saved in the tasks of this time. `None` when it had no canary, or too few sessions to say anything.
    pub(super) fn of(&self, candidate_id: &str, window: Window) -> Option<Saving> {
        let change = self.changes.get(candidate_id)?;
        let each = change.each?;
        let mine = self.tasks.get(&change.part).into_iter().flatten();
        let mine = mine.map(|place| &self.all[*place]);
        let count =
            mine.filter(|task| change.was_in(task) && window.has(task.at_ms, task.last_event));
        let tasks = i64::try_from(count.count()).unwrap_or(i64::MAX);
        #[allow(clippy::cast_precision_loss)] // A number of tasks.
        let many = tasks as f64;
        Some(Saving {
            each,
            tasks,
            saved: Spent {
                tokens: whole(each.tokens * many),
                cost_usd: each.cost_usd.unwrap_or(0.0) * many,
                // Without a task nothing was saved, and that is known.
                is_cost_known: each.cost_usd.is_some() || tasks == 0,
            },
        })
    }

    /// What all changes have saved in this time. Of two changes for one case the larger saving counts alone.
    pub(super) fn since(&self, window: Window) -> Spent {
        let mut of_case: BTreeMap<&str, Spent> = BTreeMap::new();
        for (candidate_id, change) in &self.changes {
            let Some(saving) = self.of(candidate_id, window).filter(|_| !change.is_exempt) else {
                continue;
            };
            let best = of_case.entry(&change.case).or_insert(saving.saved);
            if saving.saved.tokens > best.tokens {
                *best = saving.saved;
            }
        }
        of_case.into_values().fold(Spent::NOTHING, Spent::plus)
    }

    /// Tasks of a person or of a job that ended well, in the sessions that began after the first canary.
    fn read_tasks(&mut self, connection: &Connection, first: i64, from_ms: i64) -> Result<()> {
        let parts: HashSet<String> = self.changes.values().map(|one| one.part.clone()).collect();
        let mut statement = connection.prepare_cached(
            "SELECT r.run_id, s.session_id, s.rowid FROM sessions s JOIN runs r USING (session_id) JOIN run_origins o USING (run_id)
             WHERE s.rowid > ?1 AND r.parent_run_id IS NULL AND o.origin_id IN ('user', 'cron_run') ORDER BY r.rowid",
        )?;
        let mut last_event = connection.prepare_cached(
            "SELECT seq_id FROM stream_events WHERE run_id = ?1 ORDER BY run_seq DESC LIMIT 1",
        )?;
        let mut rows = statement.query([first])?;
        while let Some(row) = rows.next()? {
            let run_id: String = row.get(0)?;
            let Some(end) = look::end_of(connection, &run_id)? else {
                continue;
            };
            let at_ms = end.updated_at.as_deref().and_then(utc_millis);
            if end.state != "succeeded" || at_ms.is_some_and(|at| at < from_ms) {
                continue;
            }
            let last_event: Option<i64> = last_event
                .query_row([&end.run_id], |row| row.get(0))
                .optional()?;
            let Some(last_event) = last_event else {
                continue;
            };
            let place = self.all.len();
            for part in used::at_work_in(connection, &run_id)? {
                let part = part.to_ascii_lowercase();
                if parts.contains(&part) {
                    self.tasks.entry(part).or_default().push(place);
                }
            }
            self.all.push(Task {
                session_id: row.get(1)?,
                session: row.get(2)?,
                last_event,
                at_ms,
            });
        }
        Ok(())
    }
}

/// The changes, and the last session before the first canary of all.
fn changes_on(connection: &Connection) -> Result<(BTreeMap<String, Change>, i64)> {
    let mut statement = connection.prepare_cached(
        "SELECT r.candidate_id, c.artifact_id, c.cluster_id, e.exempt_reason IS NOT NULL, r.sessions_there, r.ended_through,
                c.status IN ('canary', 'promoted'), r.sessions_before
         FROM rollouts r JOIN evolution_candidates c USING (candidate_id) JOIN evolution_economics e USING (candidate_id)
         WHERE r.canary_at IS NOT NULL",
    )?;
    let mut with_new = connection.prepare_cached(
        "SELECT v.session_id FROM session_versions v JOIN sessions s USING (session_id)
         WHERE v.candidate_id = ?1 AND v.arm = 'new' AND s.rowid > ?2",
    )?;
    let mut steps = Steps::default();
    // Every session is read once, whatever number of changes was tried in it.
    let mut heard = Heard::with(&mut steps);
    let mut rows = statement.query([])?;
    let (mut found, mut first) = (BTreeMap::new(), i64::MAX);
    while let Some(row) = rows.next()? {
        let candidate_id: String = row.get(0)?;
        // The sessions of an earlier canary of it have gone on without it, and nobody knows any more until when they had it.
        let before = stored::number(row, 7).unwrap_or(0);
        let had_it = with_new.query_map(params![candidate_id, before], |row| row.get(0))?;
        let is_in_use: bool = row.get(6)?;
        first = first.min(before);
        let change = Change {
            part: stored::text(row, 1)
                .unwrap_or_default()
                .to_ascii_lowercase(),
            case: stored::text(row, 2)
                .unwrap_or_else(|| candidate_id.clone())
                .to_ascii_lowercase(),
            is_exempt: row.get(3)?,
            each: each_task(connection, &candidate_id, &mut heard)?,
            had_it: had_it.collect::<rusqlite::Result<_>>()?,
            for_all_after: stored::number(row, 4),
            through: stored::number(row, 5).or(is_in_use.then_some(i64::MAX)),
        };
        found.insert(candidate_id, change);
    }
    Ok((found, first))
}

#[allow(clippy::cast_possible_truncation)] // It is cut to what the type holds.
fn whole(number: f64) -> i64 {
    number.floor() as i64
}

/// The sessions of the canary fell to the two versions by lot, so their difference comes from the change or from chance.
fn each_task(
    connection: &Connection,
    candidate_id: &str,
    heard: &mut Heard<'_>,
) -> Result<Option<EachTask>> {
    let mut newest = |arm: &str| -> Result<Vec<Session>> {
        let mut found = look::sessions(connection, candidate_id, arm, heard)?;
        // Nobody knows yet what the task of an open one will need.
        found.retain(|one| !one.is_open);
        Ok(found.split_off(found.len().saturating_sub(MOST_SESSIONS)))
    };
    let (old, new) = (newest("old")?, newest("new")?);
    let tokens = |sessions: &[Session]| sessions.iter().map(|one| one.tokens).collect::<Vec<_>>();
    let Some(shift) = surely_less(&tokens(&old), &tokens(&new)) else {
        return Ok(None);
    };
    let dollars = |sessions: &[Session]| {
        let all: Option<Vec<f64>> = sessions.iter().map(|one| one.cost_usd).collect();
        all
    };
    let cost_usd = dollars(&old)
        .zip(dollars(&new))
        .and_then(|(was, is)| surely_less(&was, &is));
    let count = |sessions: &[Session]| i64::try_from(sessions.len()).unwrap_or(i64::MAX);
    Ok(Some(EachTask {
        tokens: shift.max(0.0),
        cost_usd: cost_usd.map(|one| one.max(0.0)),
        sessions_old: count(&old),
        sessions_new: count(&new),
    }))
}

/// By how much the new numbers are smaller, at least, with 95 % certainty: the lower end of the interval of Hodges and Lehmann, which looks at
/// the order of all differences. Numbers of tokens have a long tail, and one huge task must not decide. `None` when so few numbers can say
/// nothing.
#[must_use]
pub fn surely_less(old: &[f64], new: &[f64]) -> Option<f64> {
    #[allow(clippy::cast_precision_loss)] // Numbers of sessions.
    let (m, n) = (old.len() as f64, new.len() as f64);
    let place = (m * n / 2.0 - Z * (m * n * (m + n + 1.0) / 12.0).sqrt()).floor();
    if !place.is_finite() || place < 1.0 {
        return None;
    }
    let mut differences: Vec<f64> = old
        .iter()
        .flat_map(|was| new.iter().map(move |is| was - is))
        .collect();
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    // Between 1 and half of all pairs.
    let place = place as usize - 1;
    let (_, found, _) = differences.select_nth_unstable_by(place, f64::total_cmp);
    Some(*found).filter(|one| one.is_finite())
}
