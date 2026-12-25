//! Where a run comes from: written once with the run, and read together with everything above it. Also the runs that a person
//! waits for.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{contract, fresh_clocked, runs::key};
use harness_ledger::runs::{self, SubmitRun};
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::{Ledger, LedgerError};
use harness_protocol::contracts_generated::run_generated::{RunMode, RunState, Surface};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;

fn session(ledger: &Ledger, id: &str, surface: Surface) {
    let new = NewSession {
        session_id: Some(id.into()),
        surface,
        mode: RunMode::Ask,
        model_profile: "profile-one".into(),
        project_id: Some("project-one".into()),
        repo_root: None,
        worktree_path: None,
        git_branch: None,
    };
    sessions::create(ledger, &new).unwrap();
}

fn submit(
    ledger: &Ledger,
    run: &str,
    session: &str,
    parent: Option<&str>,
    origin: Option<OriginId>,
) -> Result<bool, LedgerError> {
    let request = SubmitRun {
        key: key(&format!("cmd-{run}")),
        contract: contract(run, session, "Διόρθωσε", &[("tests", true)]),
        parent_run_id: parent.map(str::to_owned),
    };
    runs::submit_from(ledger, request, origin).map(|answer| answer.replayed)
}

fn origins(ledger: &Ledger, run: &str) -> Vec<OriginId> {
    ledger.write(|tx| runs::origins_in(tx, run)).unwrap()
}

#[test]
fn a_run_that_says_nothing_comes_from_its_parent_or_its_session() {
    let (_home, ledger, _clock) = fresh_clocked();
    for (id, surface, origin) in [
        ("tui", Surface::Tui, OriginId::User),
        ("cron", Surface::Cron, OriginId::CronRun),
        ("eval", Surface::Eval, OriginId::EvalRun),
    ] {
        session(&ledger, id, surface);
        submit(&ledger, id, id, None, None).unwrap();
        assert_eq!(origins(&ledger, id), [origin]);
    }
    submit(&ledger, "below", "tui", Some("cron"), None).unwrap();
    assert_eq!(origins(&ledger, "below"), [OriginId::CronRun; 2]);
}

#[test]
fn the_origins_are_those_of_the_run_and_of_every_run_above_it() {
    let (_home, ledger, _clock) = fresh_clocked();
    session(&ledger, "tui", Surface::Tui);
    submit(&ledger, "a", "tui", None, None).unwrap();
    submit(&ledger, "b", "tui", Some("a"), Some(OriginId::EvolveTrial)).unwrap();
    submit(&ledger, "c", "tui", Some("b"), Some(OriginId::User)).unwrap();
    assert_eq!(
        origins(&ledger, "c"),
        [OriginId::User, OriginId::EvolveTrial, OriginId::User]
    );
    let missing = ledger.write(|tx| runs::origins_in(tx, "nobody"));
    assert_eq!(missing.unwrap_err().code(), "ERR_NOT_FOUND");
}

/// Whatever a run of an evaluation or of the calendar says about itself, it is work of an evaluation or of the calendar, and no
/// person waits for it.
#[test]
fn a_session_without_a_person_cannot_be_talked_away() {
    let (_home, ledger, _clock) = fresh_clocked();
    for (id, surface, origin) in [
        ("eval", Surface::Eval, OriginId::EvalRun),
        ("cron", Surface::Cron, OriginId::CronRun),
    ] {
        session(&ledger, id, surface);
        let user = Some(OriginId::User);
        submit(&ledger, id, id, None, user).unwrap();
        assert_eq!(origins(&ledger, id), [OriginId::User, origin]);
        assert!(!runs::is_for_a_person(&ledger, id, None, user).unwrap());
    }
}

#[test]
fn an_origin_is_part_of_the_command_and_never_changes() {
    let (_home, ledger, _clock) = fresh_clocked();
    session(&ledger, "tui", Surface::Tui);
    let trial = Some(OriginId::EvolveTrial);
    assert!(!submit(&ledger, "a", "tui", None, trial).unwrap());
    assert!(submit(&ledger, "a", "tui", None, trial).unwrap());
    for other in [None, Some(OriginId::User)] {
        assert_eq!(
            submit(&ledger, "a", "tui", None, other).unwrap_err().code(),
            "ERR_COMMAND_CONFLICT"
        );
    }
    assert_eq!(origins(&ledger, "a"), [OriginId::EvolveTrial]);
}

#[test]
fn a_person_waits_for_open_runs_of_their_own_that_still_move() {
    let (_home, ledger, clock) = fresh_clocked();
    for (id, surface) in [
        ("tui", Surface::Tui),
        ("cron", Surface::Cron),
        ("eval", Surface::Eval),
    ] {
        session(&ledger, id, surface);
        submit(&ledger, id, id, None, None).unwrap();
    }
    submit(&ledger, "trial", "tui", None, Some(OriginId::GrowthTrial)).unwrap();
    submit(&ledger, "said-user", "eval", None, Some(OriginId::User)).unwrap();
    let before = ledger.now();
    assert_eq!(runs::foreground(&ledger, &before).unwrap(), 1);
    clock.advance(60_000);
    assert_eq!(runs::foreground(&ledger, &before).unwrap(), 1);
    assert_eq!(runs::foreground(&ledger, &ledger.now()).unwrap(), 0);
    runs::take_lease(&ledger, "tui").unwrap();
    assert_eq!(runs::foreground(&ledger, &ledger.now()).unwrap(), 1);
    let cancel = runs::CancelRun {
        key: key("cmd-cancel"),
        run_id: "tui".into(),
        reason: "user_cancelled".into(),
        note: None,
    };
    let cancelled = runs::cancel(&ledger, &cancel).unwrap().value;
    assert_eq!(cancelled.state, RunState::Cancelled);
    assert_eq!(runs::foreground(&ledger, &before).unwrap(), 0);
}
