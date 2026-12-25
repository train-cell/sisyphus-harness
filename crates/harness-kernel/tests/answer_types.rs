//! Every method that answers a record is called once with a valid request, in process, so that its answer passes the
//! check of its type (point 14; decision 0002, "Answers"). A debug build checks each answer before it is sent, so a
//! member that does not fit its type fails the call here. The methods are the ones that no other test calls on a
//! success path: the ledger reads and writes of sessions, entries, snapshots, handoffs, outbox, spans, telemetry and
//! streams, the reconcile of an effect, and the memory note reads.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use harness_kernel::app::App;
use harness_kernel::home::Home as KernelHome;
use harness_kernel::session::Session;
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::memory::Layer;
use harness_ledger::memory::{self, NoteDraft};
use serde_json::{Value, json};
use std::sync::Arc;

fn call(session: &mut Session, method: &str, params: Value) -> Value {
    let line = json!({"jsonrpc": "2.0", "id": "req", "method": method, "params": params});
    session.handle(line.to_string().as_bytes()).message
}

/// The result of a call that must succeed; the error is shown when it does not.
fn ok(session: &mut Session, method: &str, params: Value) -> Value {
    let answer = call(session, method, params);
    answer
        .get("result")
        .cloned()
        .unwrap_or_else(|| panic!("{method} answers: {answer}"))
}

fn handshake(session: &mut Session, token: &str) {
    let answer = call(
        session,
        "kernel.handshake",
        json!({
            "protocol": {"major": 1, "minor": 0},
            "client_name": "test-client",
            "client_version": "0.1.0",
            "capabilities": ["kernel"],
            "session_token": token,
        }),
    );
    assert!(answer.get("result").is_some(), "handshake: {answer}");
}

fn token_file(app: &App, name: &str) -> String {
    std::fs::read_to_string(app.home.run_dir().join(name))
        .expect("the token file of this start")
        .trim()
        .to_owned()
}

fn contract(run_id: &str) -> Value {
    let example =
        include_str!("../../../schemas/examples/run/good/task-contract-question-without-git.json");
    let mut body =
        serde_json::from_str::<Value>(example).expect("the example is JSON")["value"].take();
    body["run_id"] = json!(run_id);
    body["project"]["project_id"] = json!("proj-alpha");
    body
}

#[test]
fn every_record_method_answers_a_valid_call_with_its_type() {
    let scratch = Home::new();
    let app = Arc::new(
        App::open(KernelHome::prepare(&scratch.path()).expect("the home is prepared"))
            .expect("the app opens"),
    );
    let mut system = Session::new(app.clone());
    handshake(&mut system, &token_file(&app, "system.token"));
    let mut owner = Session::new(app.clone());
    handshake(&mut owner, &token_file(&app, "owner.token"));

    // A session, two entries, a snapshot, a handoff, an outbox message and a span.
    ok(
        &mut system,
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    ok(
        &mut system,
        "ledger.session_update",
        json!({"session_id": "sess-7", "status": "active"}),
    );
    let first = ok(
        &mut system,
        "ledger.append_entry",
        json!({"session_id": "sess-7", "turn_index": 0, "role": "user", "body": "γεια σου", "entry_id": null, "parent_entry_id": null, "project_id": null}),
    );
    let second = ok(
        &mut system,
        "ledger.append_entry",
        json!({"session_id": "sess-7", "turn_index": 1, "role": "assistant", "body": "χαίρετε", "entry_id": null, "parent_entry_id": first["entry_id"], "project_id": null}),
    );
    ok(
        &mut system,
        "ledger.get_branch",
        json!({"leaf_entry_id": second["entry_id"]}),
    );
    ok(
        &mut system,
        "ledger.session_search",
        json!({"project_id": "proj-alpha", "session_id": "sess-7", "query": "γεια", "limit": 10}),
    );
    ok(
        &mut system,
        "ledger.get_entry",
        json!({"entry_id": second["entry_id"], "project_id": "proj-alpha"}),
    );
    ok(
        &mut system,
        "ledger.fork_session",
        json!({"source_id": "sess-7", "at_turn": 0, "new_id": null}),
    );
    let tree = ok(
        &mut system,
        "ledger.session_entries",
        json!({"session_id": "sess-7", "after": 0, "limit": 10}),
    );
    let first = &tree["nodes"][0]["entry"];
    ok(
        &mut system,
        "ledger.fork_session",
        json!({"source_id": "sess-7", "at_turn": first["turn_index"], "at_entry": first["entry_id"]}),
    );
    ok(
        &mut system,
        "ledger.save_turn_snapshot",
        json!({"session_id": "sess-7", "turn_index": 1, "parent_snapshot_id": null, "project_id": "proj-alpha", "git_branch": null, "git_head_sha": null, "model_id": "model-a", "tokenizer_profile_id": "tok-1", "context_budget": {"max_tokens": 8192}, "messages_manifest": {"count": 2}, "hooks_executed": [], "compaction_diff": null, "pinned_state": {}}),
    );
    ok(
        &mut system,
        "ledger.get_turn_snapshots",
        json!({"session_id": "sess-7", "turn_index": 1}),
    );
    ok(
        &mut system,
        "ledger.save_handoff",
        json!({"project_id": "proj-alpha", "repo_root": "/repo", "git_branch": null, "session_id": "sess-7", "compaction_epoch": 1, "active_contract": null, "open_acs": null, "pinned_state": {}, "summary_md": "resume here"}),
    );
    ok(
        &mut system,
        "ledger.get_latest_handoff",
        json!({"session_id": "sess-7"}),
    );
    let queued = ok(
        &mut system,
        "ledger.outbox_enqueue",
        json!({"target": "telegram", "key": "msg-1", "payload": {"text": "hi"}, "next_retry_utc": "2026-12-23T11:00:00.000Z"}),
    );
    let waiting = ok(
        &mut system,
        "ledger.outbox_pending",
        json!({"target": "telegram", "limit": 10}),
    );
    assert_eq!(waiting[0], queued["outbox"]);
    ok(
        &mut system,
        "ledger.outbox_ack",
        json!({"outbox_id": queued["outbox"]["outbox_id"]}),
    );
    ok(
        &mut system,
        "ledger.write_span",
        json!({"span_id": null, "trace_id": "trace-1", "parent_span_id": null, "session_id": null, "turn_index": null, "name": "harness.turn", "start_ns": 1000, "end_ns": 2000, "status": "OK", "attributes": {}, "events": []}),
    );
    ok(
        &mut system,
        "ledger.query_trace",
        json!({"trace_id": "trace-1"}),
    );
    let traces = ok(&mut system, "ledger.list_traces", json!({}));
    assert_eq!(traces["items"][0]["trace_id"], json!("trace-1"));
    let of_nobody = json!({"project_id": "proj-beta", "limit": 1, "cursor": null});
    let traces = ok(&mut system, "ledger.list_traces", of_nobody);
    assert_eq!(traces, json!({"items": [], "next_cursor": null}));
    let turns = json!({"session_id": "sess-7", "limit": 5});
    let turns = ok(&mut system, "ledger.session_turns", turns);
    assert_eq!(turns["items"][0]["turn_index"], json!(1));
    assert_eq!(
        turns["items"][0]["context_budget"],
        json!({"max_tokens": 8192})
    );
    ok(
        &mut system,
        "ledger.record_telemetry",
        json!({"origin_id": "user", "session_hash": "ab".repeat(32), "project_id": null, "model_id": "model-a", "provider_id": "prov", "kind": "task_done", "failure_class": null, "gap_signature": null, "artifact_versions": {}, "prompt_tokens": 10, "cached_tokens": 0, "completion_tokens": 5, "predicted_tokens": null, "wall_ms": 100, "ttft_ms": null, "decode_tps": null, "metadata": {}}),
    );
    ok(
        &mut system,
        "ledger.query_telemetry",
        json!({"kind": null, "since_utc": "2020-01-01T00:00:00.000Z", "limit": 10}),
    );
    // A run that has ended, for the observer.
    ok(
        &mut owner,
        "run.submit",
        json!({"command_id": "cmd-seen", "contract": contract("run-seen")}),
    );
    ok(
        &mut owner,
        "run.cancel",
        json!({"command_id": "cmd-seen-end", "run_id": "run-seen"}),
    );
    let page = ok(&mut system, "ledger.observe", json!({"limit": 10}));
    assert_eq!(page["runs"][0]["run_id"], json!("run-seen"));
    ok(
        &mut system,
        "ledger.keep_findings",
        json!({"after": page["after"], "through": page["through"], "events": []}),
    );
    ok(
        &mut system,
        "ledger.query_gaps",
        json!({"since_utc": "2020-01-01T00:00:00.000Z"}),
    );

    // A run with its lease, a stream text, and an effect that is unknown and then reconciled.
    ok(
        &mut owner,
        "run.submit",
        json!({"command_id": "cmd-answers", "contract": contract("run-answers")}),
    );
    let lease = harness_ledger::runs::take_lease(&app.ledger, "run-answers").expect("the lease");
    ok(
        &mut system,
        "ledger.append_stream_event",
        json!({"run_id": "run-answers", "lease_epoch": lease.lease_epoch, "text": "hello"}),
    );
    ok(
        &mut system,
        "ledger.replay_stream_events",
        json!({"run_id": "run-answers", "after_seq": 0, "limit": 10}),
    );
    let effect = effects::prepare(
        &app.ledger,
        "run-answers",
        lease.lease_epoch,
        &NewEffect {
            kind: "file_write".into(),
            target: "notes/out.txt".into(),
            before_sha256: None,
            after_sha256: None,
            approval_id: None,
        },
    )
    .expect("the effect is prepared");
    effects::dispatch(&app.ledger, &effect.effect_id, lease.lease_epoch).expect("dispatched");
    effects::mark_unknown(&app.ledger, &effect.effect_id, lease.lease_epoch).expect("unknown");
    let reconciled = ok(
        &mut owner,
        "run.reconcile",
        json!({"run_id": "run-answers", "effect_id": effect.effect_id}),
    );
    assert_eq!(reconciled["state"], json!("reconciled"), "{reconciled}");

    // A memory note, read back by id and found by its text.
    let note = memory::upsert(
        &app.ledger,
        &NoteDraft {
            note_id: "note-answers".into(),
            rel_path: "20_semantic/answers.md".into(),
            source_sha256: "ab".repeat(32),
            project_id: "proj-alpha".into(),
            layer: Layer::Semantic,
            title: "Σημείωση".into(),
            about: Some("δοκιμή".into()),
            valid_to: None,
            expired_reason: None,
            replaces: vec![],
            derived_from: vec![],
            body: "κείμενο της σημείωσης".into(),
            tags: vec!["test".into()],
            valid_from: "2026-12-23T10:00:00.000Z".into(),
            pinned: false,
            ai_visible: false,
            probation: false,
            origin_id: "user".into(),
            evidence: vec![],
            confidence: 0.8,
        },
    )
    .expect("the note is stored");
    ok(
        &mut owner,
        "memory.get_note",
        json!({"note_id": note.note_id}),
    );
    ok(
        &mut owner,
        "memory.fts_search",
        json!({"project_id": "proj-alpha", "query": "κείμενο", "for_ai": false, "limit": 10}),
    );
    let named = json!({"note_id": note.note_id, "content_sha256": note.content_sha256});
    ok(&mut owner, "memory.approve_probation", named.clone());
    let mut refusal = named;
    refusal["reason"] = json!("δεν ισχύει πια");
    ok(&mut owner, "memory.reject_probation", refusal);
}
