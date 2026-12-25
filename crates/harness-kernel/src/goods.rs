//! The way back to the last good state (plan §10.4 "Drift check", Appendix J4). It needs no model, no gate and no switch. The plan is
//! written down first, and then each part moves alone, so a program that was killed goes on with the parts that are left.
//!
//! What a person has edited is shown and stays. Whatever else is wrong with one part is shown too, and the others go back.

use crate::app::App;
use crate::errors::{KernelError, short};
use crate::logs;
use crate::rollout::readable_items;
use crate::troubles::Trouble;
use harness_ledger::evolution::brake;
use harness_ledger::evolution::goods::{self, GoodState, Reason, Restore, Step};
use harness_ledger::{Connection, LedgerError, Space, is_unreadable};
use harness_store::{ErrorCode, StoreError};
use serde_json::{Value, json};
use std::sync::PoisonError;

/// What would move now, and what stays because a person has edited it. Nothing changes.
pub fn preview(app: &App, state: &GoodState) -> Result<Value, KernelError> {
    // It only reads, so it also works on a full disk.
    let steps = planned(app, state, Reason::Owner)?;
    let (mut go, mut stay) = (Vec::new(), Vec::new());
    for step in steps {
        match check(app, &step) {
            Ok(()) => go.push(step),
            Err(error) => stay.push(stays(&step, &error)),
        }
    }
    Ok(json!({"parts": go, "left": stay}))
}

/// What has to move. A part that was put away since comes back with the version that it had then, and goes back from there.
fn planned(app: &App, state: &GoodState, why: Reason) -> Result<Vec<Step>, KernelError> {
    let (live, unreadable) = readable_items(app)?;
    let read =
        |connection: &Connection| goods::steps_on(connection, state, &live, why == Reason::Owner);
    let mut steps = app.ledger.read(read)?;
    for artifact_id in unreadable {
        if steps.iter().all(|step| step.artifact_id != artifact_id) {
            steps.push(Step {
                to_sha256: state.items.get(&artifact_id).cloned(),
                artifact_id,
                from_sha256: None,
            });
        }
    }
    for step in &mut steps {
        if step.from_sha256.is_none() {
            // A damaged one is left where it is, and is named with the reason (`check`).
            step.from_sha256 = app
                .store
                .artifacts
                .archived_version(&step.artifact_id)
                .unwrap_or_default();
        }
    }
    Ok(steps)
}

/// Brings the parts back to this state, also on a full disk. The caller holds `App::store_acts`. One that was cut off is ended first: a plan
/// that reads is gone through, and one that does not is replaced by the new one, which holds all that is not back yet.
pub fn restore(app: &App, state: &GoodState, why: Reason) -> Result<Value, KernelError> {
    match goods::open_restore(&app.ledger) {
        Ok(Some(open)) => drop(finish(app, &open)?),
        Ok(None) => {}
        Err(error) if is_unreadable(&error) => {}
        Err(error) => return Err(error.into()),
    }
    let steps = planned(app, state, why)?;
    let (restore, unreadable) = app.ledger.write_with(Space::Reserve, |tx| {
        let unreadable = goods::end_unreadable_in(&app.ledger, tx)?;
        let restore = goods::begin_restore_in(&app.ledger, tx, state, why, &steps)?;
        Ok((restore, unreadable))
    })?;
    if unreadable > 0 {
        app.troubles.tell(Trouble {
            code: "ERR_LEDGER_CORRUPT",
            artifact_id: None,
            candidate_id: None,
            detail: "the record of a way back to the last good state did not read, and it was planned anew",
        });
    }
    crate::fault::point("kernel.restore.after_plan");
    finish(app, &restore)
}

/// Goes on with a way back that was cut off, before anybody can ask for anything. One that cannot go on stays open and is told: until it
/// is at its end no change goes on by itself.
pub fn resume(app: &App) {
    let _one_at_a_time = app
        .store_acts
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let line = match go_on(app) {
        Ok(None) => return,
        Ok(Some(result)) => {
            tell_what_stays(app, &result);
            let id = result["restore_id"].as_str().unwrap_or_default();
            format!("the way back {id} went on and is at its end")
        }
        Err(error) => format!(
            "the way back to the last good state stays open: {}",
            error.code
        ),
    };
    logs::line(&app.home, &line);
}

fn go_on(app: &App) -> Result<Option<Value>, KernelError> {
    let unreadable = app.ledger.read(goods::unreadable_on)?;
    if let Some((_, why)) = unreadable.last() {
        // It led to the newest good state. One that the owner has kept since is what they want now.
        let state = goods::newest(&app.ledger)?;
        let state = state.ok_or_else(|| LedgerError::NotFound("a good state".into()))?;
        return restore(app, &state, *why).map(Some);
    }
    let open = goods::open_restore(&app.ledger)?;
    open.map(|open| finish(app, &open)).transpose()
}

/// Nobody waits for this answer, so whoever looks at the health of the kernel hears of it.
fn tell_what_stays(app: &App, result: &Value) {
    for one in result["left"].as_array().into_iter().flatten() {
        app.troubles.tell(Trouble {
            code: "ERR_RECONCILE_REQUIRED",
            artifact_id: one["artifact_id"].as_str().map(str::to_owned),
            candidate_id: None,
            detail: "the way back to the last good state could not bring this part back",
        });
    }
}

fn finish(app: &App, restore: &Restore) -> Result<Value, KernelError> {
    let (mut moved, mut left) = (Vec::new(), Vec::new());
    for step in &restore.steps {
        match take(app, step) {
            Ok(()) => moved.push(step),
            Err(error) => left.push(stays(step, &error)),
        }
        crate::fault::point("kernel.restore.after_part");
    }
    let result = json!({
        "restore_id": restore.restore_id,
        "state_id": restore.state_id,
        "why": restore.why,
        "parts": moved,
        "left": left,
    });
    app.ledger.write_with(Space::Reserve, |tx| {
        if restore.why == Reason::Owner {
            // The owner has looked, so whoever is not stopped for itself may go on (J4).
            brake::release_in(&app.ledger, tx, None, brake::Why::Owner)?;
        }
        goods::end_restore_in(&app.ledger, tx, &restore.restore_id, &result)
    })?;
    Ok(result)
}

fn moved_on() -> StoreError {
    StoreError::new(
        ErrorCode::InvalidTransition,
        "another version has become the live one meanwhile",
    )
}

/// Whether a part can go back now.
fn check(app: &App, step: &Step) -> Result<(), StoreError> {
    let artifacts = &app.store.artifacts;
    if step.to_sha256.is_some() && artifacts.archived()?.contains(&step.artifact_id) {
        return artifacts.check_restore(&step.artifact_id);
    }
    let now = artifacts.check_change(&step.artifact_id, step.to_sha256.as_deref())?;
    if now == step.from_sha256 || now == step.to_sha256 {
        Ok(())
    } else {
        Err(moved_on())
    }
}

/// Moves one part back. One that is there already is done.
fn take(app: &App, step: &Step) -> Result<(), StoreError> {
    let (artifacts, id) = (&app.store.artifacts, step.artifact_id.as_str());
    if step.to_sha256.is_some() && artifacts.archived()?.iter().any(|one| one == id) {
        artifacts.restore(id)?;
    }
    check(app, step)?;
    let now = artifacts.current(id)?;
    match step.to_sha256.as_deref() {
        to if now.as_deref() == to => Ok(()),
        None => artifacts.withdraw(id).map(drop),
        // From nothing there is no way back, only a switch to the version of then.
        Some(to) if now.is_none() => artifacts.promote(id, to).map(drop),
        Some(to) => artifacts.rollback(id, to).map(drop),
    }
}

/// A part that cannot go back stays as it is, and is shown with the reason. The way back is for the day on which something is wrong, so one
/// part keeps no other one from it, whatever the reason is.
fn stays(step: &Step, error: &StoreError) -> Value {
    json!({
        "artifact_id": step.artifact_id,
        "code": error.code().as_str(),
        "detail": short(error.message()),
    })
}

/// The newest good state, when it is the one that the caller has seen.
pub fn seen(app: &App, state_id: &str) -> Result<GoodState, KernelError> {
    let newest = goods::newest(&app.ledger)?;
    let state = newest.ok_or_else(|| LedgerError::NotFound("a good state".into()))?;
    if state.state_id == state_id {
        Ok(state)
    } else {
        Err(LedgerError::StaleBase.into())
    }
}
