//! What the observer and the learning tell the kernel (`ledger.record_telemetry`): tasks that went wrong, and what a person has taught.

use serde_json::{Value, json};

/// The case of two tasks that have failed as `failed` says it, named by `python/harness_evolve/observe/cases.py`.
pub const WRONG_TOOL: &str = "case-b44d5052400695115d0476b7bfd85cb7";

fn event(name: &str, kind: &str, failure_class: &str, parts: Value, facts: Value) -> Value {
    json!({
        "command_id": name, "origin_id": "user", "session_hash": super::evolving::sha256(name.as_bytes()), "project_id": null,
        "model_id": "local/μικρό", "provider_id": "local", "kind": kind, "failure_class": failure_class, "gap_signature": null,
        "artifact_versions": parts, "prompt_tokens": null, "cached_tokens": null, "completion_tokens": null, "predicted_tokens": null,
        "wall_ms": null, "ttft_ms": null, "decode_tps": null, "metadata": facts,
    })
}

/// A task of real work that has failed, with a request and a conversation of its own.
pub fn failed(seq: i64) -> Value {
    let facts = json!({
        "form": 1, "task_id": format!("run-seen-{seq}"), "run_id": format!("run-seen-{seq}"), "seq": seq,
        "request_of": format!("request-{seq}"), "ended_utc": "2026-12-01T00:00:00.000Z", "project_type": null, "language": null,
    });
    event(
        &format!("saw-{seq}"),
        "task_fail",
        "wrong_tool",
        json!({}),
        facts,
    )
}

/// A person has corrected something in the project `shop`, and the learning has written it into this part. The answer is the case of the
/// lesson, as `python/harness_evolve/propose/learned.py` names it, and the event.
pub fn taught(lesson: &str, artifact: &str) -> (String, Value) {
    let digest =
        |text: &str, letters: usize| super::evolving::sha256(text.as_bytes())[..letters].to_owned();
    let test_id = format!("lesson-{}", digest(lesson, 16));
    let facts = json!({"way": "correction", "test_id": test_id});
    let parts = json!({artifact: "0.0.1"});
    let mut said = event(
        &format!("heard-{lesson}"),
        "user_correction",
        "proposed",
        parts,
        facts,
    );
    said["project_id"] = json!("shop");
    let place = digest(&format!("{artifact}\nshop"), 12);
    (format!("{test_id}-{place}"), said)
}
