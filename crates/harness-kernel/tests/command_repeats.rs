//! The command log of the writes (point 1; decision 0002, "Repeats"). A write with a `command_id` answers the first
//! time, and a repeat of the same command (same ID, method and content) changes nothing and answers the first
//! answer, also after a restart. The same ID with other content is `ERR_COMMAND_CONFLICT`, and a refused first call
//! keeps no command, so the next call with that ID runs. Every write of the table whose repeat rule is the command
//! ID is called here, twice, then with other content under its ID.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use serde_json::{Value, json};

const DIGEST: &str = "ab";

/// The request with a command ID.
fn with_command(request: &Value, command_id: &str) -> Value {
    let mut request = request.clone();
    request["command_id"] = json!(command_id);
    request
}

fn system(home: &Home) -> Client {
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    system
}

/// The result of a call that must succeed.
fn result_of(reply: &Value, what: &str) -> Value {
    reply
        .get("result")
        .cloned()
        .unwrap_or_else(|| panic!("{what} answers: {reply}"))
}

/// The line that answers a call, as it came over the socket. Every call here has the same request ID.
fn line_of(client: &mut Client, method: &str, params: &Value) -> String {
    client.send_raw(
        &json!({"jsonrpc": "2.0", "id": "req-same", "method": method, "params": params})
            .to_string(),
    );
    client.read_raw().expect("an answer")
}

/// One same-key write: its method, the request, and a request with other content under the same key.
struct Case {
    method: &'static str,
    first: Value,
    other: Value,
}

fn experiment(hypothesis: &str) -> Value {
    json!({"experiment_id": "exp-1", "hypothesis": hypothesis, "primary_outcome": "pass", "margin": 0.05,
        "max_attempts": 3, "stopping_rule": "fixed", "scorer_sha256": DIGEST.repeat(32),
        "registered_utc": "2026-12-23T10:00:00.000Z", "verdict": null})
}

fn run(purpose: &str) -> Value {
    json!({"arena_run_id": "arun-1", "experiment_id": "exp-1", "purpose": purpose, "arm": "candidate",
        "model_id": "model-a", "suite_id": "suite-1", "suite_sha256": DIGEST.repeat(32),
        "started_utc": "2026-12-23T10:01:00.000Z", "settings": {"temperature": 0},
        "cache_state": "unknown", "attempts": []})
}

fn result(cost: f64) -> Value {
    json!({"arena_run_id": "arun-1", "result": {"task_id": "task-1", "repetition": 1, "attempt": 1, "outcome": "solved", "isolation": "none",
        "turns": null, "tool_errors": null, "wall_ms": null, "evidence_sha256": DIGEST.repeat(32),
        "usage": {"cost_usd": cost, "input_uncached_tokens": null, "input_cached_tokens": null,
            "output_tokens": null}}})
}

fn execution(text: &str) -> Value {
    json!({"job_id": "job-nightly", "scheduled_utc": "2026-12-23T02:00:00.000Z",
        "status": "running", "at_utc": "2026-12-23T02:00:05.000Z", "next_run_utc": null,
        "summary": {"text": text}})
}

fn snapshot(model: &str) -> Value {
    json!({"session_id": "sess-7", "turn_index": 1, "parent_snapshot_id": null, "project_id": "proj-alpha",
        "git_branch": null, "git_head_sha": null, "model_id": model, "tokenizer_profile_id": "tok-1",
        "context_budget": {"max_tokens": 8192}, "messages_manifest": {"count": 2}, "hooks_executed": [],
        "compaction_diff": null, "pinned_state": {}})
}

fn handoff(summary: &str) -> Value {
    json!({"project_id": "proj-alpha", "repo_root": "/repo", "git_branch": null, "session_id": "sess-7",
        "compaction_epoch": 1, "active_contract": null, "open_acs": null, "pinned_state": {},
        "summary_md": summary})
}

fn outbox(text: &str) -> Value {
    json!({"target": "telegram", "key": "msg-1", "payload": {"text": text},
        "next_retry_utc": "2026-12-23T11:00:00.000Z"})
}

fn idea(summary: &str) -> Value {
    json!({"source_url": "https://example.test/idea", "source_version": null, "license": "MIT",
        "summary": summary})
}

/// The prerequisites: the session the snapshot and handoff belong to, the cron job that records the executions, and
/// the experiment whose runs are recorded.
fn prepare(system: &mut Client) {
    let created = system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default",
            "project_id": "proj-alpha"}),
    );
    result_of(&created, "session");
    let job = system.call(
        "cron.register",
        json!({"job_id": "job-nightly", "name": "backup",
            "trigger": {"kind": "cron_expression", "expression": "0 2 * * *"},
            "timezone": "Europe/Athens", "origin_kind": "human", "blueprint_sha256": DIGEST.repeat(32),
            "delivery_channel": null, "quiet_hours": null, "missed_run_policy": "skip", "permissions": [],
            "next_run_utc": "2026-12-23T02:00:00.000Z"}),
    );
    result_of(&job, "cron job");
}

fn cases() -> Vec<Case> {
    vec![
        Case {
            method: "arena.register_experiment",
            first: experiment("the assistant answers correctly"),
            other: experiment("a different hypothesis"),
        },
        Case {
            method: "arena.record_run",
            first: run("candidate"),
            other: run("baseline"),
        },
        Case {
            method: "arena.record_result",
            first: result(0.5),
            other: result(0.75),
        },
        Case {
            method: "cron.record_execution",
            first: execution("the first text"),
            other: execution("another text"),
        },
        Case {
            method: "ideas.add",
            first: idea("the first summary"),
            other: idea("another summary"),
        },
        Case {
            method: "ledger.save_turn_snapshot",
            first: snapshot("model-a"),
            other: snapshot("model-b"),
        },
        Case {
            method: "ledger.save_handoff",
            first: handoff("the first handoff"),
            other: handoff("another handoff"),
        },
        Case {
            method: "ledger.outbox_enqueue",
            first: outbox("first"),
            other: outbox("second"),
        },
    ]
}

#[test]
fn a_repeat_with_a_command_id_answers_the_first_time_and_other_content_is_a_conflict() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    prepare(&mut system);
    for (index, case) in cases().into_iter().enumerate() {
        let command = format!("cmd-case-{index}");
        let request = with_command(&case.first, &command);
        let first = line_of(&mut system, case.method, &request);
        assert!(first.contains("\"result\":"), "{}: {first}", case.method);
        let again = line_of(&mut system, case.method, &request);
        assert_eq!(
            again, first,
            "{}: a repeat answers the first time, byte for byte",
            case.method
        );
        let other = system.call(case.method, with_command(&case.other, &command));
        assert_eq!(
            other["error"]["data"]["code"],
            json!("ERR_COMMAND_CONFLICT"),
            "{}: other content under the same command: {other}",
            case.method
        );
    }
}

#[test]
fn a_repeat_of_a_recorded_arena_result_changes_no_count() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    prepare(&mut system);
    result_of(
        &system.call("arena.register_experiment", experiment("h")),
        "register",
    );
    result_of(&system.call("arena.record_run", run("candidate")), "run");
    let recorded = with_command(&result(0.5), "cmd-result-1");
    result_of(
        &system.call("arena.record_result", recorded.clone()),
        "result",
    );
    let before = result_of(
        &system.call("arena.report", json!({"experiment_id": "exp-1"})),
        "report",
    );
    let repeat = system.call("arena.record_result", recorded);
    assert!(
        repeat.get("result").is_some(),
        "the repeat answers: {repeat}"
    );
    let after = result_of(
        &system.call("arena.report", json!({"experiment_id": "exp-1"})),
        "report",
    );
    assert_eq!(before, after, "the repeat counted nothing new");
}

#[test]
fn a_command_answer_survives_a_restart() {
    let home = Home::new();
    let mut kernel = start(&home);
    let mut first = system(&home);
    prepare(&mut first);
    let request = with_command(&experiment("h"), "cmd-restart-1");
    let answered = line_of(&mut first, "arena.register_experiment", &request);
    drop(first);
    assert_eq!(kernel.stop(), Some(0));
    let _restarted = start(&home);
    let mut second = system(&home);
    let again = line_of(&mut second, "arena.register_experiment", &request);
    assert!(answered.contains("\"result\":"), "{answered}");
    assert_eq!(again, answered);
}

#[test]
fn a_refused_first_call_keeps_no_command_so_the_next_call_with_its_id_runs() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let request = with_command(&execution("late"), "cmd-late-1");
    let refused = system.call("cron.record_execution", request.clone());
    assert!(refused.get("error").is_some(), "no job yet: {refused}");
    prepare(&mut system);
    let recorded = system.call("cron.record_execution", request);
    result_of(&recorded, "the call after the job exists");
}
