//! Old trace spans become daily totals (decision D12, "otel_span_days"): one transaction per pass adds every span that
//! was stored before the cutoff to the UTC day it was stored on, and deletes it, so a span is counted once.
//!
//! The times of a span count from the start of its trace (contract `TraceSpan`), so they say nothing about its age.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Home, fresh_clocked};
use harness_ledger::retention;
use harness_ledger::spans::{self, NewSpan, StatusCode};
use harness_ledger::{FixedClock, Ledger};
use serde_json::json;

const MS: i64 = 1_000_000;
const DAY_MS: i64 = 86_400_000;

fn span(name: &str, status: StatusCode, duration_ms: i64) -> NewSpan {
    NewSpan {
        span_id: None,
        trace_id: "trace-one".into(),
        parent_span_id: None,
        session_id: None,
        turn_index: None,
        name: name.into(),
        start_ns: 40 * MS,
        end_ns: (40 + duration_ms) * MS,
        status,
        attributes: json!({ "step": "Καλημέρα" }),
        events: json!([]),
    }
}

fn write(ledger: &Ledger, name: &str, status: StatusCode, duration_ms: i64) {
    spans::write(ledger, &span(name, status, duration_ms))
        .unwrap()
        .expect("the span is stored");
}

/// Lets some days pass. The clock starts on 2026-12-23 at 18:00 UTC.
fn days_pass(clock: &FixedClock, days: i64) {
    clock.advance(days * DAY_MS);
}

fn number(home: &Home, sql: &str) -> i64 {
    rusqlite::Connection::open(home.ledger_path())
        .unwrap()
        .query_row(sql, [], |row| row.get(0))
        .unwrap()
}

fn detail_count(home: &Home) -> i64 {
    number(home, "SELECT count(*) FROM otel_spans")
}

/// The totals, one text for each row: day, name, status, spans, sum and longest in milliseconds.
fn day_rows(home: &Home) -> Vec<String> {
    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let mut statement = connection
        .prepare(
            "SELECT day || ' ' || name || ' ' || status_code || ' ' || spans || ' ' || total_ms || ' ' || max_ms
             FROM otel_span_days ORDER BY 1",
        )
        .unwrap();
    statement
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

#[test]
fn a_fresh_span_keeps_its_detail_whatever_its_times_in_the_trace_are() {
    let (home, ledger, clock) = fresh_clocked();
    write(&ledger, "harness.llm.call", StatusCode::Ok, 350);
    days_pass(&clock, 29);
    let report = retention::prune_expired(&ledger).unwrap();
    assert_eq!(report.spans.spans_moved, 0);
    assert_eq!(detail_count(&home), 1);
    days_pass(&clock, 2);
    let report = retention::prune_expired(&ledger).unwrap();
    assert_eq!(report.spans.spans_moved, 1);
    assert_eq!(
        day_rows(&home),
        ["2026-12-23 harness.llm.call OK 1 350 350"]
    );
}

#[test]
fn old_spans_move_to_the_utc_day_they_were_stored_on_and_leave_the_detail_table() {
    let (home, ledger, clock) = fresh_clocked();
    write(&ledger, "harness.tool.exec", StatusCode::Ok, 7);
    clock.advance(6 * 3_600_000 - 1);
    write(&ledger, "harness.llm.call", StatusCode::Ok, 2);
    clock.advance(1);
    write(&ledger, "harness.llm.call", StatusCode::Ok, 5);
    write(&ledger, "harness.llm.call", StatusCode::Ok, 4);
    write(&ledger, "harness.llm.call", StatusCode::Error, 3);
    days_pass(&clock, 40);
    write(&ledger, "harness.llm.call", StatusCode::Ok, 1);
    let moved = spans::roll_up(&ledger, spans::DETAIL_SECONDS).unwrap();
    assert_eq!((moved.spans_moved, moved.day_rows_written), (5, 4));
    assert_eq!(detail_count(&home), 1, "the recent span keeps its detail");
    assert_eq!(
        day_rows(&home),
        [
            "2026-12-23 harness.llm.call OK 1 2 2",
            "2026-12-23 harness.tool.exec OK 1 7 7",
            "2026-12-24 harness.llm.call ERROR 1 3 3",
            "2026-12-24 harness.llm.call OK 2 9 5",
        ]
    );
}

#[test]
fn a_second_pass_and_a_day_that_has_totals_already_never_count_a_span_twice() {
    let (home, ledger, clock) = fresh_clocked();
    write(&ledger, "harness.llm.call", StatusCode::Ok, 2);
    clock.advance(3_600_000);
    write(&ledger, "harness.llm.call", StatusCode::Ok, 9);
    // The cutoff falls between the two spans of one day.
    clock.advance(1_800_000);
    let first = spans::roll_up(&ledger, 3_600).unwrap();
    assert_eq!((first.spans_moved, first.day_rows_written), (1, 1));
    let again = spans::roll_up(&ledger, 3_600).unwrap();
    assert_eq!((again.spans_moved, again.day_rows_written), (0, 0));
    days_pass(&clock, 31);
    let rest = spans::roll_up(&ledger, spans::DETAIL_SECONDS).unwrap();
    assert_eq!((rest.spans_moved, rest.day_rows_written), (1, 1));
    assert_eq!(
        day_rows(&home),
        ["2026-12-23 harness.llm.call OK 2 11 9"],
        "the later span is added to the day that already has totals"
    );
}

#[test]
fn the_cutoff_is_a_parameter_and_the_default_is_thirty_days() {
    let (home, ledger, clock) = fresh_clocked();
    assert_eq!(spans::DETAIL_SECONDS, 30 * 24 * 60 * 60);
    write(&ledger, "harness.llm.call", StatusCode::Ok, 4);
    days_pass(&clock, 20);
    let default = spans::roll_up(&ledger, spans::DETAIL_SECONDS).unwrap();
    assert_eq!(default.spans_moved, 0, "20 days old is inside 30");
    let shorter = spans::roll_up(&ledger, 10 * 24 * 60 * 60).unwrap();
    assert_eq!(shorter.spans_moved, 1, "and outside 10");
    assert_eq!(detail_count(&home), 0);
}

/// Appendix A shortens the names in a comment, and the contract and section 15 have them with the prefix. Both are
/// taken; one form is stored, so that a day has one row for each name.
#[test]
fn a_span_name_is_stored_in_the_form_of_the_contract() {
    let (_home, ledger, _clock) = fresh_clocked();
    for name in [
        "harness.turn",
        "llm.call",
        "harness.llm.call",
        "harness.memory.retrieve",
    ] {
        write(&ledger, name, StatusCode::Ok, 1);
    }
    let mut names: Vec<String> = spans::trace(&ledger, "trace-one")
        .unwrap()
        .into_iter()
        .map(|span| span.name)
        .collect();
    names.sort();
    assert_eq!(
        names,
        [
            "harness.llm.call",
            "harness.llm.call",
            "harness.memory.retrieve",
            "harness.turn"
        ]
    );
    for wrong in [
        "made.up",
        "harness.made.up",
        "harness.harness.turn",
        "turn2",
        "",
    ] {
        assert!(
            spans::write(&ledger, &span(wrong, StatusCode::Ok, 1)).is_err(),
            "{wrong}"
        );
    }
}

/// The contract of a span decides what is stored, so what is read back always fits it.
#[test]
fn a_span_that_its_contract_refuses_is_refused_with_its_member() {
    let (home, ledger, _clock) = fresh_clocked();
    let base = span("harness.llm.call", StatusCode::Ok, 1);
    let cases = [
        (
            NewSpan {
                start_ns: -1,
                ..base.clone()
            },
            "/start_ns",
        ),
        (
            NewSpan {
                turn_index: Some(-1),
                ..base.clone()
            },
            "/turn_index",
        ),
        (
            NewSpan {
                attributes: json!("x"),
                ..base.clone()
            },
            "/attributes",
        ),
        (
            NewSpan {
                events: json!([{ "at": 1 }]),
                ..base.clone()
            },
            "/events/0",
        ),
        (
            NewSpan {
                trace_id: "not an id".into(),
                ..base.clone()
            },
            "/trace_id",
        ),
    ];
    for (wrong, at) in cases {
        match spans::write(&ledger, &wrong).unwrap_err() {
            harness_ledger::LedgerError::Schema { path, .. } => {
                assert!(path.starts_with(at), "{at}: {path}");
            }
            other => panic!("{at}: {other}"),
        }
    }
    let event = json!([{ "name": "first_token", "offset_ns": 350, "attributes": { "tokens": 1 } }]);
    spans::write(
        &ledger,
        &NewSpan {
            events: event,
            ..base
        },
    )
    .unwrap();
    assert_eq!(detail_count(&home), 1);
}
