//! The search over 100,000 entries, and a fork beside them. The times are processor time, so a busy machine changes little.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::fresh;
use common::talks::{begin, no_text, question};
use harness_ledger::entry_search::{EntrySearch, Scope, search};
use harness_ledger::question::words;
use harness_ledger::search_text::{body_text, exact_terms};
use harness_ledger::{entries, runs, sessions};
use nix::time::{ClockId, clock_gettime};
use rusqlite::params;
use std::time::Duration;

const SESSIONS: usize = 100;
const TURNS: usize = 1_000;

/// One sentence of a turn. Each turn has a number of its own, and all of them share some words.
fn sentence(turn: usize) -> String {
    let things = [
        "θύρα",
        "βάση",
        "μνήμη",
        "gateway",
        "φάκελος",
        "worker",
        "κλειδί",
    ];
    let acts = ["άνοιξε", "έσπασε", "restarted", "διορθώθηκε", "failed"];
    format!(
        "Η {} {} και η {} περιμένει: βήμα {turn}, see src/{}_part.rs",
        things[turn % 7],
        acts[turn % 5],
        things[turn / 7 % 7],
        things[turn / 5 % 7],
    )
}

fn worked<T>(act: impl FnOnce() -> T) -> (T, Duration) {
    let now = || Duration::from(clock_gettime(ClockId::CLOCK_THREAD_CPUTIME_ID).unwrap());
    let begun = now();
    let answer = act();
    (answer, now() - begun)
}

#[test]
fn a_hundred_thousand_entries_are_searched_in_time() {
    let (home, ledger) = fresh();
    for session in 0..SESSIONS {
        let project = ["project-one", "project-two"][session % 2];
        begin(&ledger, &format!("session-{session}"), project);
    }
    // Written straight into the tables, as `entries::append` writes them, because this test is about reading.
    let mut raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let tx = raw.transaction().unwrap();
    for turn in 0..TURNS {
        let text = sentence(turn);
        let index = i64::try_from(turn).unwrap();
        for session in 0..SESSIONS {
            let (entry, session) = (format!("e-{session}-{turn}"), format!("session-{session}"));
            tx.prepare_cached(
                "INSERT INTO session_entries (entry_id, session_id, turn_index, role, content_sha256, created_at)
                 VALUES (?1, ?2, ?3, 'user', ?4, ?5)",
            )
            .unwrap()
            .execute(params![entry, session, index, format!("{session}-{turn}"), "2026-12-23T18:00:00.000Z"])
            .unwrap();
            tx.prepare_cached(
                "INSERT INTO session_fts (rowid, entry_id, session_id, project_id, body, exact_terms)
                 VALUES (last_insert_rowid(), ?1, ?2, '', ?3, ?4)",
            )
            .unwrap()
            .execute(params![entry, session, body_text(&text), exact_terms(&text)])
            .unwrap();
        }
    }
    tx.commit().unwrap();

    for (query, hits, most) in [
        ("βήμα 777", 10, 1_000),
        ("θύρα έσπασε", 10, 1_000),
        // These words are in every entry, so every entry is weighed.
        ("και περιμένει", 10, 5_000),
        ("δεν υπάρχει πουθενά", 0, 200),
    ] {
        let words = words(query);
        for scope in [Scope::Project("project-one"), Scope::Everything] {
            let asked = question(scope, query, &words);
            let (page, time) = worked(|| search(&ledger, &asked, no_text).unwrap());
            println!("{query}: {} hits, {time:?}", page.items.len());
            assert_eq!(page.items.len(), hits, "{query}");
            assert!(time < Duration::from_millis(most), "{query} took {time:?}");
        }
    }

    let (fork, time) =
        worked(|| sessions::fork(&ledger, "session-4", 199, Some("session-fork".into())).unwrap());
    println!("a fork of 200 turns: {time:?}");
    // Reading the whole index for each copied turn would take more than ten times as long.
    assert!(
        time < Duration::from_millis(1_500),
        "the fork took {time:?}"
    );
    let query = "βήμα 199";
    let found = common::talks::find(&ledger, &fork.session_id, query);
    assert_eq!(found.len(), 1, "a copied turn is found in the fork");
    assert_eq!(entries::get(&ledger, &found[0]).unwrap().turn_index, 199);
}

/// Whether a conversation may leave is asked of its runs, and a run has very many events. Most are pieces of an answer, which say nothing
/// about it.
#[test]
fn what_may_leave_is_told_in_time_from_very_many_events() {
    const TALKS: usize = 100;
    const EVENTS: i64 = 2_000;
    let (home, ledger) = fresh();
    for talk in 0..TALKS {
        let (run, session) = (format!("run-{talk}"), format!("session-{talk}"));
        begin(&ledger, &session, "project-one");
        let said = format!("ο κωδικός της πόρτας {talk}");
        common::talks::say(&ledger, &session, 1, "assistant", &said);
        let mut contract = common::contract(&run, &session, "κάτι", &[("tests", true)]);
        contract.privacy.local_only = false;
        let request = runs::SubmitRun {
            key: common::runs::key(&format!("submit-{talk}")),
            contract,
            parent_run_id: None,
        };
        runs::submit(&ledger, request).unwrap();
    }
    // Written straight into the table, as `runs::append_event` writes them, because this test is about reading.
    let mut raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let tx = raw.transaction().unwrap();
    for seq in 1..=EVENTS {
        // Every tenth one is about the run itself.
        let (kind, payload) = match seq {
            1 => (
                "status",
                r#"{"payload":{"phase":"setup","is_local":false}}"#,
            ),
            _ if seq % 10 == 0 => ("status", r#"{"payload":{"phase":"request","turn":3}}"#),
            _ => (
                "token_delta",
                r#"{"payload":{"text":"και λίγα λόγια ακόμη"}}"#,
            ),
        };
        for talk in 0..TALKS {
            tx.prepare_cached(
                "INSERT INTO stream_events (session_id, run_id, run_seq, ts_utc, event_type, payload_json)
                 VALUES (?1, ?2, ?3, '2026-12-23T18:00:00.000Z', ?4, ?5)",
            )
            .unwrap()
            .execute(params![format!("session-{talk}"), format!("run-{talk}"), seq, kind, payload])
            .unwrap();
        }
    }
    tx.commit().unwrap();
    let words = words("κωδικός");
    let asked = EntrySearch {
        may_leave: true,
        ..question(Scope::Project("project-one"), "κωδικός", &words)
    };
    let (page, time) = worked(|| search(&ledger, &asked, no_text).unwrap());
    println!(
        "{} hits among {} events: {time:?}",
        page.items.len(),
        TALKS as i64 * EVENTS
    );
    assert_eq!(page.items.len(), 10);
    assert!(time < Duration::from_millis(1_500), "it took {time:?}");
}
