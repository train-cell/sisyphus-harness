//! The command log (decision 0002, "Repeats"): a write with a command ID is recorded in the same transaction as
//! its change. A repeat of the same command gets the first answer and changes nothing; the same ID with another
//! method or other content is `ERR_COMMAND_CONFLICT`; a change that fails leaves no command behind.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Home, fresh, fresh_clocked};
use harness_ledger::commands::{Begun, CommandKey, OpenIntent};
use harness_ledger::error::LedgerError;
use harness_ledger::{Ledger, Space, outbox, retention};
use serde_json::{Value, json};
use std::cell::Cell;
use std::sync::atomic::{AtomicUsize, Ordering};

fn key(command_id: &str, method: &str) -> CommandKey {
    CommandKey {
        principal: "owner".into(),
        project_id: String::new(),
        command_id: command_id.into(),
        method: method.into(),
    }
}

/// A change that writes one feature flag row and answers the flag's name.
const SWITCH_ON: &str = r#"{"kind":"switch","value":true}"#;
const SWITCH_OFF: &str = r#"{"kind":"switch","value":false}"#;

fn set_flag<'a>(
    ledger: &'a Ledger,
    flag: &str,
    enabled: bool,
) -> impl Fn(&harness_ledger::Transaction<'_>) -> harness_ledger::error::Result<String> + 'a {
    let flag = flag.to_owned();
    move |tx| {
        tx.execute(
            "INSERT INTO feature_flags (flag_id, model_id, value_json, default_value_json, proven_benefit, times_fired_30d,
                 updated_at)
             VALUES (?1, '*', ?2, ?3, 0, 0, ?4)",
            rusqlite::params![
                flag,
                if enabled { SWITCH_ON } else { SWITCH_OFF },
                SWITCH_OFF,
                ledger.now()
            ],
        )?;
        Ok(flag.clone())
    }
}

fn count(home: &Home, table: &str) -> i64 {
    rusqlite::Connection::open(home.ledger_path())
        .unwrap()
        .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap()
}

#[test]
fn a_command_writes_its_change_and_its_command_in_one_transaction() {
    let (home, ledger) = fresh();
    let request = json!({"flag_id": "f1", "enabled": true});
    let answer = ledger
        .command(
            &key("cmd-1", "flags.set"),
            &request,
            set_flag(&ledger, "f1", true),
        )
        .unwrap();
    assert!(!answer.replayed);
    assert_eq!(answer.value, "f1");
    assert_eq!(count(&home, "feature_flags"), 1);
    assert_eq!(count(&home, "commands"), 1);
}

#[test]
fn a_repeat_of_the_same_command_replays_the_first_answer_and_runs_no_change() {
    let (home, ledger) = fresh();
    let request = json!({"flag_id": "f1", "enabled": true});
    let first = ledger
        .command(
            &key("cmd-1", "flags.set"),
            &request,
            set_flag(&ledger, "f1", true),
        )
        .unwrap();
    let calls = Cell::new(0);
    let again: harness_ledger::commands::Answer<String> = ledger
        .command(&key("cmd-1", "flags.set"), &request, |tx| {
            calls.set(calls.get() + 1);
            set_flag(&ledger, "f2", false)(tx)
        })
        .unwrap();
    assert!(again.replayed);
    assert_eq!(again.value, first.value);
    assert_eq!(calls.get(), 0, "the change of a repeat is not run");
    assert_eq!(count(&home, "feature_flags"), 1);
    assert_eq!(count(&home, "commands"), 1);
}

#[test]
fn the_same_command_id_with_another_method_is_a_conflict() {
    let (home, ledger) = fresh();
    let request = json!({"flag_id": "f1", "enabled": true});
    ledger
        .command(
            &key("cmd-1", "flags.set"),
            &request,
            set_flag(&ledger, "f1", true),
        )
        .unwrap();
    let error = ledger
        .command::<String, _>(&key("cmd-1", "profiles.stage"), &request, |_| {
            panic!("a conflict is decided before the change")
        })
        .unwrap_err();
    assert_eq!(error, LedgerError::CommandConflict);
    assert_eq!(count(&home, "feature_flags"), 1);
}

#[test]
fn the_same_command_id_with_other_content_is_a_conflict_and_changes_nothing() {
    let (home, ledger) = fresh();
    ledger
        .command(
            &key("cmd-1", "flags.set"),
            &json!({"flag_id": "f1", "enabled": true}),
            set_flag(&ledger, "f1", true),
        )
        .unwrap();
    let error = ledger
        .command::<String, _>(
            &key("cmd-1", "flags.set"),
            &json!({"flag_id": "f1", "enabled": false}),
            |_| panic!("a conflict is decided before the change"),
        )
        .unwrap_err();
    assert_eq!(error, LedgerError::CommandConflict);
    assert_eq!(count(&home, "feature_flags"), 1);
}

#[test]
fn a_change_that_fails_leaves_neither_the_change_nor_the_command() {
    let (home, ledger) = fresh();
    let request = json!({"flag_id": "f1"});
    let result = ledger.command::<String, _>(&key("cmd-1", "flags.set"), &request, |tx| {
        tx.execute(
            "INSERT INTO feature_flags (flag_id, model_id, value_json, proven_benefit, times_fired_30d, updated_at)
             VALUES ('f1', '*', 'true', 0, 0, 'now')",
            [],
        )?;
        Err(LedgerError::ContractRule {
            path: "/flag_id".into(),
            message: "refused after the write".into(),
        })
    });
    assert!(result.is_err());
    assert_eq!(count(&home, "feature_flags"), 0);
    assert_eq!(count(&home, "commands"), 0);
    // The same command can run again, because nothing of the first call was kept.
    let retry = ledger
        .command(
            &key("cmd-1", "flags.set"),
            &request,
            set_flag(&ledger, "f1", true),
        )
        .unwrap();
    assert!(!retry.replayed);
}

#[test]
fn the_same_command_id_of_another_principal_or_project_is_another_command() {
    let (home, ledger) = fresh();
    let request = json!({"flag_id": "f1", "enabled": true});
    ledger
        .command(
            &key("cmd-1", "flags.set"),
            &request,
            set_flag(&ledger, "f1", true),
        )
        .unwrap();
    let other_principal = CommandKey {
        principal: "system".into(),
        ..key("cmd-1", "flags.set")
    };
    let calls = AtomicUsize::new(0);
    let answer = ledger
        .command(&other_principal, &request, |tx| {
            calls.fetch_add(1, Ordering::SeqCst);
            set_flag(&ledger, "f2", true)(tx)
        })
        .unwrap();
    assert!(!answer.replayed);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(count(&home, "commands"), 2);
}

/// A message of a person stands in the outbox with its words. When it is delivered, or given up, nobody needs it for longer than a client
/// may say it again.
#[test]
fn a_message_that_was_delivered_or_given_up_is_forgotten_after_thirty_days() {
    let (_home, ledger, clock) = fresh_clocked();
    let send = |key: &str| {
        let words = json!({"text": format!("Τα λόγια του {key}")});
        outbox::enqueue(&ledger, "echo", key, &words, &ledger.now()).unwrap()
    };
    let old = ["delivered", "given-up", "unsure", "waits"].map(|key| send(key).0.outbox_id);
    let [delivered, given_up, unsure, waits] = &old;
    outbox::ack(&ledger, delivered).unwrap();
    outbox::fail(&ledger, given_up, "refused", &ledger.now(), 1).unwrap();
    outbox::mark_unknown(&ledger, unsure, "timeout").unwrap();
    clock.advance(30 * 24 * 60 * 60 * 1000);
    let later = send("later").0.outbox_id;
    outbox::ack(&ledger, &later).unwrap();
    // On the last day everything is still there, and the same message is known.
    assert_eq!(retention::prune_outbox(&ledger).unwrap(), 0);
    clock.advance(1);
    assert_eq!(retention::prune_outbox(&ledger).unwrap(), 2);
    let is_there = |id: &String| outbox::get(&ledger, id).is_ok();
    // What nobody has decided stays, however old it is.
    assert_eq!(
        [delivered, given_up, unsure, waits, &later].map(is_there),
        [false, false, true, true, true]
    );
    assert_eq!(retention::prune_outbox(&ledger).unwrap(), 0);
}

/// A reply can wait for the owner for weeks, and a message of the calendar is written with a time of long ago.
#[test]
fn the_thirty_days_begin_when_a_message_is_done_and_not_when_it_was_written() {
    let (_home, ledger, clock) = fresh_clocked();
    let words = json!({"text": "Τα λόγια"});
    let send = |key: &str, at: &str| outbox::enqueue(&ledger, "echo", key, &words, at).unwrap();
    let long_ago = send("calendar", "1996-12-31T07:00:00Z").0.outbox_id;
    let [waited, given_up, unsure] =
        ["waited", "given-up", "unsure"].map(|key| send(key, &ledger.now()).0.outbox_id);
    clock.advance(40 * 24 * 60 * 60 * 1000);
    outbox::ack(&ledger, &long_ago).unwrap();
    outbox::ack(&ledger, &waited).unwrap();
    outbox::fail(&ledger, &given_up, "refused", "1996-12-31T07:00:00Z", 1).unwrap();
    outbox::mark_unknown(&ledger, &unsure, "timeout").unwrap();
    outbox::resolve_unknown(&ledger, &unsure, true, "1996-12-31T07:00:00Z").unwrap();
    clock.advance(30 * 24 * 60 * 60 * 1000);
    assert_eq!(retention::prune_outbox(&ledger).unwrap(), 0);
    clock.advance(1);
    assert_eq!(retention::prune_outbox(&ledger).unwrap(), 4);
}

#[test]
fn a_command_older_than_thirty_days_is_pruned_and_a_newer_one_stays() {
    let (home, ledger, clock) = fresh_clocked();
    let request: Value = json!({"flag_id": "old"});
    ledger
        .command(
            &key("cmd-old", "flags.set"),
            &request,
            set_flag(&ledger, "old", true),
        )
        .unwrap();
    clock.advance(31 * 24 * 60 * 60 * 1000);
    ledger
        .command(
            &key("cmd-new", "flags.set"),
            &json!({"flag_id": "new"}),
            set_flag(&ledger, "new", true),
        )
        .unwrap();
    let pruned = retention::prune_commands(&ledger).unwrap();
    assert_eq!(pruned, 1);
    assert_eq!(count(&home, "commands"), 1);
    // A repeat after the pruning would run again; the retention is longer than any client's repeats.
    assert_eq!(count(&home, "feature_flags"), 2);
}

#[test]
fn an_intent_is_open_until_it_is_finished_and_then_a_repeat_replays_the_answer() {
    let (_home, ledger) = fresh();
    let stage = key("cmd-stage-1", "store.stage_candidate");
    let request = json!({"candidate": "tool-a"});
    assert_eq!(
        ledger
            .command_begin(Space::Normal, &stage, &request, &decision())
            .unwrap(),
        Begun::Intent
    );
    assert_eq!(
        ledger.open_intents().unwrap(),
        vec![OpenIntent {
            key: stage.clone(),
            decision: Some(decision()),
        }]
    );
    // A repeat while the act runs is not a replay: the intent has no answer yet.
    assert_eq!(
        ledger
            .command_begin(Space::Normal, &stage, &request, &decision())
            .unwrap_err()
            .code(),
        "ERR_INTERNAL"
    );
    ledger
        .command_finish(&stage, &json!({"artifact_id": "tool-a", "sha256": "ab"}))
        .unwrap();
    assert!(ledger.open_intents().unwrap().is_empty());
    assert_eq!(
        ledger
            .command_begin(Space::Normal, &stage, &request, &decision())
            .unwrap(),
        Begun::Replayed(json!({"artifact_id": "tool-a", "sha256": "ab"}))
    );
}

#[test]
fn an_aborted_intent_leaves_no_command_and_the_retry_runs_again() {
    let (_home, ledger) = fresh();
    let stage = key("cmd-stage-2", "store.stage_candidate");
    let request = json!({"candidate": "tool-b"});
    assert_eq!(
        ledger
            .command_begin(Space::Normal, &stage, &request, &decision())
            .unwrap(),
        Begun::Intent
    );
    ledger.command_abort(&stage).unwrap();
    assert!(ledger.open_intents().unwrap().is_empty());
    assert_eq!(
        ledger
            .command_begin(Space::Normal, &stage, &request, &decision())
            .unwrap(),
        Begun::Intent
    );
}

#[test]
fn a_finish_without_an_open_intent_is_refused_and_an_intent_keeps_its_method() {
    let (_home, ledger) = fresh();
    let stage = key("cmd-stage-3", "store.stage_candidate");
    assert_eq!(
        ledger
            .command_finish(&stage, &json!({}))
            .unwrap_err()
            .code(),
        "ERR_INTERNAL"
    );
    assert_eq!(
        ledger
            .command_begin(Space::Normal, &stage, &json!({}), &decision())
            .unwrap(),
        Begun::Intent
    );
    // The same ID with another method is a conflict, as for any command.
    let other = key("cmd-stage-3", "store.rollback");
    assert_eq!(
        ledger
            .command_begin(Space::Normal, &other, &json!({}), &decision())
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
}

/// Each open act is brought to its end by itself, so one row that does not read must not hide the others.
#[test]
fn an_intent_whose_decision_does_not_read_stands_beside_the_others_without_one() {
    let (_home, ledger) = fresh();
    for name in ["cmd-1", "cmd-2"] {
        let stage = key(name, "store.stage_candidate");
        let begun = ledger.command_begin(Space::Normal, &stage, &json!({}), &decision());
        assert_eq!(begun.unwrap(), Begun::Intent);
    }
    ledger
        .write(|tx| {
            let damage =
                "UPDATE commands SET decision_json = '{\"kind\"' WHERE command_id = 'cmd-1'";
            assert_eq!(tx.execute(damage, [])?, 1);
            Ok(())
        })
        .unwrap();
    let open = ledger.open_intents().unwrap();
    let found = open
        .iter()
        .map(|one| (one.key.command_id.as_str(), one.decision.is_some()));
    assert_eq!(
        found.collect::<Vec<_>>(),
        [("cmd-1", false), ("cmd-2", true)]
    );
}

/// The decision that a stage act records before it runs. A start finishes or reverts the act from it.
fn decision() -> Value {
    json!({"kind": "stage", "artifact_id": "tool-a", "sha256": "ab"})
}

#[test]
fn a_reviewed_intent_keeps_its_decision_and_every_repeat_answers_needs_review() {
    let (_home, ledger) = fresh();
    let archive = key("cmd-archive-1", "store.archive_organ");
    let request = json!({"artifact_id": "tool-c"});
    let recorded = json!({"kind": "archive", "artifact_id": "tool-c", "sha256": "cd"});
    assert_eq!(
        ledger
            .command_begin(Space::Normal, &archive, &request, &recorded)
            .unwrap(),
        Begun::Intent
    );
    assert_eq!(
        ledger.open_intents().unwrap()[0].decision,
        Some(recorded.clone()),
        "the decision is kept with the intent"
    );
    ledger.command_review(&archive).unwrap();
    assert!(
        ledger.open_intents().unwrap().is_empty(),
        "a reviewed intent is no longer open"
    );
    for _ in 0..2 {
        assert_eq!(
            ledger
                .command_begin(Space::Normal, &archive, &request, &recorded)
                .unwrap_err()
                .code(),
            "ERR_NEEDS_REVIEW",
            "every repeat is refused until a person decides"
        );
    }
    // The same ID with another method is still a conflict, and the review is not an answer.
    let other = key("cmd-archive-1", "store.rollback");
    assert_eq!(
        ledger
            .command_begin(Space::Normal, &other, &request, &recorded)
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
}

#[test]
fn only_an_open_intent_can_be_reviewed() {
    let (_home, ledger) = fresh();
    let stage = key("cmd-stage-4", "store.stage_candidate");
    assert_eq!(
        ledger.command_review(&stage).unwrap_err().code(),
        "ERR_INTERNAL",
        "no intent of this command is open"
    );
}
