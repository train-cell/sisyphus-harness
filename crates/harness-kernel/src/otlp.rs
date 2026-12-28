//! The spans of a run in the JSON form of OTLP (`ExportTraceServiceRequest`, plan §15, decision D72). Only what this file names can go:
//! every word in the body is one of its own, and from the record come only numbers, yes and no, and hashes. The rest is counted.

use harness_ledger::runs::RunRecord;
use harness_ledger::spans::{SpanRecord, StatusCode};
use harness_protocol::brand;
use harness_trust::redact::Redactor;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fmt::Write;

/// So many spans are in one request at most.
pub const MOST_SPANS: usize = 500;

/// The names of the contract `SpanName`.
const SPANS: [&str; 9] = [
    "harness.turn",
    "harness.hook.exec",
    "harness.memory.retrieve",
    "harness.tokenizer.count",
    "harness.context.append",
    "harness.llm.call",
    "harness.tool.exec",
    "harness.compaction",
    "harness.eval.trial",
];

/// What the value of an attribute may be.
enum Kind {
    Number,
    YesNo,
    /// One of these words. Another one is left out, whatever form it has.
    Word(&'static [&'static str]),
}

/// The attributes that may go, in the order of their names (`docs/guides/TRACES.md` says what each one is). The names of projects,
/// sessions, folders, providers, models, tools and hooks are not here, and neither is a digest: whoever guesses a text could prove it.
const ATTRIBUTES: [(&str, Kind); 42] = {
    use Kind::{Number, Word, YesNo};
    [
        ("after_tokens", Number),
        ("appended_tokens", Number),
        ("asked_model", YesNo),
        ("before_tokens", Number),
        ("cached_tokens", Number),
        ("completion_tokens", Number),
        ("compressed_bytes", Number),
        ("decision", Word(&["allow", "deny", "ask", "modify", "log"])),
        ("decode_tps", Number),
        ("drift_pct", Number),
        ("duration_ms", Number),
        ("exit_code", Number),
        (
            "finish_reason",
            Word(&[
                "stop",
                "length",
                "tool_calls",
                "function_call",
                "content_filter",
                "end_turn",
                "max_tokens",
                "stop_sequence",
                "tool_use",
                "pause_turn",
                "refusal",
                "model_context_window_exceeded",
                "other",
            ]),
        ),
        ("history_tokens", Number),
        ("hits", Number),
        ("hook_status", Word(&["ok", "timeout", "crash", "invalid"])),
        ("latency_ms", Number),
        ("lease_epoch", Number),
        ("lost_spans", Number),
        ("method", Word(&["hf_json", "calibrated", "bytes"])),
        ("mode", Word(&["keyword", "hybrid", "deep"])),
        (
            "origin_id",
            Word(&[
                "user",
                "cron_run",
                "eval_run",
                "evolve_trial",
                "growth_trial",
                "curator_job",
                "replay",
                "test",
            ]),
        ),
        ("outcome", Word(&["compacted", "rejected"])),
        ("output_bytes", Number),
        ("predicted_tokens", Number),
        ("prefix_changed", YesNo),
        ("prompt_tokens", Number),
        ("recall_verified", YesNo),
        ("sandboxed", YesNo),
        (
            "scope",
            Word(&[
                "read", "search", "edit", "write", "shell", "test", "code", "network", "browser",
                "memory", "session", "agent", "cron", "mcp", "gateway",
            ]),
        ),
        ("security", YesNo),
        ("skill_catalog_tokens", Number),
        ("summary_model_asked", YesNo),
        (
            "surface",
            Word(&["tui", "studio", "mobile", "whatsapp", "acp", "cron", "eval"]),
        ),
        ("system_tokens", Number),
        ("top_score", Number),
        ("total_tokens", Number),
        ("trigger", Word(&["window", "background", "asked"])),
        ("trigger_ratio", Number),
        ("ttft_ms", Number),
        ("turn_index", Number),
        ("verdict", Word(&["allow", "ask", "deny"])),
    ]
};

/// What would go, and what stays here.
#[derive(Debug, Default)]
pub struct Parcel {
    /// Each request as it goes over the wire, with the number of its spans.
    pub bodies: Vec<(String, usize)>,
    pub spans: usize,
    /// The names of the attributes that go.
    pub names: BTreeSet<&'static str>,
    pub left_out: LeftOut,
}

#[derive(Debug, Default)]
pub struct LeftOut {
    pub spans: usize,
    pub attributes: usize,
    pub events: usize,
}

fn hex(bytes: &[u8]) -> String {
    let mut text = String::new();
    for byte in bytes {
        // intentionally ignored: writing into a text cannot fail
        let _ = write!(text, "{byte:02x}");
    }
    text
}

/// The first bytes of the hash of one of our IDs, as hex. The IDs of OTLP have a fixed length, and ours have none.
fn id_of(id: &str, bytes: usize) -> String {
    hex(&Sha256::digest(id.as_bytes())[..bytes])
}

/// The value in the form of the proto. `None` when it may not go.
fn value_of(kind: &Kind, value: &Value, redactor: &Redactor) -> Option<Value> {
    let number = |text: String, form: Value| (redactor.text(&text) == text).then_some(form);
    match (kind, value) {
        (Kind::Number, Value::Number(found)) => match found.as_i64() {
            // A whole number of 64 bits is a text in the JSON of a proto.
            Some(whole) => number(whole.to_string(), json!({"intValue": whole.to_string()})),
            None if found.is_f64() => number(found.to_string(), json!({"doubleValue": found})),
            None => None,
        },
        (Kind::YesNo, Value::Bool(found)) => Some(json!({"boolValue": found})),
        (Kind::Word(known), Value::String(found)) => {
            let word = known.iter().find(|word| *word == found)?;
            Some(json!({"stringValue": word}))
        }
        _ => None,
    }
}

impl Parcel {
    /// Packs the spans of a run, in their order. `events` says how many events a span has: none of them goes, because a tool or a program
    /// of somebody else can name them.
    pub fn of(
        run: &RunRecord,
        begun_ms: i64,
        spans: &[(SpanRecord, usize)],
        redactor: &Redactor,
    ) -> Self {
        let mut parcel = Self::default();
        let trace_id = id_of(&run.run_id, 16);
        let mut packed = Vec::new();
        for (span, events) in spans {
            let found = span.attributes.as_object();
            // What nobody measured is `null`. It says nothing, so it is neither sent nor counted.
            let told = found
                .into_iter()
                .flatten()
                .filter(|(_, value)| !value.is_null());
            let Some(name) = SPANS.iter().find(|name| **name == span.name) else {
                parcel.left_out.spans += 1;
                parcel.left_out.attributes += told.count();
                parcel.left_out.events += events;
                continue;
            };
            let (mut attributes, mut dropped) = (Vec::new(), 0_usize);
            for (key, value) in told {
                let known = ATTRIBUTES.iter().find(|(name, _)| name == key);
                let form =
                    known.and_then(|(name, kind)| Some((*name, value_of(kind, value, redactor)?)));
                let Some((name, form)) = form else {
                    dropped += 1;
                    continue;
                };
                parcel.names.insert(name);
                attributes.push(json!({"key": name, "value": form}));
            }
            parcel.left_out.attributes += dropped;
            parcel.left_out.events += events;
            let at = |ns: i64| {
                begun_ms
                    .saturating_mul(1_000_000)
                    .saturating_add(ns)
                    .to_string()
            };
            let mut form = Map::new();
            form.insert("traceId".into(), json!(trace_id));
            form.insert("spanId".into(), json!(id_of(&span.span_id, 8)));
            if let Some(parent) = &span.parent_span_id {
                form.insert("parentSpanId".into(), json!(id_of(parent, 8)));
            }
            form.insert("name".into(), json!(name));
            // Everything happens inside of this program: SPAN_KIND_INTERNAL.
            form.insert("kind".into(), json!(1));
            form.insert("startTimeUnixNano".into(), json!(at(span.start_ns)));
            form.insert("endTimeUnixNano".into(), json!(at(span.end_ns)));
            form.insert("attributes".into(), json!(attributes));
            form.insert("droppedAttributesCount".into(), json!(dropped));
            form.insert("droppedEventsCount".into(), json!(events));
            let status = match span.status {
                StatusCode::Unset => 0,
                StatusCode::Ok => 1,
                StatusCode::Error => 2,
            };
            form.insert("status".into(), json!({"code": status}));
            packed.push(Value::Object(form));
        }
        parcel.spans = packed.len();
        let whole = packed.chunks(MOST_SPANS);
        parcel.bodies = whole.map(|some| (body(some), some.len())).collect();
        parcel
    }

    /// The digest of the address, with the name of its key, and of every body. The owner says yes to it, so what goes is what was shown.
    pub fn sha256(&self, place: &str) -> String {
        let mut digest = Sha256::new();
        digest.update(place.as_bytes());
        for (body, _) in &self.bodies {
            digest.update(b"\n");
            digest.update(body.as_bytes());
        }
        hex(&digest.finalize())
    }
}

fn body(spans: &[Value]) -> String {
    let name = brand::COMMAND;
    json!({"resourceSpans": [{
        "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": name}}]},
        "scopeSpans": [{"scope": {"name": name, "version": env!("CARGO_PKG_VERSION")}, "spans": spans}],
    }]})
    .to_string()
}

/// How many spans of a request the collector did not take, as its answer says. `None` when the answer is none of OTLP. Its words are not
/// read any further: they are the text of somebody else.
pub fn rejected(answer: &[u8]) -> Option<usize> {
    if answer.iter().all(u8::is_ascii_whitespace) {
        return Some(0);
    }
    let answer: Value = serde_json::from_slice(answer).ok()?;
    let part = match answer.as_object()?.get("partialSuccess") {
        None | Some(Value::Null) => return Some(0),
        Some(part) => part.as_object()?,
    };
    match part.get("rejectedSpans") {
        None | Some(Value::Null) => Some(0),
        // The proto writes this number as a text, and some collectors write a number.
        Some(Value::String(text)) => text.parse().ok(),
        Some(number) => usize::try_from(number.as_u64()?).ok(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_names_are_in_order_and_there_once() {
        let names: Vec<&str> = ATTRIBUTES.iter().map(|(name, _)| *name).collect();
        assert!(names.is_sorted_by(|one, next| one < next), "{names:?}");
    }

    #[test]
    fn the_names_of_the_spans_and_the_words_of_the_contracts_are_all_there() {
        use harness_protocol::contracts_generated as contracts;
        let of = |text: &str, name: &str| -> Vec<String> {
            let schema: Value = serde_json::from_str(text).unwrap_or_default();
            let words = schema["$defs"][name]["enum"].as_array().cloned();
            let words = words.unwrap_or_default();
            words
                .iter()
                .filter_map(|word| word.as_str().map(str::to_owned))
                .collect()
        };
        let (telemetry, run) = (
            contracts::telemetry_generated::SCHEMA_TEXT,
            contracts::run_generated::SCHEMA_TEXT,
        );
        let hook = contracts::hook_generated::SCHEMA_TEXT;
        assert_eq!(of(telemetry, "SpanName"), SPANS);
        for (name, words) in [
            ("origin_id", of(telemetry, "OriginId")),
            ("surface", of(run, "Surface")),
            ("scope", of(run, "ToolClass")),
            ("hook_status", of(hook, "HookStatus")),
            ("decision", of(hook, "HookAction")),
        ] {
            let known = ATTRIBUTES.iter().find(|(known, _)| *known == name);
            let Some((_, Kind::Word(known))) = known else {
                unreachable!("{name} has words")
            };
            assert_eq!(words, *known, "{name}");
        }
    }
}
