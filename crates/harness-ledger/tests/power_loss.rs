//! A loss of power, as far as it can be tried on a running computer (decision 0002, "Loss of power"): of what was written after the last
//! write that waited for the drive, the drive has only a part. The files are copied with such an end and opened again.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::{RUN, SESSION, count, event, move_to, setup, submit_goal};
use common::{Home, open_at};
use harness_ledger::Ledger;
use harness_ledger::runs::{self, EventMessage, RunEntry};
use harness_ledger::stream::{self, feed};
use harness_protocol::contracts_generated::run_generated::{RunEvent, RunEventType, RunState};
use serde_json::{Value, json};
use std::path::PathBuf;

/// No multiple of a page with its header, so most cuts come in the middle of one.
const STEP: usize = 9_700;
const LOST_PAGE: usize = 4_096;

fn log_of(home: &Home) -> PathBuf {
    home.state_dir().join("ledger.sqlite-wal")
}

fn tells(ledger: &Ledger, kind: RunEventType, payload: Value, words: Option<&str>) -> i64 {
    let mut request = event(0, None, None, vec![]);
    request.draft.event_type = kind;
    request.draft.payload = payload;
    let message = words.map(|words| EventMessage {
        project_id: "project-one".into(),
        content: Some(json!({ "content": words }).to_string()),
        entry: Some(RunEntry {
            parent_entry_id: None,
            turn_index: 1,
            role: "assistant".into(),
            body: words.into(),
        }),
        delivers: None,
    });
    let told = runs::append_event_with(ledger, &request, message.as_ref()).unwrap();
    told.value.run_seq
}

/// The home as the drive has it when it got only this of the log.
fn after_the_loss(home: &Home, log: &[u8]) -> Home {
    let left = Home::new();
    std::fs::create_dir_all(left.state_dir()).unwrap();
    for entry in std::fs::read_dir(home.state_dir()).unwrap() {
        let entry = entry.unwrap();
        // The index of the log is no part of the record: it is made again from the log.
        if !["ledger.sqlite-wal", "ledger.sqlite-shm"]
            .map(Into::into)
            .contains(&entry.file_name())
        {
            std::fs::copy(entry.path(), left.state_dir().join(entry.file_name())).unwrap();
        }
    }
    std::fs::write(log_of(&left), log).unwrap();
    left
}

fn all(ledger: &Ledger) -> Vec<RunEvent> {
    runs::events_after(ledger, RUN, 0, 100).unwrap()
}

#[test]
fn a_loss_of_power_takes_events_only_from_the_end_and_the_run_goes_on_from_the_rest() {
    let (home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Διόρθωσε το").unwrap();
    move_to(&ledger, RunState::Running, 0);
    assert!(ledger.empty_write_ahead_file().unwrap());
    // This is the last write that waits. What the drive has of the log up to here is safe.
    tells(
        &ledger,
        RunEventType::Status,
        json!({ "phase": "files_begin" }),
        None,
    );
    let safe = std::fs::read(log_of(&home)).unwrap().len();
    let waited = all(&ledger).len();

    tells(
        &ledger,
        RunEventType::Status,
        json!({ "phase": "answer" }),
        Some("Διαβάζω 🪨"),
    );
    tells(
        &ledger,
        RunEventType::ToolStart,
        json!({ "tool_class": "read" }),
        None,
    );
    tells(
        &ledger,
        RunEventType::ToolResult,
        json!({ "ok": true }),
        Some("ό,τι διάβασε"),
    );
    stream::append_text(&ledger, RUN, 0, &"και μετά ".repeat(20)).unwrap();
    let last = tells(
        &ledger,
        RunEventType::Status,
        json!({ "phase": "request" }),
        None,
    );
    let log = std::fs::read(log_of(&home)).unwrap();
    let told = all(&ledger);
    assert!(log.len() > safe && told.len() > waited + 4);

    let mut ends = std::collections::BTreeSet::new();
    let cuts = (safe..log.len()).step_by(STEP).chain([log.len()]);
    for cut in cuts {
        // Either nothing came after the cut, or the drive has written a later part before an earlier one.
        let mut hole = log.clone();
        let end = log.len().min(cut + LOST_PAGE);
        hole[cut..end].fill(0);
        for on_the_drive in [&log[..cut], &hole] {
            let left = after_the_loss(&home, on_the_drive);
            let again = open_at(&left.ledger_path());
            let events = all(&again);
            assert_eq!(
                events,
                told[..events.len()],
                "cut at {cut}: only the end is gone"
            );
            assert!(
                events.len() >= waited,
                "cut at {cut}: what has waited is there"
            );
            ends.insert(events.len());
            let named = events
                .iter()
                .filter(|event| event.payload.contains_key("entry_id"));
            assert_eq!(
                count(&left, "session_entries"),
                named.count() as i64,
                "cut at {cut}"
            );

            // Whoever has seen the lost ones is told to begin again.
            let seen = feed(&again, RUN, last, 100).unwrap();
            assert_eq!(seen.contiguous, events.len() == told.len(), "cut at {cut}");
            let next = tells(
                &again,
                RunEventType::Status,
                json!({ "phase": "resumed" }),
                None,
            );
            assert_eq!(
                next,
                events.len() as i64 + 1,
                "cut at {cut}: no number is left out"
            );
        }
    }
    assert!(
        ends.contains(&waited) && ends.contains(&told.len()),
        "{ends:?}"
    );
    assert!(
        ends.len() > 4,
        "the cuts fall between the events too: {ends:?}"
    );
    assert_eq!(runs::get(&ledger, RUN).unwrap().session_id, SESSION);
}
