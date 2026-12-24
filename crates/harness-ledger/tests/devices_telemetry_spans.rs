//! Paired devices (only token hashes are stored), telemetry and capability gaps, and local spans. Diagnostics
//! are the first thing shed on low disk; they never reach the memory index.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::fresh;
use common::hash_of as sha256_hex;
use harness_ledger::devices;
use harness_ledger::spans::{self, NewSpan, StatusCode};
use harness_ledger::telemetry::{self, EventKind, NewTelemetry};
use serde_json::json;

const TOKEN: &str = "τοκεν-μυστικό-123";

fn telemetry_event(kind: EventKind, gap: Option<&str>) -> NewTelemetry {
    NewTelemetry {
        origin_id: "user".into(),
        session_hash: sha256_hex("session-one"),
        project_id: Some("project-one".into()),
        model_id: "model-one".into(),
        provider_id: "provider-one".into(),
        kind,
        failure_class: None,
        gap_signature: gap.map(str::to_owned),
        artifact_versions: json!({ "skill": "1.2.0" }),
        prompt_tokens: Some(900),
        cached_tokens: Some(300),
        completion_tokens: Some(80),
        predicted_tokens: None,
        wall_ms: Some(1200),
        ttft_ms: Some(240),
        decode_tps: Some(42.5),
        metadata: json!({ "lang": "el" }),
    }
}

fn span(name: &str, trace: &str, start: i64, end: i64, attributes: serde_json::Value) -> NewSpan {
    NewSpan {
        span_id: None,
        trace_id: trace.into(),
        parent_span_id: None,
        session_id: Some("session-one".into()),
        turn_index: Some(1),
        name: name.into(),
        start_ns: start,
        end_ns: end,
        status: StatusCode::Ok,
        attributes,
        events: json!([]),
    }
}

/// A caller that has only the hash of a token finds the device by it. Neither a removed device nor an unknown hash is found.
#[test]
fn a_device_is_found_by_the_hash_until_it_is_revoked() {
    let (_home, ledger) = fresh();
    let hash = sha256_hex(TOKEN);
    assert!(devices::by_hash(&ledger, &hash).unwrap().is_none());
    devices::pair(&ledger, "device-one", "Τηλέφωνο", &hash).unwrap();
    let seen = devices::by_hash(&ledger, &hash).unwrap().unwrap();
    assert_eq!(seen.device_id, "device-one");
    assert!(
        devices::by_hash(&ledger, &sha256_hex("other"))
            .unwrap()
            .is_none()
    );
    devices::revoke(&ledger, "device-one").unwrap();
    assert!(devices::by_hash(&ledger, &hash).unwrap().is_none());
    assert_eq!(
        devices::revoke(&ledger, "device-one").unwrap_err().code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn a_device_is_paired_by_token_hash_and_the_token_is_never_stored() {
    let (home, ledger) = fresh();
    let hash = sha256_hex(TOKEN);
    let paired = devices::pair(&ledger, "device-one", "Τηλέφωνο", &hash).unwrap();
    assert_eq!(paired.token_sha256, hash);
    let seen = devices::verify(&ledger, TOKEN).unwrap();
    assert_eq!(seen.device_id, "device-one");
    assert!(seen.last_seen_utc.is_some());

    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let plain: i64 = connection
        .query_row(
            "SELECT count(*) FROM paired_devices WHERE token_sha256 = ?1 OR device_name = ?1",
            [TOKEN],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(plain, 0, "the plaintext token is not in the file");
}

#[test]
fn a_revoked_or_unknown_device_is_not_found_and_a_second_revoke_is_refused() {
    let (_home, ledger) = fresh();
    devices::pair(&ledger, "device-one", "Τηλέφωνο", &sha256_hex(TOKEN)).unwrap();
    devices::revoke(&ledger, "device-one").unwrap();
    assert_eq!(
        devices::verify(&ledger, TOKEN).unwrap_err().code(),
        "ERR_NOT_FOUND"
    );
    assert_eq!(
        devices::verify(&ledger, "unknown").unwrap_err().code(),
        "ERR_NOT_FOUND"
    );
    assert_eq!(
        devices::revoke(&ledger, "device-one").unwrap_err().code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn a_pairing_with_something_that_is_not_a_hash_or_a_repeated_token_is_refused() {
    let (_home, ledger) = fresh();
    assert_eq!(
        devices::pair(&ledger, "d1", "x", TOKEN).unwrap_err().code(),
        "ERR_CONTRACT_RULE"
    );
    devices::pair(&ledger, "d1", "x", &sha256_hex(TOKEN)).unwrap();
    assert_eq!(
        devices::pair(&ledger, "d2", "y", &sha256_hex(TOKEN))
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
}

#[test]
fn telemetry_is_recorded_with_a_hashed_session_and_queried_by_kind() {
    let (home, ledger) = fresh();
    let id = telemetry::record(&ledger, &telemetry_event(EventKind::TaskDone, None))
        .unwrap()
        .unwrap();
    telemetry::record(&ledger, &telemetry_event(EventKind::Retry, None)).unwrap();
    let done = telemetry::query(
        &ledger,
        Some(EventKind::TaskDone),
        "2026-12-23T00:00:00.000Z",
        10,
    )
    .unwrap();
    assert_eq!(done.len(), 1);
    assert_eq!(done[0].event_id, id);
    // Whoever reads them has to know whose work it was: a trial says nothing about the work of a person.
    assert_eq!(
        (done[0].origin_id.as_str(), done[0].project_id.as_deref()),
        ("user", Some("project-one"))
    );
    assert_eq!(done[0].session_hash, sha256_hex("session-one"));
    assert_eq!(
        (done[0].provider_id.as_str(), &done[0].metadata),
        ("provider-one", &json!({ "lang": "el" }))
    );
    assert_eq!(
        telemetry::query(&ledger, None, "2026-12-23T00:00:00.000Z", 10)
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        telemetry::metadata_of(&ledger, &id).unwrap(),
        Some(json!({ "lang": "el" }))
    );
    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let raw: i64 = connection
        .query_row(
            "SELECT count(*) FROM telemetry_events WHERE session_hash = 'session-one'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(raw, 0, "a raw session ID is never stored");
}

#[test]
fn a_session_that_is_not_a_hash_or_a_gap_without_a_signature_is_refused() {
    let (_home, ledger) = fresh();
    let mut raw = telemetry_event(EventKind::TaskDone, None);
    raw.session_hash = "session-one".into();
    assert_eq!(
        telemetry::record(&ledger, &raw).unwrap_err().code(),
        "ERR_CONTRACT_RULE"
    );
    let gap = telemetry_event(EventKind::CapabilityGap, None);
    assert_eq!(
        telemetry::record(&ledger, &gap).unwrap_err().code(),
        "ERR_CONTRACT_RULE"
    );
}

#[test]
fn capability_gaps_are_counted_by_signature_most_frequent_first() {
    let (_home, ledger) = fresh();
    for signature in ["pdf-table", "pdf-table", "ocr-greek", "pdf-table"] {
        telemetry::record(
            &ledger,
            &telemetry_event(EventKind::CapabilityGap, Some(signature)),
        )
        .unwrap();
    }
    let gaps = telemetry::gaps(&ledger, "2026-12-23T00:00:00.000Z").unwrap();
    assert_eq!(gaps[0].gap_signature, "pdf-table");
    assert_eq!(gaps[0].count, 3);
    assert_eq!(gaps[1].count, 1);
}

#[test]
fn a_bad_start_time_for_a_query_is_refused() {
    let (_home, ledger) = fresh();
    assert_eq!(
        telemetry::query(&ledger, None, "yesterday", 5)
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
}

#[test]
fn a_span_is_written_in_its_trace_in_start_order() {
    let (_home, ledger) = fresh();
    spans::write(
        &ledger,
        &span("harness.turn", "trace-one", 100, 900, json!({ "turn": 1 })),
    )
    .unwrap();
    spans::write(
        &ledger,
        &span("llm.call", "trace-one", 200, 800, json!({ "model": "m" })),
    )
    .unwrap();
    let trace = spans::trace(&ledger, "trace-one").unwrap();
    let names: Vec<&str> = trace.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, vec!["harness.turn", "harness.llm.call"]);
    assert!(spans::trace(&ledger, "other").unwrap().is_empty());
}

#[test]
fn a_span_with_an_unknown_name_an_inverted_time_or_a_credential_is_refused() {
    let (_home, ledger) = fresh();
    assert_eq!(
        spans::write(&ledger, &span("made.up", "t", 1, 2, json!({})))
            .unwrap_err()
            .code(),
        "ERR_SCHEMA_ENUM"
    );
    assert_eq!(
        spans::write(&ledger, &span("tool.exec", "t", 5, 2, json!({})))
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
    for key in ["api_key", "Authorization", "session_token", "password_hint"] {
        let refused =
            spans::write(&ledger, &span("llm.call", "t", 1, 2, json!({ key: "x" }))).unwrap_err();
        assert_eq!(refused.code(), "ERR_CONTRACT_RULE", "{key} is refused");
    }
    assert!(spans::trace(&ledger, "t").unwrap().is_empty());
}

#[test]
fn on_low_disk_telemetry_and_spans_are_shed_without_an_error() {
    let (_home, ledger) = fresh();
    ledger.set_min_free_bytes(u64::MAX);
    assert_eq!(
        telemetry::record(&ledger, &telemetry_event(EventKind::TaskDone, None)).unwrap(),
        None
    );
    assert_eq!(
        spans::write(&ledger, &span("harness.turn", "trace-low", 1, 2, json!({}))).unwrap(),
        None
    );
    ledger.set_min_free_bytes(0);
    assert!(
        spans::trace(&ledger, "trace-low").unwrap().is_empty(),
        "shed means nothing was kept"
    );
    assert!(
        telemetry::query(&ledger, None, "2026-12-23T00:00:00.000Z", 10)
            .unwrap()
            .is_empty()
    );
}
