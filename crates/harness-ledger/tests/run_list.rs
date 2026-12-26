//! The short list of runs.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{contract, fresh_clocked, runs::key};
use harness_ledger::Ledger;
use harness_ledger::error::LedgerError;
use harness_ledger::runs::{self, CancelRun, RunQuery, SubmitRun};
use harness_ledger::sessions::{self, NewSession};
use harness_protocol::contracts_generated::run_generated::{RunMode, Surface, TerminalState};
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

fn submit_on(ledger: &Ledger, run: &str, session: &str, branch: &str, goal: &str) {
    let new = NewSession {
        session_id: Some(session.into()),
        surface: Surface::Studio,
        mode: RunMode::Ask,
        model_profile: "profile-one".into(),
        project_id: Some("project-one".into()),
        repo_root: None,
        worktree_path: None,
        git_branch: Some(branch.into()),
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

/// A list of runs without a word: by branch, by how it ended, by time, and in pages that go on from a cursor.
#[test]
fn the_filters_of_the_list_narrow_it_and_the_cursor_pages_through_it() {
    let (_home, ledger, clock) = fresh_clocked();
    for (run, session, branch) in [
        ("run-a", "one", "main"),
        ("run-b", "two", "feature"),
        ("run-c", "three", "main"),
        ("run-d", "three", "main"),
    ] {
        submit_on(&ledger, run, session, branch, "Διόρθωσε το");
        clock.advance(1_000);
    }
    let cancel = CancelRun {
        key: key("stop"),
        run_id: "run-a".into(),
        reason: "user_cancelled".into(),
        note: None,
    };
    runs::cancel(&ledger, &cancel).unwrap();

    let all = runs::list(&ledger, &RunQuery::default(), 50).unwrap();
    let stamp = |run: &str| {
        all.iter()
            .find(|one| one.run_id == run)
            .unwrap()
            .created_at
            .clone()
    };
    let ids = |query: RunQuery| -> Vec<String> {
        runs::page(&ledger, &query, 50)
            .unwrap()
            .runs
            .into_iter()
            .map(|run| run.run_id)
            .collect()
    };

    let on_main = RunQuery {
        git_branch: Some("main".into()),
        ..RunQuery::default()
    };
    assert_eq!(ids(on_main), ["run-d", "run-c", "run-a"]);
    let cancelled = RunQuery {
        outcome: Some(TerminalState::Cancelled),
        ..RunQuery::default()
    };
    assert_eq!(ids(cancelled), ["run-a"]);
    let succeeded = RunQuery {
        outcome: Some(TerminalState::Succeeded),
        ..RunQuery::default()
    };
    assert!(ids(succeeded).is_empty());
    let from_c = RunQuery {
        since: Some(stamp("run-c")),
        ..RunQuery::default()
    };
    assert_eq!(ids(from_c), ["run-d", "run-c"]);
    let before_c = RunQuery {
        until: Some(stamp("run-c")),
        ..RunQuery::default()
    };
    assert_eq!(ids(before_c), ["run-b", "run-a"]);

    let first = runs::page(
        &ledger,
        &RunQuery {
            limit: Some(2),
            ..RunQuery::default()
        },
        50,
    )
    .unwrap();
    let shown: Vec<&str> = first.runs.iter().map(|run| run.run_id.as_str()).collect();
    assert_eq!(shown, ["run-d", "run-c"]);
    let cursor = first
        .next_cursor
        .clone()
        .expect("two more runs come after the first page");
    let second = runs::page(
        &ledger,
        &RunQuery {
            limit: Some(2),
            cursor: Some(cursor),
            ..RunQuery::default()
        },
        50,
    )
    .unwrap();
    let rest: Vec<&str> = second.runs.iter().map(|run| run.run_id.as_str()).collect();
    assert_eq!(rest, ["run-b", "run-a"]);
    assert_eq!(second.next_cursor, None);

    let bad_time = runs::page(
        &ledger,
        &RunQuery {
            since: Some("yesterday".into()),
            ..RunQuery::default()
        },
        50,
    );
    assert!(matches!(
        bad_time,
        Err(LedgerError::ContractRule { ref path, .. }) if path == "/since"
    ));
    let bad_cursor = runs::page(
        &ledger,
        &RunQuery {
            cursor: Some("not a cursor".into()),
            ..RunQuery::default()
        },
        50,
    );
    assert!(bad_cursor.is_err());
}
