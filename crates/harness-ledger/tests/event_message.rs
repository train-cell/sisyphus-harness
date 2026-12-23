//! An event keeps the message that it names (decision 0002, "What a worker writes"): the exact message, its entry in the
//! session and the event are one transaction, so the record never has one of them without the others.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::{RUN, SESSION, count, event, finish_with, key, move_to, setup, submit_goal};
use common::{fresh_clocked, hash_of, receipt, seed_session_on};
use harness_ledger::blobs::{self, GRACE_SECONDS};
use harness_ledger::entries;
use harness_ledger::outbox::{self, OutboxState};
use harness_ledger::runs::{self, EventMessage, RunEntry, RunEventRequest};
use harness_ledger::{Ledger, LedgerError};
use harness_protocol::contracts_generated::run_generated::RunState;
use serde_json::{Value, json};

const CONTENT: &str = r#"{"role":"user","content":"Ο Σίσυφος 🪨"}"#;
const TEXT: &str = "Ο Σίσυφος 🪨";
const TABLES: [&str; 4] = ["stream_events", "session_entries", "blobs", "commands"];

fn message(parent: Option<&str>) -> EventMessage {
    EventMessage {
        project_id: "project-one".into(),
        content: Some(CONTENT.into()),
        entry: Some(RunEntry {
            parent_entry_id: parent.map(str::to_owned),
            turn_index: 1,
            role: "user".into(),
            body: TEXT.into(),
        }),
        delivers: None,
    }
}

/// A message that waits for a session.
fn waiting(ledger: &Ledger, session: &str, key: &str) -> String {
    let target = outbox::session_target(session);
    let told = json!({"text": key});
    let (row, _) = outbox::enqueue(ledger, &target, key, &told, &ledger.now()).unwrap();
    row.outbox_id
}

fn running(ledger: &Ledger) {
    submit_goal(ledger, "cmd-1", "Fix").unwrap();
    move_to(ledger, RunState::Running, 0);
}

fn last_payload(ledger: &Ledger) -> Value {
    let told = runs::events_after(ledger, RUN, 0, 100).unwrap();
    serde_json::to_value(&told.last().unwrap().payload).unwrap()
}

fn write(
    ledger: &Ledger,
    request: &RunEventRequest,
    message: &EventMessage,
) -> Result<runs::EventReceipt, LedgerError> {
    runs::append_event_with(ledger, request, Some(message)).map(|answer| answer.value)
}

#[test]
fn an_event_names_the_message_and_the_entry_that_were_kept_with_it() {
    let (home, ledger) = setup();
    running(&ledger);
    let first = event(0, Some("say-1"), None, vec![]);
    let told = write(&ledger, &first, &message(None)).unwrap();
    let handle = format!("evidence://{}", hash_of(CONTENT));
    let entry = told.entry_id.clone().unwrap();
    assert_eq!(told.message.as_deref(), Some(handle.as_str()));
    assert_eq!(
        last_payload(&ledger),
        json!({"note": "working", "message": [handle], "entry_id": entry})
    );
    let kept = entries::get(&ledger, &entry).unwrap();
    assert_eq!(kept.session_id, SESSION, "the session of the run");
    assert_eq!(
        (kept.content_sha256.as_str(), kept.role.as_str()),
        (hash_of(TEXT).as_str(), "user")
    );
    assert_eq!(
        entries::search(&ledger, SESSION, "σισυφος", 10).unwrap()[0].entry_id,
        entry
    );

    let written = TABLES.map(|table| count(&home, table));
    assert_eq!(write(&ledger, &first, &message(None)).unwrap(), told);
    assert_eq!(
        TABLES.map(|table| count(&home, table)),
        written,
        "a repeat writes nothing"
    );
    let mut other = message(None);
    other.content = Some("another message".into());
    let refused = write(&ledger, &first, &other).unwrap_err();
    assert_eq!(refused.code(), "ERR_COMMAND_CONFLICT");

    let mut next = message(Some(&entry));
    next.content = None;
    let second = write(&ledger, &event(0, Some("say-2"), None, vec![]), &next).unwrap();
    assert_eq!(second.message, None);
    let path = entries::branch(&ledger, second.entry_id.as_deref().unwrap()).unwrap();
    assert_eq!(path.len(), 2, "it follows the first entry");
}

#[test]
fn a_refused_event_keeps_neither_its_message_nor_its_entry() {
    let (home, ledger) = setup();
    running(&ledger);
    let before = TABLES.map(|table| count(&home, table));
    let stale = event(7, Some("stale"), None, vec![]);
    assert_eq!(
        write(&ledger, &stale, &message(None)).unwrap_err().code(),
        "ERR_STALE_LEASE"
    );
    let good = |command: &str| event(0, Some(command), None, vec![]);
    let nowhere = message(Some("entry-of-nobody"));
    assert_eq!(
        write(&ledger, &good("nowhere"), &nowhere)
            .unwrap_err()
            .code(),
        "ERR_NOT_FOUND"
    );
    for member in ["message", "entry_id"] {
        let mut forged = good(member);
        forged.draft.payload = json!({ member: "said by the worker" });
        match write(&ledger, &forged, &message(None)).unwrap_err() {
            LedgerError::ContractRule { path, .. } => {
                assert_eq!(path, format!("/payload/{member}"))
            }
            other => panic!("{other}"),
        }
    }
    assert_eq!(TABLES.map(|table| count(&home, table)), before);

    finish_with(
        &ledger,
        "end",
        receipt(RUN, "failed", Some("x"), &[("tests", "failed")]),
    )
    .unwrap();
    let ended = TABLES.map(|table| count(&home, table));
    assert_eq!(
        write(&ledger, &good("late"), &message(None))
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
    assert_eq!(TABLES.map(|table| count(&home, table)), ended);
}

#[test]
fn the_run_and_the_entry_keep_the_message_from_the_cleanup() {
    let (_home, ledger, clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    running(&ledger);
    let mut request = event(0, None, None, vec![]);
    request.key = Some(key("say-1"));
    write(&ledger, &request, &message(None)).unwrap();
    clock.advance((GRACE_SECONDS + 24 * 60 * 60) * 1000);
    let taken = blobs::reclaim(&ledger, &blobs::grace_cutoff(&ledger)).unwrap();
    assert!(taken.is_empty(), "{taken:?}");
}

#[test]
fn a_message_that_waited_is_delivered_with_its_event_and_only_once() {
    let (home, ledger) = setup();
    running(&ledger);
    let target = outbox::session_target(SESSION);
    let ids = ["πρώτο", "second", "τρίτο"].map(|key| waiting(&ledger, SESSION, key));
    let order = |ledger: &Ledger| -> Vec<String> {
        let rows = outbox::pending(ledger, &target, 10).unwrap();
        rows.into_iter().map(|row| row.outbox_id).collect()
    };
    assert_eq!(order(&ledger), ids, "in the order in which they came");
    assert_eq!(outbox::pending(&ledger, &target, 2).unwrap().len(), 2);

    let mut told = message(None);
    told.delivers = Some(ids[0].clone());
    let first = event(0, Some("steer-1"), None, vec![]);
    let answer = write(&ledger, &first, &told).unwrap();
    assert_eq!(
        outbox::get(&ledger, &ids[0]).unwrap().state,
        OutboxState::Acked
    );
    assert_eq!(last_payload(&ledger)["delivers"], json!(ids[0]));
    assert_eq!(order(&ledger), ids[1..]);
    assert_eq!(write(&ledger, &first, &told).unwrap(), answer, "a repeat");

    // Another worker, or the same one under another command, finds nothing that waits.
    let before = TABLES.map(|table| count(&home, table));
    let again = event(0, Some("steer-2"), None, vec![]);
    let refused = write(&ledger, &again, &told).unwrap_err();
    assert_eq!(refused.code(), "ERR_NOT_FOUND");
    assert_eq!(TABLES.map(|table| count(&home, table)), before);
}

#[test]
fn a_run_takes_no_message_of_another_session_and_none_that_goes_outside() {
    let (_home, ledger) = setup();
    running(&ledger);
    let foreign = waiting(&ledger, "session-other", "ξένο");
    let outside = outbox::enqueue(&ledger, "telegram", "out", &json!({}), &ledger.now()).unwrap();
    for id in [foreign, outside.0.outbox_id, "outbox-none".to_owned()] {
        let mut told = message(None);
        told.delivers = Some(id.clone());
        let request = event(0, Some("steer"), None, vec![]);
        let refused = write(&ledger, &request, &told).unwrap_err();
        assert_eq!(refused.code(), "ERR_NOT_FOUND", "{id}");
        assert!(outbox::get(&ledger, &id).map_or(true, |row| row.state == OutboxState::Pending));
    }
}
