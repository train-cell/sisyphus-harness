//! A value inside the size limit may not keep the kernel busy: the work grows with the size of the value.
//!
//! The limits are wide, because the machine may be loaded. The slow forms took from 14 seconds to minutes.

use harness_protocol::validate;
use serde_json::{Map, Value, json};
use std::time::{Duration, Instant};

const LIMIT: Duration = Duration::from_secs(10);

fn seconds_for(name: &str, value: &Value) -> Duration {
    let start = Instant::now();
    assert_eq!(validate(name, value), Ok(()));
    start.elapsed()
}

#[test]
fn a_long_key_is_not_copied_for_every_item_below_it() {
    let mut params = Map::new();
    params.insert("k".repeat(4_000_000), Value::from(vec![0; 400_000]));
    let value = json!({"jsonrpc": "2.0", "method": "run.event", "params": params});
    let taken = seconds_for("RpcNotification", &value);
    assert!(taken < LIMIT, "took {taken:?}");
}

#[test]
fn a_pattern_is_compiled_once_for_all_entries() {
    let versions: Map<String, Value> = (0..40_000)
        .map(|index| (format!("skill.{index}"), Value::from("1.0.0")))
        .collect();
    let value = json!({
        "event_id": "e1", "ts_utc": "2026-01-01T00:00:00Z", "lineage": {"origin_id": "user"},
        "session_hash": "0".repeat(64), "model_id": "m", "provider_id": "p", "event_kind": "retry",
        "artifact_versions": versions, "prompt_tokens": 0, "cached_tokens": 0,
        "completion_tokens": 0, "wall_ms": 0, "metadata": {}
    });
    let taken = seconds_for("TelemetryEvent", &value);
    assert!(taken < LIMIT, "took {taken:?}");
}
