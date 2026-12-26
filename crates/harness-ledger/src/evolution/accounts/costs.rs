//! What the trials of the harness have used (plan §10.5). The bill of a trial is everything that the run which asked for it and all runs below
//! that one have used, whatever each of them says it was for, and the critic of its change. A critic works in a folder of its own, so its run
//! stands below no other one, and the gate knows it by its question.
//!
//! Every run is read once and counts once, also when two trials share it.

use super::{Lessons, Spent, Window};
use crate::clock::utc_millis;
use crate::error::Result;
use crate::evolution::gate;
use crate::observe::stored;
use rusqlite::{Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};

/// What a request did to the budget.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Settled,
    /// Nobody knows how it ended, so it counts with the most that it can have used.
    Uncertain,
    /// It has not ended.
    Aside,
}

struct Request {
    kind: Kind,
    /// Among all requests. A later one has a higher number, whatever the clock said.
    place: i64,
    at_ms: Option<i64>,
    used: Spent,
}

#[derive(Default)]
struct Run {
    above: Option<usize>,
    below: Vec<usize>,
    requests: Vec<Request>,
    /// Whether the month counts it.
    counts: bool,
}

/// What was used for one trial.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Bill {
    /// Without the requests whose end nobody knows.
    pub settled: Spent,
    pub used: Spent,
    /// Put aside for requests that have not ended.
    pub aside: Spent,
}

impl Bill {
    pub(super) const NOTHING: Self = Self {
        settled: Spent::NOTHING,
        used: Spent::NOTHING,
        aside: Spent::NOTHING,
    };

    fn plus(self, other: Self) -> Self {
        Self {
            settled: self.settled.plus(other.settled),
            used: self.used.plus(other.used),
            aside: self.aside.plus(other.aside),
        }
    }

    fn with(mut self, request: &Request) -> Self {
        match request.kind {
            Kind::Aside => self.aside = self.aside.plus(request.used),
            Kind::Uncertain => self.used = self.used.plus(request.used),
            Kind::Settled => {
                self.settled = self.settled.plus(request.used);
                self.used = self.used.plus(request.used);
            }
        }
        self
    }
}

/// All runs of the trials with what they have used.
#[derive(Default)]
pub(super) struct Costs {
    runs: Vec<Run>,
    place_of: HashMap<String, usize>,
    /// The runs of the critics of each change.
    critics: HashMap<String, Vec<String>>,
    known: HashMap<usize, Bill>,
}

impl Costs {
    /// Of all trials, and of everything else that the harness has done for a change of its own.
    pub(super) fn all(connection: &Connection) -> Result<Self> {
        let mut costs = Self::default();
        let trials = trials_on(connection)?;
        costs.add(connection, trials.iter().map(|one| one.run_id.clone()))?;
        costs.add_critics(connection)?;
        let alone = names(
            connection,
            "SELECT run_id FROM run_origins WHERE origin_id IN ('evolve_trial', 'growth_trial')",
        )?;
        costs.add(connection, alone.into_iter())?;
        costs.mark(&trials);
        Ok(costs)
    }

    /// Of the trial of one change.
    pub(super) fn of_change(connection: &Connection, run_id: &str) -> Result<Self> {
        let mut costs = Self::below(connection, run_id)?;
        costs.add_critics(connection)?;
        Ok(costs)
    }

    /// Of one run and all runs below it.
    pub(super) fn below(connection: &Connection, run_id: &str) -> Result<Self> {
        let mut costs = Self::default();
        costs.add(connection, std::iter::once(run_id.to_owned()))?;
        Ok(costs)
    }

    /// Of the tries of lessons and everything below them. What stands in the bill of a trial or in the month already is not here again.
    pub(super) fn of_lessons(connection: &Connection, trials: &Self) -> Result<Self> {
        let mut costs = Self::default();
        let tries = names(
            connection,
            "SELECT run_id FROM run_origins WHERE origin_id = 'replay'",
        )?;
        costs.add(connection, tries.into_iter())?;
        for (run_id, place) in &costs.place_of {
            costs.runs[*place].counts = !trials.place_of.contains_key(run_id);
        }
        Ok(costs)
    }

    /// For a person. Nothing is decided by it, so the last word of the owner about a pause hides nothing here.
    pub(super) fn shown_from(&self, from_ms: i64) -> Lessons {
        let counted = self.runs.iter().filter(|run| run.counts);
        let requests = counted.flat_map(|run| &run.requests);
        let aside = requests.filter(|one| one.kind == Kind::Aside);
        Lessons {
            last_30_days: self.since(Window {
                from_ms,
                ..Window::ALL
            }),
            set_aside_tokens: aside.fold(0, |sum, one| sum.saturating_add(one.used.tokens)),
        }
    }

    /// The bill of the trial that this run asked for. `change`: the one that came of it.
    pub(super) fn bill(&mut self, run_id: &str, change: Option<&str>) -> Bill {
        let mut roots = vec![run_id];
        let critics = change.and_then(|id| self.critics.get(id)).cloned();
        let critics = critics.unwrap_or_default();
        roots.extend(critics.iter().map(String::as_str));
        let roots: HashSet<usize> = roots
            .into_iter()
            .filter_map(|run_id| self.place_of.get(run_id).copied())
            .collect();
        // One that stands below another one is in its sum already.
        let tops = roots.iter().filter(|run| !self.is_below(**run, &roots));
        let tops: Vec<usize> = tops.copied().collect();
        tops.into_iter()
            .map(|top| self.sum_of(top))
            .fold(Bill::NOTHING, Bill::plus)
    }

    /// Everything that counts in this month. A request without a date that reads was made at some time, so it counts in each month, and so
    /// does one whose date is still to come.
    pub(super) fn since(&self, window: Window) -> Spent {
        self.counted(window.after_entry)
            .filter(|one| one.at_ms.is_none_or(|at| at >= window.from_ms))
            .fold(Spent::NOTHING, |sum, one| sum.plus(one.used))
    }

    /// The moments at which something was used that counts, after this request.
    pub(super) fn moments(&self, after: i64) -> impl Iterator<Item = Option<i64>> + '_ {
        self.counted(after).map(|one| one.at_ms)
    }

    /// What is only put aside is not spent.
    fn counted(&self, after: i64) -> impl Iterator<Item = &Request> {
        let runs = self.runs.iter().filter(|run| run.counts);
        let requests = runs.flat_map(|run| &run.requests);
        requests.filter(move |one| one.kind != Kind::Aside && one.place > after)
    }

    fn sum_of(&mut self, top: usize) -> Bill {
        if let Some(bill) = self.known.get(&top) {
            return *bill;
        }
        let mut seen = HashSet::from([top]);
        let mut next = vec![top];
        let mut bill = Bill::NOTHING;
        while let Some(run) = next.pop() {
            let run = &self.runs[run];
            bill = run.requests.iter().fold(bill, Bill::with);
            next.extend(run.below.iter().filter(|below| seen.insert(**below)));
        }
        self.known.insert(top, bill);
        bill
    }

    /// Whether one of these is above that run.
    fn is_below(&self, run: usize, tops: &HashSet<usize>) -> bool {
        let mut above = self.runs[run].above;
        for _ in 0..self.runs.len() {
            match above {
                Some(one) if one != run && tops.contains(&one) => return true,
                Some(one) => above = self.runs[one].above,
                None => return false,
            }
        }
        false
    }

    /// A run that belongs to a trial is left out only when every trial that it belongs to need not pay for itself. All others count.
    fn mark(&mut self, trials: &[Trial]) {
        let pays = |is_exempt: bool| {
            let mine = trials.iter().filter(move |one| one.is_exempt == is_exempt);
            let runs = mine.flat_map(|one| {
                let critics = one.change.as_ref().and_then(|id| self.critics.get(id));
                std::iter::once(&one.run_id).chain(critics.into_iter().flatten())
            });
            self.all_below(runs.filter_map(|run_id| self.place_of.get(run_id).copied()))
        };
        let (free, paid) = (pays(true), pays(false));
        for (place, run) in self.runs.iter_mut().enumerate() {
            run.counts = paid.contains(&place) || !free.contains(&place);
        }
    }

    /// These runs and all runs below them.
    fn all_below(&self, tops: impl Iterator<Item = usize>) -> HashSet<usize> {
        let mut next: Vec<usize> = tops.collect();
        let mut seen: HashSet<usize> = next.iter().copied().collect();
        while let Some(run) = next.pop() {
            let below = self.runs[run].below.iter();
            next.extend(below.filter(|below| seen.insert(**below)));
        }
        seen
    }

    /// The critics. One that stands below the run of a trial is in its bill already.
    fn add_critics(&mut self, connection: &Connection) -> Result<()> {
        let critics = gate::critics_on(connection, |run_id| self.place_of.contains_key(run_id))?;
        self.add(connection, critics.iter().map(|(run_id, _)| run_id.clone()))?;
        for (run_id, change) in critics {
            self.critics.entry(change).or_default().push(run_id);
        }
        Ok(())
    }

    /// Reads these runs and all runs below them, as far as they are not here yet.
    fn add(&mut self, connection: &Connection, tops: impl Iterator<Item = String>) -> Result<()> {
        let tops: Vec<String> = tops
            .filter(|run_id| !self.place_of.contains_key(run_id))
            .collect();
        if tops.is_empty() {
            return Ok(());
        }
        let mut statement = connection.prepare_cached(
            "WITH RECURSIVE tree(run_id) AS (
               SELECT value FROM json_each(?1) UNION SELECT r.run_id FROM tree t JOIN runs r ON r.parent_run_id = t.run_id)
             SELECT r.run_id, r.parent_run_id, b.kind, b.tokens, b.cost_usd, b.created_at, b.rowid
             FROM tree t CROSS JOIN runs r USING (run_id) LEFT JOIN budget_entries b USING (run_id)",
        )?;
        let mut rows = statement.query([serde_json::json!(tops).to_string()])?;
        let first = self.runs.len();
        let mut above = Vec::new();
        while let Some(row) = rows.next()? {
            let run_id: String = row.get(0)?;
            let place = match self.place_of.get(&run_id) {
                // It came with another run before, together with everything below it.
                Some(place) if *place < first => continue,
                Some(place) => *place,
                None => {
                    let place = self.runs.len();
                    self.runs.push(Run::default());
                    above.push(stored::text(row, 1));
                    self.place_of.insert(run_id, place);
                    place
                }
            };
            self.runs[place].requests.extend(request(row)?);
        }
        for (place, parent) in (first..).zip(above) {
            let Some(parent) = parent.and_then(|run_id| self.place_of.get(&run_id).copied()) else {
                continue;
            };
            self.runs[place].above = Some(parent);
            self.runs[parent].below.push(place);
        }
        Ok(())
    }
}

/// One request of a run. `None` when it has not made one, or when nothing of it was used.
fn request(row: &rusqlite::Row<'_>) -> Result<Option<Request>> {
    let kind = match row.get_ref(2)? {
        rusqlite::types::ValueRef::Null => return Ok(None),
        kind => match kind.as_str() {
            Ok("refunded") => return Ok(None),
            Ok("reserved") => Kind::Aside,
            Ok("settled") => Kind::Settled,
            _ => Kind::Uncertain,
        },
    };
    let tokens = stored::number(row, 3).filter(|tokens| *tokens >= 0);
    let cost_usd = row.get_ref(4)?.as_f64().ok();
    let cost_usd = cost_usd.filter(|cost| cost.is_finite() && *cost >= 0.0);
    Ok(Some(Request {
        kind,
        place: row.get(6)?,
        at_ms: stored::text(row, 5).as_deref().and_then(utc_millis),
        used: Spent {
            // A count that does not read is no count. The owner hears of it (`damage`).
            tokens: tokens.unwrap_or(0),
            cost_usd: cost_usd.unwrap_or(0.0),
            is_cost_known: cost_usd.is_some(),
        },
    }))
}

struct Trial {
    run_id: String,
    change: Option<String>,
    is_exempt: bool,
}

fn trials_on(connection: &Connection) -> Result<Vec<Trial>> {
    let mut statement = connection.prepare_cached(
        "SELECT t.run_id, c.candidate_id, e.exempt_reason IS NOT NULL
         FROM trials t LEFT JOIN evolution_candidates c USING (trial_id) LEFT JOIN evolution_economics e USING (candidate_id)",
    )?;
    let rows = statement.query_map([], |row| {
        Ok(Trial {
            // Without its name a trial has no bill, and the month counts its runs by what they say themselves.
            run_id: stored::text(row, 0).unwrap_or_default(),
            change: row.get(1)?,
            is_exempt: row.get(2)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn names(connection: &Connection, sql: &str) -> Result<Vec<String>> {
    let mut statement = connection.prepare_cached(sql)?;
    let rows = statement.query_map([], |row| row.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The run that asked for the trial of this change.
pub(super) fn asked_by(connection: &Connection, candidate_id: &str) -> Result<Option<String>> {
    let sql = "SELECT t.run_id FROM evolution_candidates c JOIN trials t USING (trial_id) WHERE c.candidate_id = ?1";
    let mut statement = connection.prepare_cached(sql)?;
    let found = statement.query_row([candidate_id], |row| row.get(0));
    Ok(found.optional()?)
}
