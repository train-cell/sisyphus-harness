//! The short list of runs.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{contract, fresh_clocked, runs::key};
use harness_ledger::Ledger;
use harness_ledger::runs::{self, CancelRun, RunQuery, SubmitRun};
use harness_ledger::sessions::{self, NewSession};
use harness_protocol::contracts_generated::run_generated::{RunMode, Surface};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;

fn submit(ledger: &Ledger, run: &str, session: &str, surface: Surface, goal: &str) {
    let new = NewSession {
        session_id: Some(session.into()),
        surface,
        mode: RunMode::Ask,
        model_profile: "profile-one".into(),
        project_id: Some("project-one".into()),
        repo_root: None,
        worktree_path: None,
        git_branch: None,
    };
    if sessions::get(ledger, session).is_err() {
        sessions::create(ledger, &new).unwrap();
    }
    let request = SubmitRun {
        key: key(&format!("cmd-{run}")),
        contract: contract(run, session, goal, &[("tests", true)]),
        parent_run_id: None,
    };
    runs::submit_from(ledger, request, None).unwrap();
}

fn ids(ledger: &Ledger, query: &RunQuery) -> Vec<String> {
    let found = runs::list(ledger, query, 50).unwrap();
    found.into_iter().map(|run| run.run_id).collect()
}

#[test]
fn the_newest_come_first_and_each_filter_counts() {
    let (_home, ledger, clock) = fresh_clocked();
    for (run, session, surface) in [
        ("run-a", "one", Surface::Tui),
        ("run-b", "two", Surface::Cron),
        ("run-c", "one", Surface::Tui),
    ] {
        submit(&ledger, run, session, surface, "Διόρθωσε το");
        clock.advance(1_000);
    }
    let cancel = CancelRun {
        key: key("stop"),
        run_id: "run-a".into(),
        reason: "user_cancelled".into(),
        note: None,
    };
    runs::cancel(&ledger, &cancel).unwrap();

    let all = RunQuery::default();
    assert_eq!(ids(&ledger, &all), ["run-c", "run-b", "run-a"]);
    let one = RunQuery {
        session_id: Some("one".into()),
        ..all.clone()
    };
    assert_eq!(ids(&ledger, &one), ["run-c", "run-a"]);
    let open = RunQuery {
        open: Some(true),
        ..all.clone()
    };
    assert_eq!(ids(&ledger, &open), ["run-c", "run-b"]);
    let ended = RunQuery {
        open: Some(false),
        ..all.clone()
    };
    assert_eq!(ids(&ledger, &ended), ["run-a"]);
    let few = RunQuery {
        limit: Some(1),
        ..all.clone()
    };
    assert_eq!(ids(&ledger, &few), ["run-c"]);
    let other = RunQuery {
        project_id: Some("project-two".into()),
        ..all.clone()
    };
    assert!(ids(&ledger, &other).is_empty());

    let of_a_person = RunQuery {
        origin_id: Some(OriginId::User),
        limit: Some(1),
        ..all.clone()
    };
    assert_eq!(ids(&ledger, &of_a_person), ["run-c"]);
    let of_the_calendar = RunQuery {
        origin_id: Some(OriginId::CronRun),
        ..all.clone()
    };
    assert_eq!(ids(&ledger, &of_the_calendar), ["run-b"]);

    let found = runs::list(&ledger, &all, 50).unwrap();
    assert_eq!(
        (found[1].origin_id.as_str(), found[2].origin_id.as_str()),
        ("cron_run", "user")
    );
    assert_eq!(
        (found[2].state.as_str(), found[2].state_reason.as_deref()),
        ("cancelled", Some("user_cancelled"))
    );
}

/// The first version of the ledger wrote down no origin. A run from then is found as `run.get` finds it, as work of a person: nothing else
/// could begin one.
#[test]
fn a_run_from_before_the_origins_is_in_the_list() {
    let (home, ledger, _clock) = fresh_clocked();
    submit(&ledger, "run-a", "one", Surface::Tui, "Παλιό");
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    raw.execute("DELETE FROM run_origins", []).unwrap();
    let found = runs::list(&ledger, &RunQuery::default(), 50).unwrap();
    assert_eq!(
        (found[0].run_id.as_str(), found[0].origin_id.as_str()),
        ("run-a", "user")
    );
}

#[test]
fn a_long_goal_is_cut_between_two_letters() {
    let (_home, ledger, _clock) = fresh_clocked();
    submit(&ledger, "run-a", "one", Surface::Tui, &"ώ".repeat(5_000));
    let found = runs::list(&ledger, &RunQuery::default(), 50).unwrap();
    assert_eq!(found[0].goal, "ώ".repeat(200));
}
