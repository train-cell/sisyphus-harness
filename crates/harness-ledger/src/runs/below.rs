//! A run below another one: a helper of a task, or the run that goes on for one that failed (plan §8.3, decision D32). The ledger holds
//! three rules for it, in the transaction that creates or ends a run, so no caller can forget them and no two callers can meet between
//! the look and the write:
//!
//! 1. It may do nothing that the run above it may not.
//! 2. Of the runs of one task that work at once, no two may change the same place. A run and the one above it are no such pair: the one
//!    above waits, and what the lower one may change is a part of its own.
//! 3. It does not outlive the run above it, and nothing begins below a task that somebody has cancelled.

use super::finish::end_by_kernel;
use super::load;
use crate::clock::utc_input;
use crate::codec::{from_stored, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use harness_protocol::contracts_generated::run_generated::{RunMode, RunState, TaskContract};
use rusqlite::{Connection, Transaction};
use unicode_normalization::UnicodeNormalization;

/// The state reason of a run that ended because the run above it did.
pub const ABOVE_ENDED: &str = "above_ended";
/// Another run of the same task may change this place now. When that one has ended, the place is free.
pub const WRITE_TAKEN: &str = "ERR_WRITE_TAKEN";

/// Asked before a run is written below `parent`.
pub(super) fn check(tx: &Transaction<'_>, contract: &TaskContract, parent: &str) -> Result<()> {
    let line = line_to(tx, parent)?;
    for (above, state) in &line {
        if *state == RunState::Cancelled {
            return Err(LedgerError::InvalidTransition {
                from: text_of(state)?,
                to: format!("the beginning of a run below {above}"),
            });
        }
    }
    check_rights(&load(tx, parent)?.contract, contract)?;
    let places = places_of(contract);
    let root = line.last().map_or(parent, |(root, _)| root.as_str());
    for (run_id, other) in open_below(tx, root)? {
        if line.iter().any(|(above, _)| *above == run_id) {
            continue;
        }
        let taken = places_of(&other);
        if let Some((place, _)) = places
            .iter()
            .find(|(_, place)| taken.iter().any(|(_, other)| meet(place, other)))
        {
            return Err(LedgerError::Refused {
                code: WRITE_TAKEN,
                rpc: -32002,
                message: format!("run {run_id} of the same task may change {place} now"),
            });
        }
    }
    Ok(())
}

/// Whether the lower contract asks for something that the upper one does not have.
fn check_rights(above: &TaskContract, below: &TaskContract) -> Result<()> {
    let wider = |path: &str, message: &str| {
        Err(LedgerError::ContractRule {
            path: path.into(),
            message: format!("{message} than the run above it"),
        })
    };
    if above.project.project_id != below.project.project_id {
        return Err(LedgerError::ContractRule {
            path: "/project/project_id".into(),
            message: "a run belongs to the project of the run above it".into(),
        });
    }
    if !is_within(below.mode, above.mode) {
        return wider("/mode", "a run asks no less often");
    }
    let held = places_of(above);
    let is_held = |(_, place): &(String, Vec<String>)| {
        held.iter().any(|(_, holder)| place.starts_with(holder))
    };
    if !places_of(below).iter().all(is_held) {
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

/// Whether a run in one mode asks at least as often as one in the other. A copy of the project is less than the project itself.
const fn is_within(below: RunMode, above: RunMode) -> bool {
    use RunMode::{AcceptEdits, Ask, Plan, SandboxEval, Worktree};
    matches!(
        (below, above),
        (Plan, _)
            | (Ask, Ask | Worktree | AcceptEdits)
            | (Worktree, Worktree | AcceptEdits)
            | (AcceptEdits, AcceptEdits)
            | (SandboxEval, SandboxEval)
    )
}

/// The places that a run may change: as the contract has them, and in parts that are the same for every spelling of one place. A disk can
/// hold `A` and `a` for one name, and a letter can be written in two ways. No link is followed: the permissions open nothing behind one.
fn places_of(contract: &TaskContract) -> Vec<(String, Vec<String>)> {
    if contract.mode == RunMode::Plan {
        return Vec::new();
    }
    let parts = |place: &str| {
        place
            .split('/')
            .filter(|name| !name.is_empty() && *name != ".")
            .map(folded)
            .collect()
    };
    contract
        .editable_scope
        .iter()
        .map(|place| (place.0.clone(), parts(&place.0)))
        .collect()
}

/// Down and up again: some letters have two small forms, like the sigma at the end of a word, and only one large one.
fn folded(name: &str) -> String {
    let small: String = name.nfd().collect::<String>().to_lowercase();
    small.to_uppercase().nfc().collect()
}

/// True when one of two places is the other one or lies in it.
fn meet(one: &[String], other: &[String]) -> bool {
    one.starts_with(other) || other.starts_with(one)
}

/// The run, the one above it and so on, with their states.
fn line_to(tx: &Transaction<'_>, run_id: &str) -> Result<Vec<(String, RunState)>> {
    let mut line = Vec::new();
    let mut next = Some(run_id.to_owned());
    while let Some(run_id) = next {
        let record = load(tx, &run_id)?;
        next = record.parent_run_id;
        line.push((run_id, record.state));
    }
    Ok(line)
}

const BELOW: &str = "WITH RECURSIVE below(run_id) AS (
       SELECT run_id FROM runs WHERE parent_run_id = ?1
       UNION SELECT r.run_id FROM runs r JOIN below b ON r.parent_run_id = b.run_id)";

fn below_on(connection: &Connection, run_id: &str) -> Result<Vec<String>> {
    let mut statement =
        connection.prepare_cached(&format!("{BELOW} SELECT run_id FROM below ORDER BY run_id"))?;
    let found = statement.query_map([run_id], |row| row.get(0))?;
    Ok(found.collect::<rusqlite::Result<_>>()?)
}

/// The runs below a run that have not ended, with their contracts.
fn open_below(connection: &Connection, run_id: &str) -> Result<Vec<(String, TaskContract)>> {
    let mut statement = connection.prepare_cached(&format!(
        "{BELOW} SELECT r.run_id, r.contract_json FROM runs r JOIN below USING (run_id)
         WHERE r.receipt_json IS NULL ORDER BY r.run_id"
    ))?;
    let rows = statement.query_map([run_id], |row| Ok((row.get(0)?, row.get::<_, String>(1)?)))?;
    rows.map(|row| {
        let (run_id, contract) = row?;
        Ok((run_id, from_stored(&contract)?))
    })
    .collect()
}

/// Every run below this one, at any depth, whether it has ended or not.
pub fn below(ledger: &Ledger, run_id: &str) -> Result<Vec<String>> {
    ledger.read(|connection| below_on(connection, run_id))
}

/// Ends what still works below a run that has just ended. What such a run has begun stands in its receipt as an open effect, as with
/// every other cancel.
pub(super) fn end_below(tx: &Transaction<'_>, run_id: &str, now: &str) -> Result<()> {
    for below in below_on(tx, run_id)? {
        // The end of one is the end of those below it, so a later one may have its receipt by now.
        if load(tx, &below)?.receipt.is_none() {
            end_by_kernel(tx, &below, RunState::Cancelled, ABOVE_ENDED, now)?;
        }
    }
    Ok(())
}
