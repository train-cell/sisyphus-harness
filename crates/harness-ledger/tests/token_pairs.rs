//! What was guessed and what was counted (plan H6): only numbers, a bounded number of them, and what a compaction says about the guess.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{START_MS, fresh, fresh_clocked, open_at};
use harness_ledger::Ledger;
use harness_ledger::runs;
use harness_ledger::snapshots::{self, NewSnapshot};
use harness_ledger::token_pairs::{self, Compaction, KEPT, ModelOf, Setup, TokenPair, Told};
use serde_json::json;

fn model(model_id: &str, version: &str) -> ModelOf {
    ModelOf {
        provider_id: "local".into(),
        model_id: model_id.into(),
        model_version: version.into(),
        quantization: Some("q8".into()),
    }
}

fn pair(reported: Option<i64>) -> TokenPair {
    TokenPair {
        guesses: [1, 2, 3, 4, 5],
        bound: 30,
        reported,
        window: Some(8192),
    }
}

fn keep(ledger: &Ledger, model: &ModelOf, pair: &TokenPair) -> harness_ledger::Result<()> {
    ledger.write(|tx| token_pairs::keep_in(ledger, tx, model, pair))
}

#[test]
fn a_pair_comes_back_with_its_model_its_numbers_and_its_time() {
    let (home, ledger, clock) = fresh_clocked();
    keep(&ledger, &model("m", "1"), &pair(Some(12))).unwrap();
    clock.advance(1500);
    let refused = TokenPair {
        window: None,
        ..pair(None)
    };
    // A server that does not say how small its model was made.
    let unsaid = ModelOf {
        quantization: None,
        ..model("m", "2")
    };
    keep(&ledger, &unsaid, &refused).unwrap();
    drop(ledger);
    let again = open_at(&home.ledger_path());
    let all = token_pairs::of_model(&again, "local", "m").unwrap();
    let told: Vec<_> = all
        .iter()
        .map(|one| (&one.model, &one.pair, one.at_ms))
        .collect();
    // The newest is the first.
    assert_eq!(
        told,
        [
            (&unsaid, &refused, START_MS + 1500),
            (&model("m", "1"), &pair(Some(12)), START_MS)
        ]
    );
    assert!(
        token_pairs::of_model(&again, "other", "m")
            .unwrap()
            .is_empty()
    );
}

#[test]
fn each_new_pair_gives_its_model_another_number() {
    let (_home, ledger) = fresh();
    let newest = || token_pairs::newest(&ledger, "local", "m").unwrap();
    assert_eq!(newest(), None);
    keep(&ledger, &model("m", "1"), &pair(Some(12))).unwrap();
    let (first, was) = newest().unwrap();
    assert_eq!(was, model("m", "1"));
    keep(&ledger, &model("other", "1"), &pair(Some(12))).unwrap();
    assert_eq!(newest(), Some((first, was)), "another model has a new one");
    keep(&ledger, &model("m", "2"), &pair(Some(12))).unwrap();
    let (second, is) = newest().unwrap();
    assert!(second > first);
    assert_eq!(is, model("m", "2"));
}

#[test]
fn a_model_keeps_its_newest_500_pairs_and_takes_nothing_from_another() {
    let (_home, ledger) = fresh();
    keep(&ledger, &model("quiet", "1"), &pair(Some(7))).unwrap();
    for number in 1..=i64::from(KEPT) + 3 {
        // Another version of the model is the same model here, or every new version would bring 500 more.
        let version = if number % 2 == 0 { "1" } else { "2" };
        keep(&ledger, &model("busy", version), &pair(Some(number))).unwrap();
    }
    let kept = token_pairs::of_model(&ledger, "local", "busy").unwrap();
    assert_eq!((KEPT, kept.len()), (500, 500));
    assert_eq!(kept[0].pair.reported, Some(503));
    assert_eq!(kept[499].pair.reported, Some(4));
    assert_eq!(
        token_pairs::of_model(&ledger, "local", "quiet")
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn a_number_that_nobody_can_have_counted_is_not_stored() {
    let (_home, ledger) = fresh();
    for bad in [
        pair(Some(0)),
        pair(Some(-5)),
        TokenPair {
            guesses: [0, -1, 0, 0, 0],
            ..pair(Some(5))
        },
        TokenPair {
            bound: -1,
            ..pair(Some(5))
        },
        TokenPair {
            window: Some(0),
            ..pair(Some(5))
        },
    ] {
        assert!(keep(&ledger, &model("m", "1"), &bad).is_err(), "{bad:?}");
    }
    assert!(
        token_pairs::of_model(&ledger, "local", "m")
            .unwrap()
            .is_empty()
    );
}

#[test]
fn an_older_ledger_gets_the_table_and_loses_nothing() {
    let (home, ledger) = fresh();
    common::seed_session_on(&ledger, "s-1");
    drop(ledger);
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    raw.execute_batch(
        "DROP TABLE token_pairs;
         ALTER TABLE organ_metrics DROP COLUMN state_before;
         ALTER TABLE budget_entries DROP COLUMN key_name;
         DELETE FROM schema_migrations WHERE version >= 24;
         PRAGMA user_version = 23;",
    )
    .unwrap();
    drop(raw);
    let ledger = open_at(&home.ledger_path());
    assert_eq!(ledger.schema_version().unwrap(), 26);
    keep(&ledger, &model("m", "1"), &pair(Some(12))).unwrap();
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let count = |sql: &str| raw.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
    assert_eq!(
        count("SELECT count(*) FROM sessions WHERE session_id = 's-1'"),
        1
    );
    // The numbers that no step has leave a gap, and nothing fills it.
    assert_eq!(
        count("SELECT count(*) FROM schema_migrations WHERE version IN (21, 22)"),
        0
    );
    assert_eq!(
        count("SELECT count(*) FROM schema_migrations WHERE version IN (23, 24, 25, 26)"),
        4
    );
}

/// A run says which model it has at its beginning, and again when another worker goes on with it. Between that come thousands of events,
/// which no request reads twice.
#[test]
fn what_a_run_says_about_its_model_is_read_once() {
    let (home, ledger) = fresh();
    common::seed_session(&home, "session-one");
    let request = runs::SubmitRun {
        key: common::runs::key("submit-one"),
        contract: common::contract("run-one", "session-one", "κάτι", &[("tests", true)]),
        parent_run_id: None,
    };
    let first = runs::submit(&ledger, request).unwrap().value.last_seq;
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let says = |seq: i64, payload: serde_json::Value| {
        raw.execute(
            "INSERT INTO stream_events (session_id, run_id, run_seq, ts_utc, event_type, payload_json)
             VALUES ('session-one', 'run-one', ?1, '2026-12-23T18:00:00.000Z', 'status', ?2)",
            rusqlite::params![first + seq, json!({ "payload": payload }).to_string()],
        )
        .unwrap();
    };
    let ask = |known: &Told| token_pairs::setup_of(&ledger, "run-one", known).unwrap();
    let nothing = ask(&Told::default());
    assert_eq!((nothing.upto, &nothing.setup), (first, &None));
    let setup = |model: &str| Setup {
        model: model.into(),
        model_version: "v7".into(),
        quantization: None,
        window: Some(8192),
    };
    let begins = |model: &str| json!({"phase": "setup", "model": model, "model_version": "v7", "model_quantization": null, "context_window": 8192});
    says(1, begins("cloud/big"));
    says(2, json!({"phase": "answer"}));
    let told = ask(&nothing);
    assert_eq!(
        (told.upto, &told.setup),
        (first + 2, &Some(setup("cloud/big")))
    );
    says(3, json!({"phase": "answer"}));
    let later = ask(&told);
    assert_eq!((later.upto, &later.setup), (first + 3, &told.setup));
    // What was read is not read again: whoever says that it knows the run up to here gets nothing of what stands before.
    let forgot = Told {
        upto: told.upto,
        setup: None,
    };
    assert_eq!(ask(&forgot).setup, None);
    // Another worker goes on with another model, and one that does not say its version has none.
    says(4, begins("cloud/small"));
    let other = ask(&later);
    assert_eq!(other.setup, Some(setup("cloud/small")));
    says(5, json!({"phase": "setup", "model": "cloud/big"}));
    assert_eq!(ask(&other).setup, None);
    assert_eq!(ask(&Told::default()).setup, None);
}

fn snapshot(turn: i64, history: i64, diff: bool, profile: &str) -> NewSnapshot {
    NewSnapshot {
        session_id: "s-1".into(),
        turn_index: turn,
        parent_snapshot_id: None,
        project_id: None,
        git_branch: None,
        git_head_sha: None,
        model_id: "m".into(),
        tokenizer_profile_id: profile.into(),
        context_budget: json!({"system": 1000, "procedural": 0, "working": 0, "skills": 0, "history": history, "output_reserve": 2000}),
        messages_manifest: json!([]),
        hooks_executed: json!([]),
        compaction_diff: diff.then(|| json!({"all_pinned_match": true})),
        pinned_state: json!({}),
    }
}

#[test]
fn a_compaction_says_what_was_believed_right_before_it() {
    let (_home, ledger, clock) = fresh_clocked();
    common::seed_session_on(&ledger, "s-1");
    for one in [
        snapshot(1, 3000, false, "guess"),
        snapshot(2, 5000, false, "guess"),
        snapshot(3, 900, true, "guess"),
        // Counted in another way, so it says nothing about the guess.
        snapshot(4, 6000, false, "file"),
        snapshot(5, 900, true, "file"),
    ] {
        snapshots::save(&ledger, &one).unwrap();
        clock.advance(1000);
    }
    let since = |ms| token_pairs::compactions(&ledger, "m", "guess", ms).unwrap();
    let one = Compaction {
        believed: 6000,
        reserve: 2000,
        at_ms: START_MS + 2000,
    };
    assert_eq!(since(START_MS), [one]);
    assert!(since(START_MS + 2001).is_empty());
    assert!(
        token_pairs::compactions(&ledger, "other", "guess", START_MS)
            .unwrap()
            .is_empty()
    );
}
