//! Diagnostics never hold a credential (plan §15, "Strict Privacy Sanitization"): the same names are refused, in every
//! usual spelling and at every depth, in the attributes and the events of a span and in the metadata of telemetry.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use harness_ledger::spans::{self, NewSpan, StatusCode};
use harness_ledger::telemetry::{self, EventKind, NewTelemetry};
use harness_ledger::{Ledger, LedgerError};
use serde_json::{Value, json};

fn span(attributes: Value, events: Value) -> NewSpan {
    NewSpan {
        span_id: None,
        trace_id: "trace-one".into(),
        parent_span_id: None,
        session_id: None,
        turn_index: None,
        name: "harness.llm.call".into(),
        start_ns: 1,
        end_ns: 2,
        status: StatusCode::Ok,
        attributes,
        events,
    }
}

fn event(metadata: Value) -> NewTelemetry {
    NewTelemetry {
        origin_id: "user".into(),
        session_hash: common::hash_of("session"),
        project_id: None,
        model_id: "model-one".into(),
        provider_id: "local".into(),
        kind: EventKind::TaskDone,
        failure_class: None,
        gap_signature: None,
        artifact_versions: json!({}),
        prompt_tokens: None,
        cached_tokens: None,
        completion_tokens: None,
        predicted_tokens: None,
        wall_ms: None,
        ttft_ms: None,
        decode_tps: None,
        metadata,
    }
}

/// Where each place refuses the value: the paths of a span's attributes, a span's events and telemetry metadata.
fn refused_at(ledger: &Ledger, value: &Value) -> Vec<Option<String>> {
    let in_events = json!([{ "name": "sent", "offset_ns": 1, "attributes": value }]);
    [
        spans::write(ledger, &span(value.clone(), json!([]))),
        spans::write(ledger, &span(json!({}), in_events)),
        telemetry::record(ledger, &event(value.clone())),
    ]
    .into_iter()
    .map(|result| match result {
        Ok(_) => None,
        Err(LedgerError::ContractRule { path, .. }) => Some(path),
        Err(other) => panic!("another refusal: {other}"),
    })
    .collect()
}

#[test]
fn a_credential_is_refused_in_every_spelling_at_every_depth_and_in_every_place() {
    let (_home, ledger) = common::fresh();
    let names = [
        "api_key",
        "API-Key",
        "apiKey",
        "APIKEY",
        "api key",
        "x-api-key",
        "openaiApiKey",
        "secret",
        "clientSecret",
        "Password",
        "db_password",
        "passwd",
        "passphrase",
        "Authorization",
        "proxy-authorization",
        "private_key",
        "privateKey",
        "aws-access-key",
        "Cookie",
        "credentials",
        "session_token",
        "accessToken",
        "token",
        "tokens",
    ];
    for name in names {
        for value in [
            json!({ name: "x" }),
            json!({ "http": { "headers": [{ name: "x" }] } }),
        ] {
            for (place, at) in ["/attributes/", "/events/", "/metadata/"]
                .iter()
                .zip(refused_at(&ledger, &value))
            {
                let at = at.unwrap_or_else(|| panic!("{name} is stored in {place}"));
                assert!(at.starts_with(place) && at.ends_with(name), "{name}: {at}");
            }
        }
    }
}

#[test]
fn counts_and_the_attributes_of_the_plan_are_no_credentials() {
    let (_home, ledger) = common::fresh();
    let plan = json!({
        "session_id": "sess-7", "origin_id": "user", "language_mix": "el/en", "hook_id": "hook-1", "duration_ms": 4,
        "mode": "keyword", "hits": 3, "top_score": 0.5, "profile_id": "tok-1", "predicted_tokens": 9,
        "method": "hf_json", "total_tokens": 100, "appended_tokens": null, "skill_catalog_tokens": 7,
        "prefix_sha256": common::hash_of("prefix"), "prompt_tokens": 10, "finish_reason": "stop", "tool_name": "read",
        "before_tokens": 9000, "tokenizer": "tok-1", "tokenizer_profile": "tok-1", "evidence_handle": "evidence://log-1", "has_tokens": true,
    });
    assert_eq!(refused_at(&ledger, &plan), [None, None, None]);
}

/// Unknown is null, never zero (contract `TelemetryEvent`), and it is read back as null.
#[test]
fn a_count_that_is_not_known_stays_unknown() {
    let (home, ledger) = common::fresh();
    telemetry::record(&ledger, &event(json!({}))).unwrap();
    let found = telemetry::query(&ledger, None, "2026-12-23T00:00:00Z", 10).unwrap();
    assert_eq!((found[0].completion_tokens, found[0].wall_ms), (None, None));
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let unknown: i64 = raw
        .query_row(
            "SELECT count(*) FROM telemetry_events WHERE prompt_tokens IS NULL AND cached_tokens IS NULL
               AND completion_tokens IS NULL AND wall_ms IS NULL",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(unknown, 1);
    let mut negative = event(json!({}));
    negative.prompt_tokens = Some(-1);
    assert!(telemetry::record(&ledger, &negative).is_err());
}
