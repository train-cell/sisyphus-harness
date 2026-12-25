//! What the observer and the learning write into the telemetry: tasks that went wrong, and what a person has taught.

use harness_ledger::Ledger;
use harness_ledger::telemetry::{self, EventKind, NewTelemetry};
use serde_json::{Value, json};

/// The case of `failure("wrong_tool", ...)` with the facts below, as `python/harness_evolve/observe/cases.py` names it.
pub const WRONG_TOOL: &str = "case-b44d5052400695115d0476b7bfd85cb7";

/// An event about work with the model of that case, in the conversation `talk`.
pub fn event(
    kind: EventKind,
    failure_class: Option<&str>,
    talk: &str,
    facts: Value,
) -> NewTelemetry {
    NewTelemetry {
        origin_id: "user".into(),
        session_hash: super::hash_of(talk),
        project_id: None,
        model_id: "local/μικρό".into(),
        provider_id: "local".into(),
        kind,
        failure_class: failure_class.map(str::to_owned),
        gap_signature: None,
        artifact_versions: json!({}),
        prompt_tokens: None,
        cached_tokens: None,
        completion_tokens: None,
        predicted_tokens: None,
        wall_ms: None,
        ttft_ms: None,
        decode_tps: None,
        metadata: facts,
    }
}

/// What the observer writes down about one task.
pub fn facts(seq: i64, request: &str) -> Value {
    json!({
        "form": 1, "task_id": format!("run-seen-{seq}"), "run_id": format!("run-seen-{seq}"), "seq": seq, "request_of": request,
        "ended_utc": "2027-01-01T00:00:00.000Z", "project_type": null, "language": null, "at": null,
    })
}

pub fn keep(ledger: &Ledger, event: &NewTelemetry) {
    telemetry::record(ledger, event).unwrap().unwrap();
}

/// Two tasks that have nothing to do with each other have failed for one cause. The answer is the name of their case.
pub fn failed_twice(ledger: &Ledger) -> &'static str {
    for (seq, talk) in [(1, "first talk"), (2, "second talk")] {
        let facts = facts(seq, &format!("request {seq}"));
        let failed = event(EventKind::TaskFail, Some("wrong_tool"), talk, facts);
        keep(ledger, &failed);
    }
    WRONG_TOOL
}

/// A person has corrected something in the project `shop`, and the learning has written it into this part. The answer is the case of the
/// lesson, as `python/harness_evolve/propose/learned.py` names it.
pub fn taught(ledger: &Ledger, artifact_id: &str) -> String {
    let test_id = "lesson-0123456789abcdef";
    let facts = json!({"way": "correction", "test_id": test_id});
    let mut lesson = event(EventKind::UserCorrection, Some("proposed"), "a talk", facts);
    lesson.artifact_versions = json!({artifact_id: "0.0.1"});
    lesson.project_id = Some("shop".into());
    keep(ledger, &lesson);
    let place = super::hash_of(&format!("{artifact_id}\nshop"));
    format!("{test_id}-{}", &place[..12])
}
