//! Kill tests. The probe program is killed with SIGKILL at each fault point. The ledger is then reopened and
//! must show exactly one of the two correct outcomes: before the commit, or after it. Never a part of one.
//! A retry of the same command then gives one result. Fault points exist only in debug builds.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.
#![cfg(debug_assertions)]

mod common;

use common::{Home, open_at};
use harness_ledger::Ledger;
use harness_ledger::runs::{self, CommandKey, EventDraft, RunEventRequest, SubmitRun};
use harness_protocol::contracts_generated::run_generated::{EffectState, RunEventType, RunState};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus};

const RUN: &str = "run-one";
const SESSION: &str = "session-one";

/// The probe program. It is an example: `cargo test -p harness-ledger` builds it into `<target>/debug/examples`.
/// The target directory is `CARGO_TARGET_DIR` when it is set, otherwise the workspace's `target`.
fn probe_path() -> PathBuf {
    let target = std::env::var_os("CARGO_TARGET_DIR").map_or_else(
        || Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target"),
        PathBuf::from,
    );
    let probe = target
        .join("debug")
        .join("examples")
        .join("ledger-fault-probe");
    assert!(
        probe.exists(),
        "the probe is missing at {}: run `cargo test -p harness-ledger`, which builds examples",
        probe.display()
    );
    probe
}

/// Runs one probe operation, optionally with a fault point armed (`name`, or `name:n` for the n-th visit). A kill by a
/// fault point must come with its proof: the marker line names the point, the visit, and the pid of the killed probe.
fn probe(ledger: &Path, operation: &str, fault: Option<&str>) -> ExitStatus {
    let mut command = Command::new(probe_path());
    command.arg(ledger).arg(operation);
    command.env_remove("HARNESS_FAULT");
    command.env_remove("HARNESS_FAULT_MARKER");
    let marker = fault.map(|point| {
        // The marker sits beside the state folder, outside the ledger's own files.
        let home = ledger
            .parent()
            .and_then(Path::parent)
            .expect("a folder above the state");
        let marker = home.join(format!("marker-{point}"));
        let _ = std::fs::remove_file(&marker);
        marker
    });
    if let (Some(point), Some(marker)) = (fault, &marker) {
        command.env("HARNESS_FAULT", point);
        command.env("HARNESS_FAULT_MARKER", marker);
    }
    let mut child = command.spawn().expect("the probe starts");
    let pid = child.id();
    let status = child.wait().expect("the probe ends");
    if let (Some(point), Some(marker), true) = (fault, &marker, killed(status)) {
        let proof = std::fs::read_to_string(marker)
            .unwrap_or_default()
            .lines()
            .find_map(|line| serde_json::from_str::<Value>(line).ok())
            .unwrap_or_else(|| panic!("{point}: the kill left no proof"));
        let (name, visit) = point.split_once(':').unwrap_or((point, "1"));
        assert_eq!(proof["fault"], json!(name), "{point}: the point");
        let count = proof["count"].to_string();
        assert_eq!(count, visit, "{point}: the visit that killed");
        assert_eq!(
            proof["pid"],
            json!(pid),
            "{point}: the proof names the probe"
        );
    }
    status
}

fn killed(status: ExitStatus) -> bool {
    use std::os::unix::process::ExitStatusExt;
    status.signal() == Some(9)
}

fn key(command: &str) -> CommandKey {
    CommandKey {
        principal: "owner".into(),
        command_id: command.into(),
    }
}

fn count(home: &Home, table: &str) -> i64 {
    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    connection
        .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap()
}

fn event_request(lease: i64) -> RunEventRequest {
    RunEventRequest {
        key: Some(key("ev-1")),
        run_id: RUN.into(),
        lease_epoch: lease,
        draft: EventDraft {
            event_type: RunEventType::Status,
            payload: json!({ "note": "Καλημέρα" }),
            handle: None,
            correlation_id: None,
        },
        next_state: Some(RunState::Queued),
        state_reason: None,
        effects: vec![harness_ledger::effects::NewEffect {
            kind: "file_write".into(),
            target: "src/lib.rs".into(),
            before_sha256: None,
            after_sha256: None,
            approval_id: None,
        }],
    }
}

#[test]
fn a_submit_killed_at_each_point_is_either_absent_or_complete_and_a_retry_gives_one_run() {
    for point in ["ledger.tx.before_commit", "ledger.tx.after_commit"] {
        let home = Home::new();
        assert!(probe(&home.ledger_path(), "open", None).success());
        assert!(probe(&home.ledger_path(), "seed", None).success());
        let status = probe(&home.ledger_path(), "submit", Some(point));
        assert!(killed(status), "{point}: the process was not killed");

        let ledger = open_at(&home.ledger_path());
        let committed = count(&home, "runs") == 1;
        assert_eq!(
            committed,
            point == "ledger.tx.after_commit",
            "{point}: wrong outcome"
        );
        assert_eq!(
            count(&home, "commands"),
            i64::from(committed),
            "{point}: receipt and run disagree"
        );

        let request = SubmitRun {
            key: key("cmd-1"),
            contract: common::contract(RUN, SESSION, "Διόρθωσε τον αναλυτή", &[("tests", true)]),
            parent_run_id: None,
        };
        let retried = runs::submit(&ledger, request).unwrap();
        assert_eq!(
            retried.replayed, committed,
            "{point}: a retry after a commit must replay"
        );
        assert_eq!(
            count(&home, "runs"),
            1,
            "{point}: a retry made a second run"
        );
        assert_eq!(runs::get(&ledger, RUN).unwrap().state, RunState::Accepted);
    }
}

#[test]
fn an_event_killed_at_each_point_moves_state_event_and_effect_together_or_not_at_all() {
    for point in ["ledger.tx.before_commit", "ledger.tx.after_commit"] {
        let home = Home::new();
        assert!(probe(&home.ledger_path(), "open", None).success());
        assert!(probe(&home.ledger_path(), "seed", None).success());
        assert!(probe(&home.ledger_path(), "submit", None).success());
        let status = probe(&home.ledger_path(), "event", Some(point));
        assert!(killed(status), "{point}: the process was not killed");

        let ledger = open_at(&home.ledger_path());
        let run = runs::get(&ledger, RUN).unwrap();
        let effects = harness_ledger::effects::list_for_run(&ledger, RUN).unwrap();
        let committed = point == "ledger.tx.after_commit";
        // The event, its sequence and its effect were one transaction: either all of them are there or none. After
        // the commit the recovery of the open adds one event of its own, for the move to `reconciling`.
        let expected = if committed { 2 } else { 0 };
        assert_eq!(run.last_seq, expected, "{point}: sequence");
        assert_eq!(effects.len() == 1, committed, "{point}: effect");
        assert_eq!(count(&home, "stream_events"), expected, "{point}: event");
        if committed {
            // Recovery on open treats a prepared effect as possibly sent: it becomes unknown and its run
            // waits for reconciliation. That is the one correct state after this commit, not a partial one.
            assert_eq!(
                run.state,
                RunState::Reconciling,
                "{point}: recovery moves the run"
            );
            assert_eq!(run.state_reason.as_deref(), Some("recovery_after_restart"));
            assert_eq!(
                effects[0].state,
                EffectState::Unknown,
                "{point}: recovery marks the effect"
            );
        } else {
            assert_eq!(
                run.state,
                RunState::Accepted,
                "{point}: the state did not move"
            );
            assert!(effects.is_empty(), "{point}: the effect was not prepared");
        }

        let retried = runs::append_event(&ledger, &event_request(0)).unwrap();
        assert_eq!(
            retried.replayed, committed,
            "{point}: a retry after a commit must replay"
        );
        assert_eq!(
            retried.value.run_seq, 1,
            "{point}: the sequence has one event"
        );
        assert_eq!(
            count(&home, "stream_events"),
            expected.max(1),
            "{point}: a retry wrote a second event"
        );
        assert_eq!(
            harness_ledger::effects::list_for_run(&ledger, RUN)
                .unwrap()
                .len(),
            1
        );
    }
}

/// The mark `dispatched` is committed before a worker calls the outside. A crash around it leaves an effect that may have
/// happened: after the restart it is unknown, it is never dispatched again, and only a person or a check settles it.
#[test]
fn an_effect_that_may_have_been_dispatched_is_never_dispatched_again() {
    use harness_ledger::effects;
    for point in ["ledger.tx.before_commit:2", "ledger.tx.after_commit:2"] {
        let home = Home::new();
        for operation in ["open", "seed", "submit"] {
            assert!(probe(&home.ledger_path(), operation, None).success());
        }
        let status = probe(&home.ledger_path(), "event-dispatch", Some(point));
        assert!(killed(status), "{point}: the process was not killed");
        let before: String = rusqlite::Connection::open(home.ledger_path())
            .unwrap()
            .query_row("SELECT state FROM effects", [], |row| row.get(0))
            .unwrap();
        let committed = point.starts_with("ledger.tx.after_commit");
        assert_eq!(before, if committed { "dispatched" } else { "prepared" });

        let ledger = open_at(&home.ledger_path());
        let effect = effects::list_for_run(&ledger, RUN).unwrap().remove(0);
        assert_eq!(effect.state, EffectState::Unknown, "{point}");
        assert_eq!(
            runs::get(&ledger, RUN).unwrap().state,
            RunState::Reconciling
        );
        // The worker of before has lost its lease with the crash, and whoever has the next one cannot dispatch it either.
        for (lease, code) in [(0, "ERR_STALE_LEASE"), (1, "ERR_INVALID_TRANSITION")] {
            let again = effects::dispatch(&ledger, &effect.effect_id, lease).unwrap_err();
            assert_eq!(again.code(), code, "{point}");
        }
        let settled = effects::reconcile(&ledger, &effect.effect_id).unwrap();
        assert_eq!(settled.state, EffectState::Reconciled, "{point}");
    }
}

/// A file that has data but no schema: the state of a supported older version before its own migration.
fn version_zero_file(path: &Path) {
    let connection = rusqlite::Connection::open(path).unwrap();
    connection.execute_batch("CREATE TABLE old_notes(body TEXT); INSERT INTO old_notes VALUES ('Καλημέρα'); DROP TABLE old_notes;").unwrap();
}

fn has_schema_record(path: &Path) -> bool {
    let connection = rusqlite::Connection::open(path).unwrap();
    connection
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE name = 'schema_migrations'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap()
        == 1
}

#[test]
fn a_crash_during_migration_leaves_the_old_file_and_a_second_open_completes_it() {
    for point in [
        "ledger.migrate.after_backup",
        "ledger.migrate.before_commit",
    ] {
        let home = Home::new();
        std::fs::create_dir_all(home.state_dir()).unwrap();
        version_zero_file(&home.ledger_path());
        let status = probe(&home.ledger_path(), "open", Some(point));
        assert!(killed(status), "{point}: the process was not killed");
        assert!(
            !has_schema_record(&home.ledger_path()),
            "{point}: a half migration was committed"
        );

        let ledger = open_at(&home.ledger_path());
        assert_eq!(
            ledger.schema_version().unwrap(),
            harness_ledger::MIGRATIONS
                .last()
                .map_or(1, |migration| migration.version),
            "{point}: the second open migrates"
        );
        let backups = std::fs::read_dir(home.state_dir().join("backups"))
            .unwrap()
            .count();
        assert!(
            backups >= 2,
            "{point}: each attempt before the commit takes a copy first"
        );
    }
}

#[test]
fn a_crash_after_the_migration_commit_keeps_the_new_schema() {
    let home = Home::new();
    std::fs::create_dir_all(home.state_dir()).unwrap();
    version_zero_file(&home.ledger_path());
    // Kill after the commit of the first write of the probe: migration is already committed by then.
    let status = probe(&home.ledger_path(), "seed", Some("ledger.tx.after_commit"));
    assert!(killed(status));
    assert!(has_schema_record(&home.ledger_path()));
    let ledger = open_at(&home.ledger_path());
    assert_eq!(runs::get(&ledger, RUN).unwrap_err().code(), "ERR_NOT_FOUND");
    assert!(
        harness_ledger::sessions::get(&ledger, SESSION).is_ok(),
        "the committed session survives the kill"
    );
}

/// A roll-up killed inside its transaction, after the totals are written and before the spans are deleted, leaves
/// every span where it was: nothing is counted twice and nothing is lost. A second pass then counts each span once.
#[cfg(debug_assertions)]
#[test]
fn a_span_roll_up_killed_mid_transaction_moves_every_span_once_or_not_at_all() {
    let home = common::Home::new();
    let path = home.ledger_path();
    {
        // Stored 40 days before the clock of the program that is killed, or of the second pass.
        let clock = harness_ledger::FixedClock::new(common::START_MS - 40 * 86_400_000);
        let ledger = Ledger::open(
            &path,
            std::sync::Arc::new(clock),
            std::sync::Arc::new(harness_ledger::FixedIds::new()),
        )
        .unwrap();
        for _ in 0..3 {
            let span = harness_ledger::spans::NewSpan {
                span_id: None,
                trace_id: "trace-one".into(),
                parent_span_id: None,
                session_id: None,
                turn_index: None,
                name: "harness.llm.call".into(),
                start_ns: 0,
                end_ns: 1_000_000,
                status: harness_ledger::spans::StatusCode::Ok,
                attributes: serde_json::json!({}),
                events: serde_json::json!([]),
            };
            harness_ledger::spans::write(&ledger, &span).unwrap();
        }
    }
    assert!(killed(probe(
        &path,
        "roll-spans",
        Some("ledger.spans.before_delete")
    )));
    let counts = |sql: &str| -> i64 {
        rusqlite::Connection::open(&path)
            .unwrap()
            .query_row(sql, [], |row| row.get(0))
            .unwrap()
    };
    assert_eq!(
        counts("SELECT count(*) FROM otel_spans"),
        3,
        "the killed pass left the spans"
    );
    assert_eq!(
        counts("SELECT COALESCE(SUM(spans), 0) FROM otel_span_days"),
        0,
        "and wrote no totals"
    );
    assert!(probe(&path, "roll-spans", None).success());
    assert_eq!(counts("SELECT count(*) FROM otel_spans"), 0);
    assert_eq!(
        counts("SELECT COALESCE(SUM(spans), 0) FROM otel_span_days"),
        3
    );
}
