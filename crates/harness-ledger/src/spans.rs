//! Local OpenTelemetry-style spans, for the live trace explorer. Attributes are sanitized: a key that looks
//! like a credential is refused, and on low disk spans are shed first (plan §15, Appendix A "Local Spans").
//!
//! The times of a span count from the start of its trace (contract `TraceSpan`); its age counts from when it was stored.

use crate::clock::utc_text;
use crate::codec::{canonical, check_contract, enum_of, parse_stored, text_of};
use crate::credentials;
use crate::error::{LedgerError, Result};
use crate::fault;
use crate::ledger::{Ledger, Space};
use crate::lists::check_limit;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

/// What every span name begins with in the contract `SpanName`.
const NAME_PREFIX: &str = "harness.";

/// The status code of a span.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum StatusCode {
    /// Finished fine.
    #[serde(rename = "OK")]
    Ok,
    /// Finished with an error.
    #[serde(rename = "ERROR")]
    Error,
    /// Not set.
    #[serde(rename = "UNSET")]
    Unset,
}

/// A span to write.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewSpan {
    /// The span, when the caller has an ID.
    pub span_id: Option<String>,
    /// The trace.
    pub trace_id: String,
    /// The parent span.
    pub parent_span_id: Option<String>,
    /// The session.
    pub session_id: Option<String>,
    /// The turn.
    pub turn_index: Option<i64>,
    /// The name, a `SpanName` of the contract, with or without the prefix `harness.`.
    pub name: String,
    /// Start, in nanoseconds from the start of the trace.
    pub start_ns: i64,
    /// End, in nanoseconds from the start of the trace.
    pub end_ns: i64,
    /// Its status.
    pub status: StatusCode,
    /// Sanitized attributes.
    pub attributes: Value,
    /// Events within the span.
    pub events: Value,
}

/// One stored span.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpanRecord {
    /// The span.
    pub span_id: String,
    /// The trace.
    pub trace_id: String,
    /// The parent.
    pub parent_span_id: Option<String>,
    /// The name.
    pub name: String,
    /// Start in nanoseconds.
    pub start_ns: i64,
    /// End in nanoseconds.
    pub end_ns: i64,
    /// Status.
    pub status: StatusCode,
    /// Attributes.
    pub attributes: Value,
}

/// Writes a span. Returns `None` when the disk is low and the span is shed.
pub fn write(ledger: &Ledger, span: &NewSpan) -> Result<Option<String>> {
    // Diagnostics are shed on low disk, before the write that would be refused (decision 0002, "Low disk").
    if ledger.disk_is_low()? {
        return Ok(None);
    }
    ledger.write_with(Space::Diagnostic, |tx| write_in(ledger, tx, span))
}

pub fn write_in(ledger: &Ledger, tx: &Transaction<'_>, span: &NewSpan) -> Result<Option<String>> {
    let id = span
        .span_id
        .clone()
        .unwrap_or_else(|| ledger.new_id("span"));
    let name = full_name(&span.name);
    check_contract(
        "TraceSpan",
        &serde_json::json!({
            "span_id": id, "trace_id": span.trace_id, "parent_span_id": span.parent_span_id,
            "session_id": span.session_id, "turn_index": span.turn_index, "name": name, "start_ns": span.start_ns,
            "end_ns": span.end_ns, "status_code": span.status, "attributes": span.attributes, "events": span.events,
        }),
    )?;
    if span.end_ns < span.start_ns {
        return Err(LedgerError::ContractRule {
            path: "/end_ns".into(),
            message: "a span ends after it starts".into(),
        });
    }
    credentials::refuse("/attributes", &span.attributes)?;
    credentials::refuse("/events", &span.events)?;
    tx.execute(
        "INSERT INTO otel_spans (span_id, trace_id, parent_span_id, session_id, turn_index, name, start_ns,
             end_ns, status_code, attributes_json, events_json, stored_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            id,
            span.trace_id,
            span.parent_span_id,
            span.session_id,
            span.turn_index,
            name,
            span.start_ns,
            span.end_ns,
            text_of(&span.status)?,
            canonical(&span.attributes),
            canonical(&span.events),
            ledger.now_ms()
        ],
    )?;
    Ok(Some(id))
}

/// The name as the contract has it. Appendix A shortens the names in a comment (`llm.call`), so that form is taken too.
fn full_name(name: &str) -> String {
    if name.starts_with(NAME_PREFIX) {
        name.to_owned()
    } else {
        format!("{NAME_PREFIX}{name}")
    }
}

/// Seconds a span keeps its detail: 30 days. An older span becomes a daily total (decision D12).
pub const DETAIL_SECONDS: i64 = 30 * 24 * 60 * 60;

/// What one roll-up moved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RollUpReport {
    /// Spans deleted from the detail table.
    pub spans_moved: usize,
    /// Daily total rows written or added to: one per UTC day, name and status that had a moved span.
    pub day_rows_written: usize,
}

/// Moves every span that was stored more than `seconds` ago into the daily totals, and deletes it, in one transaction.
///
/// Each span adds to the UTC day it was stored on, its name and its status: its count, its duration in whole milliseconds (rounded down),
/// and the maximum. A day that already has totals gets the late spans added to them. The insert and the delete are
/// one transaction, so a crash keeps both or neither: no span is counted twice, and none is lost.
pub fn roll_up(ledger: &Ledger, seconds: i64) -> Result<RollUpReport> {
    ledger.write(|tx| roll_up_in(ledger, tx, seconds))
}

pub fn roll_up_in(ledger: &Ledger, tx: &Transaction<'_>, seconds: i64) -> Result<RollUpReport> {
    if seconds < 0 {
        return Err(LedgerError::ContractRule {
            path: "/seconds".into(),
            message: "the detail period is not negative".into(),
        });
    }
    // Saturating: a period longer than the clock can count moves nothing.
    let cutoff_ms = ledger.now_ms().saturating_sub(seconds.saturating_mul(1000));
    let day_rows_written = tx.execute(
        "INSERT INTO otel_span_days (day, name, status_code, spans, total_ms, max_ms)
         SELECT strftime('%Y-%m-%d', stored_at_ms / 1000, 'unixepoch'), name, status_code,
                COUNT(*), SUM((end_ns - start_ns) / 1000000), MAX((end_ns - start_ns) / 1000000)
         FROM otel_spans
         WHERE stored_at_ms < ?1
         GROUP BY 1, 2, 3
         ON CONFLICT (day, name, status_code) DO UPDATE SET
           spans = otel_span_days.spans + excluded.spans,
           total_ms = otel_span_days.total_ms + excluded.total_ms,
           max_ms = MAX(otel_span_days.max_ms, excluded.max_ms)",
        params![cutoff_ms],
    )?;
    fault::point("ledger.spans.before_delete");
    let spans_moved = tx.execute(
        "DELETE FROM otel_spans WHERE stored_at_ms < ?1",
        params![cutoff_ms],
    )?;
    Ok(RollUpReport {
        spans_moved,
        day_rows_written,
    })
}

/// The spans of one trace, in start order, as the waterfall shows them.
pub fn trace(ledger: &Ledger, trace_id: &str) -> Result<Vec<SpanRecord>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT span_id, parent_span_id, name, start_ns, end_ns, status_code, attributes_json
             FROM otel_spans WHERE trace_id = ?1 ORDER BY start_ns, span_id",
        )?;
        let rows = statement.query_map([trace_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
            ))
        })?;
        let mut found = Vec::new();
        for row in rows {
            let row = row?;
            found.push(SpanRecord {
                span_id: row.0,
                trace_id: trace_id.to_owned(),
                parent_span_id: row.1,
                name: row.2,
                start_ns: row.3,
                end_ns: row.4,
                status: enum_of(&row.5)?,
                attributes: parse_stored(&row.6)?,
            });
        }
        Ok(found)
    })
}

/// So many spans are looked at for one page. A page that finds nothing in them ends there, and its cursor goes on.
pub const MOST_LOOKED_AT: usize = 20_000;

/// One trace of the list, without its spans.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TraceSummary {
    pub trace_id: String,
    pub session_id: Option<String>,
    pub project_id: Option<String>,
    pub turn_index: Option<i64>,
    /// The name of the span that began first.
    pub name: String,
    pub spans: i64,
    pub errors: i64,
    /// From the first beginning to the last end.
    pub wall_ms: i64,
    /// When its last span was stored.
    pub ended_utc: String,
}

/// A page can hold fewer traces than were asked for, or none, while there are more.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TracePage {
    pub items: Vec<TraceSummary>,
    pub next_cursor: Option<String>,
}

/// The traces whose last span was stored last, first. Of one project, or of all. The cursor is the place of the last span that was looked at.
pub fn traces(
    ledger: &Ledger,
    project_id: Option<&str>,
    limit: u32,
    after: Option<&str>,
) -> Result<TracePage> {
    let limit = check_limit(limit)?;
    let before = after.map_or(Ok(i64::MAX), place_of)?;
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT rowid, trace_id FROM otel_spans WHERE rowid < ?1 ORDER BY rowid DESC",
        )?;
        let mut rows = statement.query([before])?;
        let (mut items, mut seen, mut looked_at, mut last) =
            (Vec::new(), HashSet::new(), 0, before);
        while let Some(row) = rows.next()? {
            let (place, trace_id): (i64, String) = (row.get(0)?, row.get(1)?);
            // A trace with a later span was on a page before this one.
            let found = if seen.insert(trace_id.clone()) {
                summary(connection, &trace_id, place)?.filter(|one| {
                    project_id.is_none_or(|project| one.project_id.as_deref() == Some(project))
                })
            } else {
                None
            };
            if looked_at == MOST_LOOKED_AT || (found.is_some() && items.len() == limit) {
                return Ok(TracePage {
                    items,
                    next_cursor: Some(last.to_string()),
                });
            }
            items.extend(found);
            looked_at += 1;
            last = place;
        }
        Ok(TracePage {
            items,
            next_cursor: None,
        })
    })
}

fn place_of(cursor: &str) -> Result<i64> {
    match cursor.parse() {
        Ok(place) if place > 0 && cursor.bytes().all(|sign| sign.is_ascii_digit()) => Ok(place),
        _ => Err(LedgerError::ContractRule {
            path: "/cursor".into(),
            message: "this cursor comes from no page of traces".into(),
        }),
    }
}

/// One trace, when the span at this place is its last one.
fn summary(connection: &Connection, trace_id: &str, place: i64) -> Result<Option<TraceSummary>> {
    let mut statement = connection.prepare_cached(
        "SELECT count(*), sum(status_code = 'ERROR'), (max(end_ns) - min(start_ns)) / 1000000, max(stored_at_ms), max(rowid),
                max(session_id), min(turn_index)
         FROM otel_spans WHERE trace_id = ?1",
    )?;
    let (newest, stored_at_ms, mut found) = statement.query_row([trace_id], |row| {
        let summary = TraceSummary {
            trace_id: trace_id.to_owned(),
            session_id: row.get(5)?,
            project_id: None,
            turn_index: row.get(6)?,
            name: String::new(),
            spans: row.get(0)?,
            errors: row.get(1)?,
            wall_ms: row.get(2)?,
            ended_utc: String::new(),
        };
        Ok((row.get::<_, i64>(4)?, row.get::<_, i64>(3)?, summary))
    })?;
    if newest != place {
        return Ok(None);
    }
    found.ended_utc = utc_text(stored_at_ms);
    found.name = connection
        .prepare_cached("SELECT name FROM otel_spans WHERE trace_id = ?1 ORDER BY start_ns, end_ns DESC LIMIT 1")?
        .query_row([trace_id], |row| row.get(0))?;
    if let Some(session_id) = &found.session_id {
        found.project_id = connection
            .prepare_cached("SELECT project_id FROM sessions WHERE session_id = ?1")?
            .query_row([session_id], |row| row.get(0))
            .optional()?
            .flatten();
    }
    Ok(Some(found))
}

/// Reads the events of one span, if it exists.
pub fn events_of(ledger: &Ledger, span_id: &str) -> Result<Option<Value>> {
    ledger.read(|connection| {
        let text: Option<String> = connection
            .query_row(
                "SELECT events_json FROM otel_spans WHERE span_id = ?1",
                [span_id],
                |row| row.get(0),
            )
            .optional()?;
        text.map(|t| parse_stored(&t)).transpose()
    })
}
