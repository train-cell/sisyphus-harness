//! The folder that a run works in (decision 0002, "The folder of a run"). It is never the app home, a part of it or a folder around it: there
//! lie the settings that hold every run, the kill switch and the tokens. And it is the folder that was there when the run was made, by its
//! real path and its numbers, whatever the name in the contract leads to later.

use crate::app::App;
use crate::errors::KernelError;
use crate::places::{folder_at, overlap, real_or_new};
use harness_ledger::runs::{self, Folder, RunRecord};
use harness_trust::{Code, TrustError};
use std::path::Path;

/// Refuses a real place that is, holds or lies in the app home.
fn check_apart(app: &App, place: &Path) -> Result<(), KernelError> {
    if overlap(place, &real_or_new(app.home.root())) {
        return Err(TrustError::new(
            Code::PathProtected,
            "the app home, a part of it or a folder around it is no project",
        )
        .into());
    }
    Ok(())
}

/// The folder of a run that is made now, or nothing when none is there. Such a run can talk, and no tool works for it.
pub fn of_new_run(app: &App, root: &str) -> Result<Option<Folder>, KernelError> {
    let place = real_or_new(Path::new(root));
    check_apart(app, &place)?;
    // A command that runs could read everything in the new project, and run its programs under a name of the owner's `PATH`.
    if app.guards.has_open(&place) {
        return Err(KernelError::paused(
            "a command that runs now has this folder open; it can be a project when the command has ended",
        ));
    }
    Ok(folder_at(&place))
}

/// The folder of a run at a call of it. `found` is where the name in its contract leads now.
pub fn of_run(app: &App, run: &RunRecord, found: &Path) -> Result<Folder, KernelError> {
    // The system has two ways to say a real path, and they can write an accent in two ways. Here it is always the same one.
    let real = &real_or_new(found);
    check_apart(app, real)?;
    let made_for = runs::folder_of(&app.ledger, &run.run_id)?;
    folder_at(real)
        .filter(|now| made_for.as_ref() == Some(now))
        .ok_or_else(|| {
            TrustError::new(
                Code::PathChanged,
                "the folder of the project is not the one that this run was made for; make a new run",
            )
            .into()
        })
}
