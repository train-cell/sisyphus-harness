//! Telemetry and capability gaps. These rows are diagnostics: they never enter the memory index, and on low
//! disk they are the first thing shed (plan Appendix A "Telemetry" and Appendix A "Storage limits").

use crate::clock::utc_input;
use crate::codec::{canonical, check_contract, enum_of, is_sha256_hex, parse_stored, text_of};
use crate::credentials;
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use rusqlite::Transaction;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The kinds of telemetry event that the plan lists.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    /// A task finished.
    TaskDone,
    /// A task failed.
    TaskFail,
    /// The user corrected the harness.
    UserCorrection,
    /// A retry.
    Retry,
    /// A compaction.
    Compaction,
    /// A tool failed.
    ToolError,
    /// A capability was missing.
    CapabilityGap,
    /// The tokenizer count drifted.
    TokenizerDrift,
    /// The cost jumped.
    CostSpike,
}

/// A telemetry event to record. The session is given as a hash, never as its raw ID.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewTelemetry {
    /// The origin.
    pub origin_id: String,
    /// The session, hashed.
    pub session_hash: String,
    /// The project, if any.
    pub project_id: Option<String>,
    /// The model.
    pub model_id: String,
    /// The provider.
    pub provider_id: String,
    /// The kind.
    pub kind: EventKind,
    /// The failure class, if any.
    pub failure_class: Option<String>,
    /// The signature of a capability gap, if this is one.
    pub gap_signature: Option<String>,
    /// The versions of the artifacts in use.
    pub artifact_versions: Value,
    /// Prompt tokens. `None` is unknown, never zero, here and in the next three counts.
    pub prompt_tokens: Option<i64>,
    /// Cached tokens.
    pub cached_tokens: Option<i64>,
    /// Completion tokens.
    pub completion_tokens: Option<i64>,
    /// Predicted tokens, if the model had one.
    pub predicted_tokens: Option<i64>,
    /// Wall time in milliseconds.
    pub wall_ms: Option<i64>,
    /// Time to first token, if measured.
    pub ttft_ms: Option<i64>,
    /// Decode speed, if measured.
    pub decode_tps: Option<f64>,
    /// Extra sanitized data.
    pub metadata: Value,
}

/// One stored telemetry event.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TelemetryRecord {
    /// The event.
    pub event_id: String,
    /// When it happened.
    pub ts_utc: String,
    /// Where it came from. What a trial or a test has caused says nothing about the work of a person.
    pub origin_id: String,
    /// The session, hashed.
    pub session_hash: String,
    /// The project, if any.
    pub project_id: Option<String>,
    /// The model.
    pub model_id: String,
    /// The kind.
    pub kind: EventKind,
    /// The failure class.
    pub failure_class: Option<String>,
    /// The gap signature.
    pub gap_signature: Option<String>,
    /// Completion tokens, if they are known.
    pub completion_tokens: Option<i64>,
    /// Wall time, if it is known.
    pub wall_ms: Option<i64>,
    /// The provider.
    pub provider_id: String,
    /// What else was recorded with it.
    pub metadata: Value,
}

/// How often a capability gap was seen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GapCount {
    /// The signature.
    pub gap_signature: String,
    /// How many events had it.
    pub count: i64,
}

/// Records one event. Returns `None` when the disk is low, and the event is shed without an error.
pub fn record(ledger: &Ledger, input: &NewTelemetry) -> Result<Option<String>> {
    // Diagnostics are shed on low disk, before the write that would be refused (decision 0002, "Low disk").
    if ledger.disk_is_low()? {
        return Ok(None);
    }
    ledger.write_with(Space::Diagnostic, |tx| record_in(ledger, tx, input))
}

pub fn record_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    input: &NewTelemetry,
) -> Result<Option<String>> {
    if !is_sha256_hex(&input.session_hash) {
        return Err(LedgerError::ContractRule {
            path: "/session_hash".into(),
            message: "the session is recorded as a hash, not as its ID".into(),
        });
    }
    if input.kind == EventKind::CapabilityGap && input.gap_signature.is_none() {
        return Err(LedgerError::ContractRule {
            path: "/gap_signature".into(),
            message: "a capability gap names its signature".into(),
        });
    }
    credentials::refuse("/metadata", &input.metadata)?;
    let now = ledger.now();
    let id = ledger.new_id("telemetry");
    check_contract(
        "TelemetryEvent",
        &serde_json::json!({
            "event_id": id, "ts_utc": now, "lineage": { "origin_id": input.origin_id },
            "session_hash": input.session_hash, "project_id": input.project_id, "model_id": input.model_id,
            "provider_id": input.provider_id, "event_kind": input.kind, "failure_class": input.failure_class,
            "gap_signature": input.gap_signature, "artifact_versions": input.artifact_versions,
            "prompt_tokens": input.prompt_tokens, "cached_tokens": input.cached_tokens,
            "completion_tokens": input.completion_tokens, "predicted_tokens": input.predicted_tokens,
            "wall_ms": input.wall_ms, "ttft_ms": input.ttft_ms, "decode_tps": input.decode_tps,
            "metadata": input.metadata,
        }),
    )?;
    tx.execute(
        "INSERT INTO telemetry_events (event_id, ts_utc, origin_id, session_hash, project_id, model_id,
             provider_id, event_kind, failure_class, gap_signature, artifact_versions_json, prompt_tokens,
             cached_tokens, completion_tokens, predicted_tokens, wall_ms, ttft_ms, decode_tps, metadata_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
        params![
            id,
            now,
            input.origin_id,
            input.session_hash,
            input.project_id,
            input.model_id,
            input.provider_id,
            text_of(&input.kind)?,
            input.failure_class,
            input.gap_signature,
            canonical(&input.artifact_versions),
            input.prompt_tokens,
            input.cached_tokens,
            input.completion_tokens,
            input.predicted_tokens,
            input.wall_ms,
            input.ttft_ms,
            input.decode_tps,
            canonical(&input.metadata)
        ],
    )?;

    Ok(Some(id))
}

/// Events of one kind since a UTC time, newest first.
pub fn query(
    ledger: &Ledger,
    kind: Option<EventKind>,
    since_utc: &str,
    limit: u32,
) -> Result<Vec<TelemetryRecord>> {
    let since_utc = utc_input("/since_utc", since_utc)?;
    let kind_text = kind.map(|k| text_of(&k)).transpose()?;
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT event_id, ts_utc, model_id, event_kind, failure_class, gap_signature, completion_tokens, wall_ms,
                    origin_id, session_hash, project_id, provider_id, metadata_json
             FROM telemetry_events WHERE ts_utc >= ?1 AND (?2 IS NULL OR event_kind = ?2)
             ORDER BY ts_utc DESC, event_id LIMIT ?3",
        )?;
        let rows = statement.query_map(params![since_utc, kind_text, i64::from(limit)], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<i64>>(6)?,
                row.get::<_, Option<i64>>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, Option<String>>(10)?,
                row.get::<_, String>(11)?,
                row.get::<_, String>(12)?,
            ))
        })?;
        let mut found = Vec::new();
        for row in rows {
            let row = row?;
            found.push(TelemetryRecord {
                event_id: row.0,
                ts_utc: row.1,
                origin_id: row.8,
                session_hash: row.9,
                project_id: row.10,
                model_id: row.2,
                kind: enum_of(&row.3)?,
                failure_class: row.4,
                gap_signature: row.5,
                completion_tokens: row.6,
                wall_ms: row.7,
                provider_id: row.11,
                metadata: parse_stored(&row.12)?,
            });
        }
        Ok(found)
    })
}

/// Capability gaps since a UTC time, most frequent first.
pub fn gaps(ledger: &Ledger, since_utc: &str) -> Result<Vec<GapCount>> {
    let since_utc = utc_input("/since_utc", since_utc)?;
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT gap_signature, count(*) FROM telemetry_events
             WHERE event_kind = 'capability_gap' AND ts_utc >= ?1 AND gap_signature IS NOT NULL
             GROUP BY gap_signature ORDER BY count(*) DESC, gap_signature",
        )?;
        let rows = statement.query_map([since_utc], |row| {
            Ok(GapCount {
                gap_signature: row.get(0)?,
                count: row.get(1)?,
            })
        })?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(LedgerError::from)
    })
}

/// Reads the stored metadata of one event, for checks in tests and for the inspector.
pub fn metadata_of(ledger: &Ledger, event_id: &str) -> Result<Option<Value>> {
    ledger.read(|connection| {
        let text: Option<String> = connection
            .query_row(
                "SELECT metadata_json FROM telemetry_events WHERE event_id = ?1",
                [event_id],
                |row| row.get(0),
            )
            .optional()?;
        text.map(|t| parse_stored(&t)).transpose()
    })
}
