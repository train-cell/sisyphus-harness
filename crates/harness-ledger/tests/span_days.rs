//! Old trace spans become daily totals (decision D12, "otel_span_days"): one transaction per pass adds every
//! span that ended before the cutoff to its UTC day and deletes it, so a span is counted once, and a late span
//! of a day that already has totals is added to them.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Home, fresh_clocked};
use harness_ledger::retention;
use harness_ledger::spans::{self, NewSpan, StatusCode};
use serde_json::json;

const DAY_NS: i64 = 86_400 * 1_000_000_000;
const MS: i64 = 1_000_000;

/// The UTC midnight `days_ago` days before the fixed clock's day, in nanoseconds.
fn midnight(days_ago: i64) -> i64 {
    (common::START_MS / 86_400_000 - days_ago) * DAY_NS
}

fn span(name: &str, status: StatusCode, end_ns: i64, duration_ms: i64) -> NewSpan {
    NewSpan {
        span_id: None,
        trace_id: "trace-one".into(),
        parent_span_id: None,
        session_id: None,
        turn_index: None,
        name: name.into(),
        start_ns: end_ns - duration_ms * MS,
        end_ns,
        status,
        attributes: json!({ "step": "Καλημέρα" }),
        events: json!([]),
    }
}

fn write(ledger: &harness_ledger::Ledger, span: &NewSpan) {
    spans::write(ledger, span)
        .unwrap()
        .expect("the span is stored");
}

fn detail_count(home: &Home) -> i64 {
    rusqlite::Connection::open(home.ledger_path())
        .unwrap()
        .query_row("SELECT count(*) FROM otel_spans", [], |row| row.get(0))
        .unwrap()
}

fn day_rows(home: &Home) -> Vec<(String, String, String, i64, i64, i64)> {
    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let mut statement = connection
        .prepare("SELECT day, name, status_code, spans, total_ms, max_ms FROM otel_span_days ORDER BY day, name, status_code")
        .unwrap();
    statement
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
            ))
        })
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn counted_spans(home: &Home) -> i64 {
    rusqlite::Connection::open(home.ledger_path())
        .unwrap()
        .query_row(
            "SELECT COALESCE(SUM(spans), 0) FROM otel_span_days",
            [],
            |row| row.get(0),
        )
        .unwrap()
}

#[test]
fn old_spans_move_to_their_utc_day_and_leave_the_detail_table() {
    let (home, ledger, _clock) = fresh_clocked();
    write(
        &ledger,
        &span(
            "llm.call",
            StatusCode::Ok,
            midnight(40) + 10 * 3_600 * 1_000_000_000,
            2,
        ),
    );
    write(
        &ledger,
        &span(
            "llm.call",
            StatusCode::Ok,
            midnight(40) + 11 * 3_600 * 1_000_000_000,
            5,
        ),
    );
    write(
        &ledger,
        &span(
            "llm.call",
            StatusCode::Error,
            midnight(40) + 12 * 3_600 * 1_000_000_000,
            3,
        ),
    );
    write(
        &ledger,
        &span(
            "tool.exec",
            StatusCode::Ok,
            midnight(41) + 10 * 3_600 * 1_000_000_000,
            7,
        ),
    );
    write(
        &ledger,
        &span(
            "llm.call",
            StatusCode::Ok,
            common::START_MS * MS - 3_600 * 1_000_000_000,
            1,
        ),
    );

    let moved = spans::roll_up(&ledger, spans::DETAIL_SECONDS).unwrap();
    assert_eq!((moved.spans_moved, moved.day_rows_written), (4, 3));
    assert_eq!(
        detail_count(&home),
        1,
        "the recent span stays in the detail table"
    );
    assert_eq!(
        day_rows(&home),
        vec![
            (
                "2026-11-12".into(),
                "tool.exec".into(),
                "OK".into(),
                1,
                7,
                7
            ),
            (
                "2026-11-13".into(),
                "llm.call".into(),
                "ERROR".into(),
                1,
                3,
                3
            ),
            ("2026-11-13".into(), "llm.call".into(), "OK".into(), 2, 7, 5),
        ]
    );
}

#[test]
fn a_second_pass_and_a_late_span_never_count_a_span_twice() {
    let (home, ledger, _clock) = fresh_clocked();
    write(
        &ledger,
        &span(
            "llm.call",
            StatusCode::Ok,
            midnight(40) + 10 * 3_600 * 1_000_000_000,
            2,
        ),
    );
    write(
        &ledger,
        &span(
            "llm.call",
            StatusCode::Ok,
            midnight(40) + 11 * 3_600 * 1_000_000_000,
            5,
        ),
    );
    spans::roll_up(&ledger, spans::DETAIL_SECONDS).unwrap();
    let again = spans::roll_up(&ledger, spans::DETAIL_SECONDS).unwrap();
    assert_eq!(
        (again.spans_moved, again.day_rows_written),
        (0, 0),
        "nothing is old and unrolled any more"
    );

    write(
        &ledger,
        &span(
            "llm.call",
            StatusCode::Ok,
            midnight(40) + 13 * 3_600 * 1_000_000_000,
            9,
        ),
    );
    let late = spans::roll_up(&ledger, spans::DETAIL_SECONDS).unwrap();
    assert_eq!((late.spans_moved, late.day_rows_written), (1, 1));
    assert_eq!(
        day_rows(&home),
        vec![(
            "2026-11-13".into(),
            "llm.call".into(),
            "OK".into(),
            3,
            16,
            9
        )],
        "the late span is added to the day that already has totals"
    );
    assert_eq!(
        counted_spans(&home),
        3,
        "three spans were written, and each is counted once"
    );
}

#[test]
fn the_cutoff_is_a_parameter_and_the_default_is_thirty_days() {
    let (home, ledger, _clock) = fresh_clocked();
    assert_eq!(spans::DETAIL_SECONDS, 30 * 24 * 60 * 60);
    write(
        &ledger,
        &span(
            "llm.call",
            StatusCode::Ok,
            midnight(20) + 10 * 3_600 * 1_000_000_000,
            4,
        ),
    );
    assert_eq!(
        spans::roll_up(&ledger, spans::DETAIL_SECONDS)
            .unwrap()
            .spans_moved,
        0,
        "20 days old is inside 30"
    );
    assert_eq!(
        spans::roll_up(&ledger, 10 * 24 * 60 * 60)
            .unwrap()
            .spans_moved,
        1,
        "and outside 10"
    );
    assert_eq!(detail_count(&home), 0);
}

#[test]
fn prune_expired_reports_the_span_numbers() {
    let (_home, ledger, _clock) = fresh_clocked();
    write(
        &ledger,
        &span(
            "llm.call",
            StatusCode::Ok,
            midnight(40) + 10 * 3_600 * 1_000_000_000,
            2,
        ),
    );
    write(
        &ledger,
        &span(
            "tool.exec",
            StatusCode::Ok,
            midnight(41) + 10 * 3_600 * 1_000_000_000,
            7,
        ),
    );
    let report = retention::prune_expired(&ledger).unwrap();
    assert_eq!(
        (report.spans.spans_moved, report.spans.day_rows_written),
        (2, 2)
    );
    assert_eq!(report.frames_pruned, 0);
}
