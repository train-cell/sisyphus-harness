//! Low disk seen from a client (plan Appendix A, "Storage limits"; decision 0002, "Low disk"): nothing new begins,
//! diagnostics are shed without an error, what has begun can end, and a repeat still gets its stored answer.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::in_process::{RUN, World, call, code};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::outbox::{self, OutboxState};
use harness_ledger::runs::{self, TransitionRun};
use harness_protocol::contracts_generated::run_generated::RunState;
use serde_json::{Value, json};

fn span(id: &str) -> Value {
    json!({"span_id": id, "trace_id": "trace-1", "parent_span_id": null, "session_id": "sess-7", "turn_index": 1,
        "name": "llm.call", "start_ns": 1_000_000_i64, "end_ns": 2_000_000_i64, "status": "OK",
        "attributes": {}, "events": []})
}

fn blobs_on_disk(world: &World) -> usize {
    std::fs::read_dir(world.app.home.store_dir().join("blobs"))
        .unwrap()
        .count()
}

#[test]
fn nothing_new_begins_and_no_file_is_left_behind() {
    let world = World::new();
    let mut system = world.session("system.token");
    let mut owner = world.session("owner.token");
    world.app.ledger.set_min_free_bytes(u64::MAX);
    let before = blobs_on_disk(&world);
    let idea = json!({"source_url": "https://example.com/idea", "source_version": null, "license": "MIT",
        "summary": "μία ιδέα"});
    assert_eq!(code(&mut system, "ideas.add", idea), "ERR_LOW_DISK");
    let blob =
        json!({"project_id": "proj-alpha", "retention_class": "session", "data_hex": "ce9a"});
    assert_eq!(code(&mut system, "store.put_blob", blob), "ERR_LOW_DISK");
    let entry = json!({"entry_id": "entry-1", "session_id": "sess-7", "parent_entry_id": null, "turn_index": 0,
        "role": "user", "body": "Γειά", "project_id": null});
    assert_eq!(
        code(&mut system, "ledger.append_entry", entry),
        "ERR_LOW_DISK"
    );
    assert_eq!(
        blobs_on_disk(&world),
        before,
        "a refused blob leaves no file"
    );
    let archive = json!({"artifact_id": "tool-none", "command_id": "cmd-archive"});
    assert_ne!(
        code(&mut system, "store.archive_organ", archive),
        "ERR_INTERNAL"
    );
    // Reading goes on.
    let read = call(&mut owner, "run.get", json!({"run_id": RUN}));
    assert_eq!(read["run_id"], json!(RUN));
}

#[test]
fn diagnostics_are_shed_and_a_repeat_gets_the_stored_answer() {
    let world = World::new();
    let mut system = world.session("system.token");
    let mut written = span("span-1");
    written["command_id"] = json!("cmd-span-1");
    let first = call(&mut system, "ledger.write_span", written.clone());
    assert!(!first.is_null(), "the span is stored");
    let frame = |command: &str| json!({"run_id": RUN, "lease_epoch": 0, "text": "δέλτα", "command_id": command});
    let sent = call(
        &mut system,
        "ledger.append_stream_event",
        frame("cmd-frame-1"),
    );
    world.app.ledger.set_min_free_bytes(u64::MAX);
    assert_eq!(call(&mut system, "ledger.write_span", written), first);
    assert_eq!(
        call(
            &mut system,
            "ledger.append_stream_event",
            frame("cmd-frame-1")
        ),
        sent
    );
    assert_eq!(
        call(&mut system, "ledger.write_span", span("span-2")),
        Value::Null
    );
    let shed = call(
        &mut system,
        "ledger.append_stream_event",
        frame("cmd-frame-2"),
    );
    assert_eq!(shed["written"], json!(0));
}

/// The observer reads the same page again when there is room.
#[test]
fn the_observer_stays_where_it_was_when_its_findings_are_shed() {
    let world = World::new();
    let mut system = world.session("system.token");
    let mut owner = world.session("owner.token");
    call(
        &mut owner,
        "run.cancel",
        json!({"command_id": "cmd-end", "run_id": RUN}),
    );
    let page = call(&mut system, "ledger.observe", json!({"limit": 10}));
    let findings = json!({"command_id": "cmd-found", "after": page["after"], "through": page["through"], "events": []});
    world.app.ledger.set_min_free_bytes(u64::MAX);
    let kept = call(&mut system, "ledger.keep_findings", findings.clone());
    assert_eq!(kept, json!({"is_kept": false}));
    assert_eq!(
        call(&mut system, "ledger.observe", json!({"limit": 10})),
        page
    );
    world.app.ledger.set_min_free_bytes(0);
    for _again in 0..2 {
        let kept = call(&mut system, "ledger.keep_findings", findings.clone());
        assert_eq!(kept, json!({"is_kept": true}));
    }
    let next = call(&mut system, "ledger.observe", json!({"limit": 10}));
    assert_eq!(
        (&next["after"], &next["runs"]),
        (&page["through"], &json!([]))
    );
}

#[test]
fn what_has_begun_can_end_and_the_cleanup_still_runs() {
    let world = World::new();
    let mut owner = world.session("owner.token");
    let mut system = world.session("system.token");
    let ledger = world.app.ledger.as_ref();
    let to = |state: RunState| {
        let request = TransitionRun {
            run_id: RUN.into(),
            lease_epoch: 0,
            to: state,
            reason: None,
        };
        runs::transition(ledger, &request).unwrap();
    };
    to(RunState::Queued);
    to(RunState::Running);
    let effect = NewEffect {
        kind: "file_write".into(),
        target: "src/lib.rs".into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    };
    let effect = effects::prepare(ledger, RUN, 0, &effect).unwrap();
    effects::dispatch(ledger, &effect.effect_id, 0).unwrap();
    effects::mark_unknown(ledger, &effect.effect_id, 0).unwrap();
    let due = "2026-12-23T18:00:00Z";
    let sent = ["key-1", "key-2", "key-3"].map(|key| {
        let message = json!({"text": "Έτοιμο"});
        let queued = outbox::enqueue(ledger, "vault", key, &message, due).unwrap();
        queued.0.outbox_id
    });
    ledger.set_min_free_bytes(u64::MAX);
    // What was delivered is recorded, or it would be delivered a second time.
    let acked = call(
        &mut system,
        "ledger.outbox_ack",
        json!({"outbox_id": sent[0], "command_id": "cmd-ack"}),
    );
    assert_eq!(acked["state"], json!("acked"));
    let unknown = outbox::mark_unknown(ledger, &sent[1], "no answer").unwrap();
    assert_eq!(unknown.state, OutboxState::Unknown);
    let settled = outbox::resolve_unknown(ledger, &sent[1], true, due).unwrap();
    assert_eq!(settled.state, OutboxState::Acked);
    let failed = outbox::fail(ledger, &sent[2], "refused", due, 5).unwrap();
    assert_eq!(failed.attempts, 1);
    call(
        &mut owner,
        "run.reconcile",
        json!({"run_id": RUN, "effect_id": effect.effect_id, "command_id": "cmd-reconcile"}),
    );
    let cancel = json!({"command_id": "cmd-end", "run_id": RUN, "reason": "αρκετά"});
    let ended = call(&mut owner, "run.cancel", cancel.clone());
    assert_eq!(ended["run"]["state"], json!("cancelled"));
    assert_eq!(call(&mut owner, "run.cancel", cancel), ended);
    call(&mut system, "ledger.prune_expired", json!({}));
}

#[test]
fn a_scheduled_job_that_runs_can_end_and_no_other_begins() {
    let world = World::new();
    let mut system = world.session("system.token");
    let (moment, next) = ("2026-12-23T18:00:00.000Z", "2026-12-24T18:00:00.000Z");
    let job = json!({"job_id": "job-disk", "name": "αντίγραφο", "timezone": "Europe/Athens", "origin_kind": "human",
        "trigger": {"kind": "cron_expression", "expression": "0 20 * * *"}, "blueprint_sha256": "ab".repeat(32),
        "missed_run_policy": "skip", "permissions": [], "next_run_utc": moment});
    call(&mut system, "cron.register", job);
    let report = |scheduled: &str, more: Value| {
        let mut report =
            json!({"job_id": "job-disk", "scheduled_utc": scheduled, "at_utc": scheduled});
        for (key, value) in more.as_object().unwrap() {
            report[key] = value.clone();
        }
        report
    };
    let begin = json!({"status": "running", "next_run_utc": next});
    call(
        &mut system,
        "cron.record_execution",
        report(moment, begin.clone()),
    );
    world.app.ledger.set_min_free_bytes(u64::MAX);
    // Without its end the job would count as running for ever, and the next scheduler would start it again.
    let end = json!({"status": "failed", "lease_epoch": 0, "tokens_used": null});
    let ended = call(&mut system, "cron.record_execution", report(moment, end));
    assert_eq!(ended["status"], json!("failed"));
    let more = report(next, json!({"status": "running", "next_run_utc": null}));
    assert_eq!(
        code(&mut system, "cron.record_execution", more),
        "ERR_LOW_DISK"
    );
}

/// A change that went out is recorded, or the next worker would have to ask the world about it. Nothing new goes out, because
/// its outcome might find no room.
#[test]
fn a_worker_settles_what_it_sent_and_sends_nothing_new() {
    let world = World::new();
    let mut worker = world.worker();
    let effects =
        ["πρώτο.txt", "second.txt"].map(|target| json!({"kind": "file_write", "target": target}));
    let prepares = json!({"run_id": RUN, "event_type": "status", "payload": {"tool": "write"}, "next_state": "running",
        "effects": effects});
    let prepared = call(&mut worker, "run.append_event", prepares);
    let about = |index: usize| json!({"run_id": RUN, "effect_id": prepared["effect_ids"][index]});
    call(&mut worker, "run.dispatch_effect", about(0));
    world.app.ledger.set_min_free_bytes(u64::MAX);
    assert_eq!(
        code(&mut worker, "run.dispatch_effect", about(1)),
        "ERR_LOW_DISK"
    );
    let mut outcome = about(0);
    outcome["outcome"] = json!("confirmed");
    let settled = call(&mut worker, "run.settle_effect", outcome);
    assert_eq!(settled["state"], json!("confirmed"));
}
