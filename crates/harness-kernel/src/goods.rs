//! The way back to the last good state (plan §10.4 "Drift check", Appendix J4). It needs no model, no gate and no switch. The plan is
//! written down first, and then each part moves alone, so a program that was killed goes on with the parts that are left.
//!
//! What a person has edited is shown and stays.

use crate::app::App;
use crate::errors::{KernelError, short};
use crate::logs;
use crate::rollout::live_items;
use harness_ledger::LedgerError;
use harness_ledger::evolution::brake;
use harness_ledger::evolution::goods::{self, GoodState, Reason, Restore, Step};
use harness_store::{ErrorCode, StoreError};
use serde_json::{Value, json};
use std::sync::PoisonError;

/// What would move now, and what stays because a person has edited it. Nothing changes.
pub fn preview(app: &App, state: &GoodState) -> Result<Value, KernelError> {
    let live = live_items(app)?;
    let steps = app
        .ledger
        .write(|tx| goods::steps_on(tx, state, &live, true))?;
    let (mut go, mut stay) = (Vec::new(), Vec::new());
    for step in steps {
        match check(app, &step) {
            Ok(()) => go.push(step),
            Err(error) => stay.push(stays(&step, &error)?),
        }
    }
    Ok(json!({"parts": go, "left": stay}))
}

/// Brings the parts back to this state. The caller holds `App::store_acts`.
pub fn restore(app: &App, state: &GoodState, why: Reason) -> Result<Value, KernelError> {
    if let Some(open) = goods::open_restore(&app.ledger)? {
        finish(app, &open)?;
    }
    let live = live_items(app)?;
    let restore = app.ledger.write(|tx| {
        let steps = goods::steps_on(tx, state, &live, why == Reason::Owner)?;
        goods::begin_restore_in(&app.ledger, tx, state, why, &steps)
    })?;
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
    let done = match goods::open_restore(&app.ledger) {
        Ok(None) => return,
        Ok(Some(open)) => finish(app, &open).map(|_| open.restore_id),
        Err(error) => Err(error.into()),
    };
    let line = match done {
        Ok(id) => format!("the way back {id} went on and is at its end"),
        Err(error) => format!(
            "the way back to the last good state stays open: {}",
            error.code
        ),
    };
    logs::line(&app.home, &line);
}

fn finish(app: &App, restore: &Restore) -> Result<Value, KernelError> {
    let (mut moved, mut left) = (Vec::new(), Vec::new());
    for step in &restore.steps {
        match take(app, step) {
            Ok(()) => moved.push(step),
            Err(error) => left.push(stays(step, &error)?),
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
    app.ledger.write(|tx| {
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
    if step.from_sha256.is_none() && artifacts.archived()?.contains(&step.artifact_id) {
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

/// A part that a person has edited, or that is damaged, stays as it is and is shown. Every other failure ends the call, and the way back
/// stays open.
fn stays(step: &Step, error: &StoreError) -> Result<Value, KernelError> {
    let code = error.code();
    if matches!(
        code,
        ErrorCode::HumanDriftDetected
            | ErrorCode::ArtifactPath
            | ErrorCode::ArtifactCorrupt
            | ErrorCode::ManifestMismatch
            | ErrorCode::NotFound
            | ErrorCode::InvalidTransition
    ) {
        return Ok(json!({
            "artifact_id": step.artifact_id,
            "code": code.as_str(),
            "detail": short(error.message()),
        }));
    }
    Err(StoreError::new(code, error.message()).into())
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
