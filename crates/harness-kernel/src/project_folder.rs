//! The folder that a run works in (decision 0002, "The folder of a run"). It is never the app home, a part of it or a folder around it: there
//! lie the settings that hold every run, the kill switch and the tokens. And it is the folder that was there when the run was made, by its
//! real path and its numbers, whatever the name in the contract leads to later.

use crate::app::App;
use crate::base::checkout_of;
use crate::errors::KernelError;
use crate::places::{folder_at, lies_in, overlap, real_or_new};
use harness_ledger::LedgerError;
use harness_ledger::runs::{self, Folder, RunRecord};
use harness_trust::paths::holds_a_home;
use harness_trust::sandbox::git_folders;
use harness_trust::{Code, TrustError};
use std::path::{Path, PathBuf};

/// Refuses a real place that is, holds or lies in the app home, and one that is or holds the folder for temporary files.
fn check_apart(app: &App, place: &Path) -> Result<(), KernelError> {
    if overlap(place, &real_or_new(app.home.root())) {
        return Err(TrustError::new(
            Code::PathProtected,
            "the app home, a part of it or a folder around it is no project",
        )
        .into());
    }
    // The kernel lays the files of a plugin there while it judges them, and starts a kernel for them with tokens of its own (`Place`).
    if lies_in(&real_or_new(&std::env::temp_dir()), place) {
        return Err(TrustError::new(
            Code::PathProtected,
            "the folder for the temporary files of the kernel, or a folder around it, is no project; use a folder in it, or start the \
             kernel with another TMPDIR",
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

/// Every folder in which a run works or has worked, by its real path. A model can write there, so nothing in one of them says what a program of
/// the kernel does. No run works in a home as a whole (`PathGuard`), and everything that the owner has lies below it.
pub fn of_every_run(app: &App) -> Result<Vec<PathBuf>, KernelError> {
    let named = runs::folders_of_projects(&app.ledger)?;
    let real = named.iter().map(|folder| real_or_new(Path::new(folder)));
    Ok(real
        .filter(|folder| folder.is_absolute() && !holds_a_home(folder))
        .collect())
}

/// Whether this folder is a copy of the one of another run: a worktree of the same repository, and in it the same part. What a `.git` file
/// says is believed only when the data that it names point back to it, so no folder makes itself a copy. The main checkout of a repository is
/// no copy of a worktree: it is the folder of a person. And no folder is a copy of itself, so for the usual run nothing is read.
pub fn is_copy_of(app: &App, folder: &Folder, run_id: &str) -> Result<bool, KernelError> {
    let above = match runs::folder_of(&app.ledger, run_id) {
        Ok(Some(above)) => above,
        // The ledger refuses a run below one that is not there, with its own answer.
        Ok(None) | Err(LedgerError::NotFound(_)) => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    if *folder == above {
        return Ok(false);
    }
    let (own, above) = (Path::new(&folder.path), Path::new(&above.path));
    let (Ok(Some(copy)), Ok(Some(first))) = (checkout_of(own), checkout_of(above)) else {
        return Ok(false);
    };
    let is_same_part = own.strip_prefix(copy.top).ok() == above.strip_prefix(first.top).ok();
    let believed = git_folders(copy.top).unwrap_or_default();
    Ok(is_same_part && copy.shared == first.shared && believed == [copy.shared])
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
