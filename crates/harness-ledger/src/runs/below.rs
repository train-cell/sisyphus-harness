//! A run below another one: a helper of a task, or the run that takes the task over from one that failed (plan §8.3, decision D32). The
//! ledger holds three rules for it, in the transaction that creates or ends a run, so no caller can forget them and no two callers can meet
//! between the look and the write:
//!
//! 1. It may do nothing that the run above it may not.
//! 2. Of the runs of one task, no two may change the same place at once. A run and the one above it are no such pair, because what the lower
//!    one may change is a part of what the upper one has. They take turns instead: the upper one begins nothing while somebody below works in
//!    its folder, and nobody begins below it there before everything that it has begun is over. A command writes until it has ended, also when
//!    its run has ended before it.
//! 3. It does not outlive the run above it, and nothing begins below a run that has ended, with two exceptions: once the run that takes over from
//!    a failed one, and whoever looks at the work of one that has succeeded and may change nothing.

use super::finish::end_alone;
use super::places::{Place, Places, places_of};
use super::{Folder, is_terminal, load};
use crate::clock::utc_input;
use crate::codec::{enum_of, from_stored, text_of};
use crate::effects::check_may_act;
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use harness_protocol::contracts_generated::run_generated::{RunMode, RunState, TaskContract};
use rusqlite::{Connection, OptionalExtension, Transaction};

/// The state reason of a run that ended because the run above it did.
pub const ABOVE_ENDED: &str = "above_ended";
/// Another run of the same task may change this place now. When that one has ended, the place is free.
pub const WRITE_TAKEN: &str = "ERR_WRITE_TAKEN";

/// The folder of a new run, as whoever looked at the disk has found it.
#[derive(Debug, Clone, Copy)]
pub struct Workplace<'a> {
    pub folder: &'a Folder,
    /// Git says that it is a copy of the folder of the run above.
    pub is_copy_of_above: bool,
}

/// Asked before a run is written below `parent`. The answer says whether it takes over from that one.
pub(super) fn check(
    tx: &Transaction<'_>,
    contract: &TaskContract,
    workplace: Option<&Workplace<'_>>,
    parent: &str,
) -> Result<bool> {
    let unknown = || LedgerError::NotFound(format!("parent run {parent}"));
    let above = match load(tx, parent) {
        // Whoever works for one project does not hear of the runs of another one.
        Ok(above) if above.contract.project.project_id == contract.project.project_id => above,
        Ok(_) | Err(LedgerError::NotFound(_)) => return Err(unknown()),
        Err(error) => return Err(error),
    };
    let folder = workplace.map(|place| place.folder);
    let own = places_of(contract, folder);
    let line = line_to(tx, parent)?;
    let takes_over = takes_over(tx, &line, own.is_empty())?;
    // What the nearest run that works may not do now, nobody begins to do for it.
    if let Some(leader) = line.iter().find(|step| !is_terminal(step.state))
        && !own.is_empty()
    {
        check_may_act(leader.state)?;
    }
    check_rights(&above.contract, contract)?;
    let above_in = folder_of(tx, parent)?;
    let is_same_name = above.contract.project.root == contract.project.root;
    let is_same = above_in.as_ref() == folder && (folder.is_some() || is_same_name);
    if !(is_same || workplace.is_some_and(|place| place.is_copy_of_above)) {
        return Err(LedgerError::ContractRule {
            path: "/project/root".into(),
            message:
                "a run works in the folder of the run above it, or in a copy of it that git knows"
                    .into(),
        });
    }
    let places = Places::new(&own);
    let root = line.last().map_or(parent, |first| &first.run_id);
    for other in at_work_below(tx, root)? {
        if line.iter().any(|above| above.run_id == other.run_id) {
            continue;
        }
        if let Some(taken) = other.places().iter().find(|place| places.meet(place)) {
            return Err(write_taken(&other.run_id, &taken.text));
        }
    }
    for above in &line {
        if !has_effect_on_its_way(tx, &above.run_id)? {
            continue;
        }
        let contract = load(tx, &above.run_id)?.contract;
        let its = places_of(&contract, folder_of(tx, &above.run_id)?.as_ref());
        // One that has ended is to the next one what any other run of the task is, so a copy is no way around it either.
        let meets = |place: &&Place| {
            places.meet_on_disk(place) || (is_terminal(above.state) && places.meet(place))
        };
        if let Some(taken) = its.iter().find(meets) {
            return Err(write_taken(&above.run_id, &taken.text));
        }
    }
    Ok(takes_over)
}

/// Whether something that this run has begun may still change the project. When nobody knows what became of it (`unknown`), it does not run
/// any more.
fn has_effect_on_its_way(tx: &Transaction<'_>, run_id: &str) -> Result<bool> {
    let mut look = tx.prepare_cached(
        "SELECT EXISTS (SELECT 1 FROM effects WHERE run_id = ?1 AND state IN ('prepared', 'dispatched'))",
    )?;
    Ok(look.query_row([run_id], |row| row.get(0))?)
}

fn write_taken(run_id: &str, place: &str) -> LedgerError {
    LedgerError::Refused {
        code: WRITE_TAKEN,
        rpc: -32002,
        message: format!("run {run_id} of the same task may change {place} now"),
    }
}

/// Asked before a run begins an effect. What it gave to a run below it is not its own until that one has ended.
pub(crate) fn check_waits(tx: &Transaction<'_>, run_id: &str) -> Result<()> {
    let below = at_work_below(tx, run_id)?;
    if below.is_empty() {
        return Ok(());
    }
    let own = places_of(&load(tx, run_id)?.contract, folder_of(tx, run_id)?.as_ref());
    let own = Places::new(&own);
    for other in below {
        if let Some(taken) = other.places().iter().find(|place| own.meet_on_disk(place)) {
            return Err(write_taken(&other.run_id, &taken.text));
        }
    }
    Ok(())
}

/// One of the runs from the new one up to the one with which the task began.
struct Step {
    run_id: String,
    state: RunState,
    /// It took over from the next one.
    took_over: bool,
}

/// Below a run that works begins a helper of it. Below one that has failed begins the run that takes over, and there is one of them. That one
/// has the place of the failed one, so whatever the failed one was a helper of has to work still: it is what ends this one. Below one that has
/// succeeded somebody may look at the work, who changes nothing.
fn takes_over(tx: &Transaction<'_>, line: &[Step], changes_nothing: bool) -> Result<bool> {
    let refused = |above: &Step| -> Result<bool> {
        Err(LedgerError::InvalidTransition {
            from: text_of(&above.state)?,
            to: format!("the beginning of a run below {}", above.run_id),
        })
    };
    let Some(above) = line.first() else {
        return Ok(false);
    };
    if !is_terminal(above.state) || (above.state == RunState::Succeeded && changes_nothing) {
        return Ok(false);
    }
    let is_followed: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM runs WHERE parent_run_id = ?1 AND takes_over = 1)",
        [&above.run_id],
        |row| row.get(0),
    )?;
    if above.state != RunState::Failed || is_followed {
        return refused(above);
    }
    // Whoever took over from another one stands for that one, so the look goes on above it.
    let first = line.iter().position(|step| !step.took_over);
    match first.and_then(|first| line.get(first + 1)) {
        Some(leader) if is_terminal(leader.state) => refused(leader),
        _ => Ok(true),
    }
}

/// Whether work that begins later, when this run is long over, would have a right that the run does not have. Its turns and its time are its own.
pub fn check_no_wider(run: &TaskContract, later: &TaskContract) -> Result<()> {
    let mut run = run.clone();
    run.caps.max_turns = None;
    run.caps.max_wall_ms = None;
    run.deadline_utc = None;
    check_rights(&run, later)
}

/// Whether the lower contract asks for something that the upper one does not have.
fn check_rights(above: &TaskContract, below: &TaskContract) -> Result<()> {
    let wider = |path: &str, message: &str| {
        Err(LedgerError::ContractRule {
            path: path.into(),
            message: format!("{message} than the run above it"),
        })
    };
    if !is_within(below.mode, above.mode) {
        return wider("/mode", "a run asks no less often");
    }
    let held = Places::new(&places_of(above, None));
    if !(places_of(below, None).iter()).all(|place| held.hold(place)) {
        return wider("/editable_scope", "a run changes no more places");
    }
    if !(below.tool_classes.iter()).all(|class| above.tool_classes.contains(class)) {
        return wider("/tool_classes", "a run has no more kinds of tools");
    }
    if above.privacy.local_only && !below.privacy.local_only {
        return wider("/privacy/local_only", "a run sends its words no further");
    }
    let known = &above.privacy.allowed_providers;
    if !(below.privacy.allowed_providers.iter()).all(|provider| known.contains(provider)) {
        return wider("/privacy/allowed_providers", "a run has no more providers");
    }
    // Tokens and money are counted for all of them together (`budget`). Turns and time are held by each run for itself.
    let is_more = |own: Option<i64>, limit: Option<i64>| {
        limit.is_some_and(|limit| own.is_none_or(|own| own > limit))
    };
    if is_more(below.caps.max_turns, above.caps.max_turns) {
        return wider("/caps/max_turns", "a run has no more turns");
    }
    if is_more(below.caps.max_wall_ms, above.caps.max_wall_ms) {
        return wider("/caps/max_wall_ms", "a run has no more time");
    }
    let time = |contract: &TaskContract| {
        let deadline = contract.deadline_utc.as_ref();
        deadline
            .map(|time| utc_input("/contract/deadline_utc", &time.0))
            .transpose()
    };
    if let Some(end) = time(above)?
        && time(below)?.is_none_or(|own| own > end)
    {
        return wider("/deadline_utc", "a run has no more time");
    }
    Ok(())
}

/// Whether a run in one mode asks at least as often as one in the other. A copy of the project is less than the project itself. In
/// `sandbox_eval` nobody is asked, so what the other modes would ask about is refused there, and no other mode is within it.
const fn is_within(below: RunMode, above: RunMode) -> bool {
    use RunMode::{AcceptEdits, Ask, Plan, SandboxEval, Worktree};
    matches!(
        (below, above),
        (Plan, Plan)
            | (Plan | Ask, Ask)
            | (Plan | Ask | Worktree, Worktree)
            | (Plan | Ask | Worktree | AcceptEdits, AcceptEdits)
            | (SandboxEval, SandboxEval)
    )
}

/// The run, the one above it and so on.
fn line_to(tx: &Transaction<'_>, run_id: &str) -> Result<Vec<Step>> {
    let mut look =
        tx.prepare_cached("SELECT parent_run_id, state, takes_over FROM runs WHERE run_id = ?1")?;
    let mut line = Vec::new();
    let mut next = Some(run_id.to_owned());
    while let Some(run_id) = next {
        let (above, state, took_over): (Option<String>, String, bool) =
            look.query_row([&run_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        next = above;
        line.push(Step {
            run_id,
            state: enum_of(&state)?,
            took_over,
        });
    }
    Ok(line)
}

fn folder_of(tx: &Transaction<'_>, run_id: &str) -> Result<Option<Folder>> {
    let stored: Option<Option<String>> = tx
        .prepare_cached("SELECT folder_json FROM runs WHERE run_id = ?1")?
        .query_row([run_id], |row| row.get(0))
        .optional()?;
    stored.flatten().map(|text| from_stored(&text)).transpose()
}

const BELOW: &str = "WITH RECURSIVE below(run_id, depth) AS (
       SELECT run_id, 1 FROM runs WHERE parent_run_id = ?1
       UNION ALL SELECT r.run_id, b.depth + 1 FROM runs r JOIN below b ON r.parent_run_id = b.run_id)";

/// A run that may still change something.
struct AtWork {
    run_id: String,
    contract: TaskContract,
    folder: Option<Folder>,
}

impl AtWork {
    fn places(&self) -> Vec<Place> {
        places_of(&self.contract, self.folder.as_ref())
    }
}

/// The runs below a run that work: they have not ended, or something that they began goes on after their end. A command needs a moment to
/// stop, and until it has stopped it writes. When nobody knows what became of it (`unknown`), it does not run any more.
fn at_work_below(tx: &Transaction<'_>, run_id: &str) -> Result<Vec<AtWork>> {
    let mut statement = tx.prepare_cached(&format!(
        "{BELOW} SELECT r.run_id, r.contract_json, r.folder_json FROM runs r JOIN below USING (run_id)
         WHERE r.receipt_json IS NULL
            OR EXISTS (SELECT 1 FROM effects e WHERE e.run_id = r.run_id AND e.state IN ('prepared', 'dispatched'))
         ORDER BY r.run_id"
    ))?;
    let rows = statement.query_map([run_id], |row| {
        let folder: Option<String> = row.get(2)?;
        Ok((row.get(0)?, row.get::<_, String>(1)?, folder))
    })?;
    rows.map(|row| {
        let (run_id, contract, folder) = row?;
        Ok(AtWork {
            run_id,
            contract: from_stored(&contract)?,
            folder: folder.map(|text| from_stored(&text)).transpose()?,
        })
    })
    .collect()
}

/// The first run below this one with an effect whose outcome nobody has confirmed or reconciled.
pub(super) fn with_open_effect(tx: &Transaction<'_>, run_id: &str) -> Result<Option<String>> {
    Ok(tx
        .prepare_cached(&format!(
            "{BELOW} SELECT b.run_id FROM below b JOIN effects e USING (run_id)
             WHERE e.state IN ('prepared', 'dispatched', 'unknown') ORDER BY b.run_id LIMIT 1"
        ))?
        .query_row([run_id], |row| row.get(0))
        .optional()?)
}

/// Every run below this one, at any depth, whether it has ended or not. Of two that stand one below the other, the lower one comes first.
fn below_on(connection: &Connection, run_id: &str) -> Result<Vec<String>> {
    let mut statement = connection.prepare_cached(&format!(
        "{BELOW} SELECT run_id FROM below ORDER BY depth DESC, run_id"
    ))?;
    let found = statement.query_map([run_id], |row| row.get(0))?;
    Ok(found.collect::<rusqlite::Result<_>>()?)
}

/// See [`below_on`].
pub fn below(ledger: &Ledger, run_id: &str) -> Result<Vec<String>> {
    ledger.read(|connection| below_on(connection, run_id))
}

/// All runs of one task: the one with which it began, and every run below that one, also whoever has taken over. The next message of a person begins
/// another task.
pub fn of_task(ledger: &Ledger, run_id: &str) -> Result<Vec<String>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare_cached(
            "WITH RECURSIVE line(run_id, above) AS (
               SELECT run_id, parent_run_id FROM runs WHERE run_id = ?1
               UNION ALL SELECT r.run_id, r.parent_run_id FROM runs r JOIN line l ON r.run_id = l.above),
             task(run_id) AS (
               SELECT run_id FROM line WHERE above IS NULL
               UNION ALL SELECT r.run_id FROM runs r JOIN task t ON r.parent_run_id = t.run_id)
             SELECT run_id FROM task",
        )?;
        let found = statement.query_map([run_id], |row| row.get(0))?;
        Ok(found.collect::<rusqlite::Result<_>>()?)
    })
}

/// Ends what still works below a run that has just ended. What such a run has begun stands in its receipt as an open effect, as with
/// every other cancel.
pub(super) fn end_below(tx: &Transaction<'_>, run_id: &str, now: &str) -> Result<()> {
    for below in below_on(tx, run_id)? {
        if load(tx, &below)?.receipt.is_none() {
            end_alone(tx, &below, RunState::Cancelled, ABOVE_ENDED, now)?;
        }
    }
    Ok(())
}
