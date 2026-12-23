//! Local OpenTelemetry-style spans, for the live trace explorer. Attributes are sanitized: a key that looks
//! like a credential is refused, and on low disk spans are shed first (plan §15, Appendix A "Local Spans").

use crate::codec::{canonical, enum_of, parse_stored, text_of};
use crate::error::{LedgerError, Result};
use crate::fault;
use crate::ledger::Ledger;
use rusqlite::Transaction;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The span names that the plan defines.
pub const NAMES: [&str; 8] = [
    "harness.turn",
    "context.append",
    "tokenizer.count",
    "hook.exec",
    "llm.call",
    "tool.exec",
    "compaction",
    "eval.trial",
];

/// Attribute keys that must never be stored, in any spelling.
const SECRET_KEYS: [&str; 4] = ["api_key", "secret", "password", "authorization"];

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
    /// The name, one of `NAMES`.
    pub name: String,
    /// Start, in nanoseconds.
    pub start_ns: i64,
    /// End, in nanoseconds.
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
    ledger.write(|tx| write_in(ledger, tx, span))
}

pub fn write_in(ledger: &Ledger, tx: &Transaction<'_>, span: &NewSpan) -> Result<Option<String>> {
    if !NAMES.contains(&span.name.as_str()) {
        return Err(LedgerError::ContractRule {
            path: "/name".into(),
            message: "the span name is one the plan defines".into(),
        });
    }
    if span.end_ns < span.start_ns {
        return Err(LedgerError::ContractRule {
            path: "/end_ns".into(),
            message: "a span ends after it starts".into(),
        });
    }
    for (part, value) in [("attributes", &span.attributes), ("events", &span.events)] {
        if let Some(key) = secret_key(value) {
            return Err(LedgerError::ContractRule {
                path: format!("/{part}/{key}"),
                message: "credential-like attributes are never stored".into(),
            });
        }
    }
    let id = span
        .span_id
        .clone()
        .unwrap_or_else(|| ledger.new_id("span"));
    tx.execute(
        "INSERT INTO otel_spans (span_id, trace_id, parent_span_id, session_id, turn_index, name, start_ns,
             end_ns, status_code, attributes_json, events_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            id,
            span.trace_id,
            span.parent_span_id,
            span.session_id,
            span.turn_index,
            span.name,
            span.start_ns,
            span.end_ns,
            text_of(&span.status)?,
            canonical(&span.attributes),
            canonical(&span.events)
        ],
    )?;

    Ok(Some(id))
}

/// Seconds a span keeps its detail: 30 days. An older span becomes a daily total (decision D12).
pub const DETAIL_SECONDS: i64 = 30 * 24 * 60 * 60;

const NANOS_PER_MILLI: i64 = 1_000_000;

/// What one roll-up moved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RollUpReport {
    /// Spans deleted from the detail table.
    pub spans_moved: usize,
    /// Daily total rows written or added to: one per UTC day, name and status that had a moved span.
    pub day_rows_written: usize,
}

/// Moves every span that ended more than `seconds` ago into the daily totals, and deletes it, in one transaction.
///
/// Each span adds to its UTC day, name and status: its count, its duration in whole milliseconds (rounded down),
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
    let cutoff_ns = cutoff_ms.saturating_mul(NANOS_PER_MILLI);
    let day_rows_written = tx.execute(
        "INSERT INTO otel_span_days (day, name, status_code, spans, total_ms, max_ms)
         SELECT strftime('%Y-%m-%d', end_ns / 1000000000, 'unixepoch'), name, status_code,
                COUNT(*), SUM((end_ns - start_ns) / 1000000), MAX((end_ns - start_ns) / 1000000)
         FROM otel_spans
         WHERE end_ns < ?1
         GROUP BY 1, 2, 3
         ON CONFLICT (day, name, status_code) DO UPDATE SET
           spans = otel_span_days.spans + excluded.spans,
           total_ms = otel_span_days.total_ms + excluded.total_ms,
           max_ms = MAX(otel_span_days.max_ms, excluded.max_ms)",
        params![cutoff_ns],
    )?;
    fault::point("ledger.spans.before_delete");
    let spans_moved = tx.execute(
        "DELETE FROM otel_spans WHERE end_ns < ?1",
        params![cutoff_ns],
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

/// The first key that looks like a credential, in any letter case and at any depth.
fn secret_key(value: &Value) -> Option<String> {
    match value {
        Value::Object(members) => members.iter().find_map(|(key, member)| {
            if names_a_credential(key, member) {
                Some(key.clone())
            } else {
                secret_key(member)
            }
        }),
        Value::Array(items) => items.iter().find_map(secret_key),
        _ => None,
    }
}

/// A name with `token` in it is a credential unless its value is a count (`prompt_tokens`, plan §15) or it names a
/// tokenizer. The other words are always a credential.
fn names_a_credential(key: &str, value: &Value) -> bool {
    let lower = key.to_lowercase();
    let token = lower.replace("tokenizer", "").contains("token");
    SECRET_KEYS.iter().any(|secret| lower.contains(secret))
        || (token && !value.is_number() && !value.is_null())
}
