//! The page of runs with 10,000 sessions: it is read from the table in order, without a sort of all the runs, and a page is quick.
//! The timing bound is checked in the release build only, where the plan says it should hold; a debug build prints its numbers.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Home, fresh_clocked};
use harness_ledger::Ledger;
use harness_ledger::runs::{RunQuery, list_plan, page};
use std::time::{Duration, Instant};

const SESSIONS: u32 = 10_000;

/// stands in: the 10,000 sessions and their runs are written with SQL in one transaction. A write of each one through the kernel
/// takes minutes on this computer. The page under test reads the same tables that the kernel writes.
fn seed(home: &Home) {
    let mut raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let tx = raw.transaction().unwrap();
    {
        let mut session = tx
            .prepare(
                "INSERT INTO sessions (session_id, project_id, git_branch, surface, mode, model_profile, status, created_at, updated_at)
                 VALUES (?1, 'project-one', ?2, 'studio', 'ask', 'profile-one', 'idle', ?3, ?3)",
            )
            .unwrap();
        let mut run = tx
            .prepare(
                "INSERT INTO runs (run_id, session_id, project_id, contract_json, state, created_at, updated_at)
                 VALUES (?1, ?2, 'project-one', ?3, ?4, ?5, ?5)",
            )
            .unwrap();
        for number in 0..SESSIONS {
            let stamp = stamp_of(number);
            let branch = if number % 3 == 0 { "main" } else { "feature" };
            session
                .execute(rusqlite::params![format!("s-{number}"), branch, stamp])
                .unwrap();
            let state = match number % 4 {
                0 => "succeeded",
                1 => "running",
                2 => "failed",
                _ => "cancelled",
            };
            let contract = format!(r#"{{"goal":"Διόρθωσε {number}","mode":"ask"}}"#);
            run.execute(rusqlite::params![
                format!("r-{number}"),
                format!("s-{number}"),
                contract,
                state,
                stamp
            ])
            .unwrap();
        }
    }
    tx.commit().unwrap();
}

/// A time of the kernel's form: the seconds of one day, from the start of the day.
fn stamp_of(number: u32) -> String {
    format!(
        "2026-12-23T{:02}:{:02}:{:02}.000Z",
        number / 3600,
        (number % 3600) / 60,
        number % 60
    )
}

fn p95(mut times: Vec<Duration>) -> Duration {
    times.sort();
    times[(times.len() * 95).div_ceil(100) - 1]
}

fn ids(found: &[harness_ledger::runs::RunSummary]) -> Vec<&str> {
    found.iter().map(|run| run.run_id.as_str()).collect()
}

#[test]
fn a_page_of_runs_uses_an_index_and_takes_under_fifty_ms_at_p95() {
    let (home, ledger, _clock) = fresh_clocked();
    seed(&home);
    let ledger: Ledger = ledger;

    // The first page reads the runs in the order of their row numbers and sorts nothing.
    let first = RunQuery {
        limit: Some(50),
        ..RunQuery::default()
    };
    let plan = list_plan(&ledger, &first, 50).unwrap();
    eprintln!("plan of the first page: {plan:?}");
    assert!(
        plan.iter().all(|line| !line.contains("TEMP B-TREE")),
        "{plan:?}"
    );

    // A page that comes after a cursor starts at the row of the cursor, through the table's own index.
    let deeper = RunQuery {
        limit: Some(50),
        cursor: Some("5000".into()),
        ..RunQuery::default()
    };
    let plan = list_plan(&ledger, &deeper, 50).unwrap();
    eprintln!("plan of a page after a cursor: {plan:?}");
    assert!(
        plan.iter()
            .any(|line| line.contains("USING INTEGER PRIMARY KEY")),
        "{plan:?}"
    );

    // A branch is looked up through the sessions table by its key.
    let branch = RunQuery {
        limit: Some(50),
        git_branch: Some("main".into()),
        ..RunQuery::default()
    };
    let plan = list_plan(&ledger, &branch, 50).unwrap();
    eprintln!("plan of a page of one branch: {plan:?}");
    assert!(
        plan.iter()
            .any(|line| line.contains("sqlite_autoindex_sessions_1")),
        "{plan:?}"
    );

    // Pages from the top and pages deep in the list, all of them of 50 runs.
    let mut times = Vec::new();
    let mut cursor: Option<String> = None;
    for round in 0..120 {
        let asked = RunQuery {
            limit: Some(50),
            cursor: if round % 3 == 2 {
                Some("4000".into())
            } else {
                cursor.clone()
            },
            git_branch: if round % 2 == 1 {
                Some("main".into())
            } else {
                None
            },
            ..RunQuery::default()
        };
        let started = Instant::now();
        let answer = page(&ledger, &asked, 50).unwrap();
        times.push(started.elapsed());
        assert!(answer.runs.len() <= 50);
        cursor = answer.next_cursor;
    }
    let slow = p95(times);
    eprintln!("p95 of 120 pages of 50 runs over {SESSIONS} sessions: {slow:?}");
    if !cfg!(debug_assertions) {
        assert!(slow < Duration::from_millis(50), "p95 is {slow:?}");
    }
}

#[test]
fn the_pages_go_through_all_runs_without_a_gap_or_a_repeat() {
    let (home, ledger, _clock) = fresh_clocked();
    seed(&home);
    let mut seen: Vec<String> = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let asked = RunQuery {
            limit: Some(333),
            cursor: cursor.clone(),
            ..RunQuery::default()
        };
        let answer = page(&ledger, &asked, 50).unwrap();
        seen.extend(ids(&answer.runs).into_iter().map(str::to_owned));
        match answer.next_cursor {
            Some(next) => cursor = Some(next),
            None => break,
        }
    }
    assert_eq!(seen.len(), SESSIONS as usize);
    assert_eq!(seen.first().map(String::as_str), Some("r-9999"));
    assert_eq!(seen.last().map(String::as_str), Some("r-0"));
    let mut unique = seen.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), seen.len());
}
