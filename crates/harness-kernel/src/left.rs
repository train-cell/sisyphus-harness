//! Switches of a live version that were cut off and that no start could end: a person has written into the live folder meanwhile, or the
//! version from before is damaged (plan §10.4, Appendix J4). Nobody goes on with them, so they stand in nobody's way: a change can end, a part
//! can go back or be put away, and every run has the version that nobody has said no to (`rollout::versions_in`).

use crate::app::App;
use crate::errors::KernelError;
use crate::troubles::Trouble;
use harness_ledger::evolution::candidates::{self, CandidateStatus as Status};
use harness_ledger::evolution::rollout;
use harness_ledger::journal::{self, Left, Safe};
use harness_ledger::{LedgerError, Space, Transaction};
use std::sync::TryLockError;

const LOST: &str =
    "its switch was cut off, and the version from before is damaged, so nobody has the part";

/// Ends what is left of the changes that have ended, and ends a change whose switch has left its part without a whole version. Who asks for
/// something else does not wait for the store: the next one who comes by does it then.
pub fn tidy(app: &App) {
    match app.store_acts.try_lock() {
        Ok(_one_at_a_time) => tidy_held(app),
        Err(TryLockError::Poisoned(_one_at_a_time)) => tidy_held(app),
        Err(TryLockError::WouldBlock) => {}
    }
}

/// The same for a caller that holds `App::store_acts`. What cannot be done is told: whatever was asked for is done already.
pub fn tidy_held(app: &App) {
    let left = match journal::left(&app.ledger) {
        Ok(left) => left,
        Err(error) => return tell(app, error.code(), None),
    };
    for one in &left {
        if let Err(error) = tidy_one(app, one) {
            tell(app, error.code, Some(one));
        }
    }
}

fn tell(app: &App, code: &'static str, left: Option<&Left>) {
    app.troubles.tell(Trouble {
        code,
        artifact_id: left.map(|left| left.artifact_id.clone()),
        candidate_id: left.and_then(|left| left.candidate_id.clone()),
        detail: "a switch that was cut off could not be ended",
    });
}

fn tidy_one(app: &App, left: &Left) -> Result<(), KernelError> {
    let (ledger, part) = (&app.ledger, &left.artifact_id);
    let is_lost = match &left.safe {
        Safe::Version(sha256) => !app.store.artifacts.is_whole(part, sha256)?,
        Safe::Nothing => false,
        Safe::Unknown => true,
    };
    if is_lost {
        app.troubles.tell(Trouble {
            code: "ERR_ARTIFACT_CORRUPT",
            artifact_id: Some(part.clone()),
            candidate_id: left.candidate_id.clone(),
            detail: "a switch was cut off and the version to go back to is damaged, so every run goes without this part",
        });
    }
    let Some(id) = &left.candidate_id else {
        return Ok(());
    };
    let change = ledger.read(|connection| candidates::columns_on(connection, id))?;
    let Some(status) = change.map(|change| change.status) else {
        return Ok(());
    };
    let has_ended = matches!(
        status,
        Status::Rejected | Status::RolledBack | Status::Undecided
    );
    if has_ended && !is_lost {
        app.store.artifacts.give_up_switches(part)?;
    }
    // Then the part stays as it is, so that the runs go on without it, until its owner takes it back or puts it away.
    if is_lost && !has_ended && status != Status::Promoted {
        let take_back = |tx: &Transaction<'_>| rollout::take_back_in(ledger, tx, id, LOST);
        ledger.write_with(Space::Reserve, take_back)?;
    }
    Ok(())
}

/// A step forward waits until a person has said what they want: the new version, by its files, or the old one, by a no.
pub fn check_none(app: &App, artifact_id: &str) -> Result<(), KernelError> {
    if has_left(app, artifact_id)? {
        let what = "a switch of this part was cut off, and its files are not the ones of a version";
        return Err(LedgerError::ReconcileRequired(what.into()).into());
    }
    Ok(())
}

fn has_left(app: &App, artifact_id: &str) -> Result<bool, KernelError> {
    let left = journal::left(&app.ledger)?;
    Ok(left.iter().any(|one| one.artifact_id == artifact_id))
}

/// Ends every switch of this part that was cut off, for its owner, who takes it back or puts it away. The answer says whether there was one.
/// The caller holds `App::store_acts`.
pub fn give_up(app: &App, artifact_id: &str) -> Result<bool, KernelError> {
    let has_left = has_left(app, artifact_id)?;
    if has_left {
        app.store.artifacts.give_up_switches(artifact_id)?;
    }
    Ok(has_left)
}
