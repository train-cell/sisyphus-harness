//! The methods that keep ledger records: `ledger.*` (system only), flags, cron, profiles, ideas, arena and
//! memory (Appendix B). Each is checked for its caller, for a parameter it does not have (refused, nothing
//! written), for a record that is not there (not found), and for a normal call on Greek and English text.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, now, start};
use serde_json::json;

fn session(home: &Home) -> Client {
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    let created = system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    assert!(created.get("result").is_some(), "session: {created}");
    system
}

fn owner(home: &Home) -> Client {
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    owner
}

#[test]
fn every_ledger_method_is_for_the_system_only() {
    let home = Home::new();
    let _kernel = start(&home);
    let _system = session(&home);
    let mut owner = owner(&home);
    let mut anonymous = Client::connect(&home.socket());
    anonymous.handshake(None);
    for method in [
        "ledger.session_update",
        "ledger.record_telemetry",
        "ledger.query_telemetry",
        "ledger.observe",
        "ledger.keep_findings",
        "ledger.query_gaps",
        "ledger.write_span",
        "ledger.query_trace",
        "ledger.list_traces",
        "ledger.session_turns",
        "ledger.save_turn_snapshot",
        "ledger.get_turn_snapshots",
        "ledger.fork_session",
        "ledger.append_stream_event",
        "ledger.replay_stream_events",
        "ledger.outbox_enqueue",
        "ledger.outbox_ack",
        "ledger.save_handoff",
        "ledger.get_latest_handoff",
        "ledger.prune_expired",
        "ledger.append_entry",
        "ledger.get_branch",
    ] {
        let refused = owner.call(method, json!({}));
        assert_eq!(
            refused["error"]["code"],
            json!(-32001),
            "owner, {method}: {refused}"
        );
        let anonymous_answer = anonymous.call(method, json!({}));
        assert_eq!(
            anonymous_answer["error"]["code"],
            json!(-32001),
            "anonymous, {method}: {anonymous_answer}"
        );
    }
}

#[test]
fn a_session_status_is_updated_and_an_unknown_session_is_not_found() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = session(&home);
    let missing = system.call(
        "ledger.session_update",
        json!({"session_id": "sess-none", "status": "active"}),
    );
    assert_eq!(
        missing["error"]["code"],
        json!(-32003),
        "unknown session: {missing}"
    );
    let wrong = system.call(
        "ledger.session_update",
        json!({"session_id": "sess-7", "status": "active", "extra": 1}),
    );
    assert_eq!(
        wrong["error"]["code"],
        json!(-32602),
        "an unknown key is refused: {wrong}"
    );
    assert_eq!(
        wrong["error"]["data"]["code"],
        json!("ERR_SCHEMA_UNKNOWN_FIELD"),
        "{wrong}"
    );
}

#[test]
fn a_flag_is_set_and_read_back_for_its_model() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut owner = owner(&home);
    let switch_on = json!({"kind": "switch", "value": true});
    let switch_off = json!({"kind": "switch", "value": false});
    let set = owner.call(
        "flags.set",
        json!({"flag_id": "lab.hybrid_search", "model_id": "*", "value": switch_on, "default_value": switch_off, "proven_benefit": false, "evidence_run_id": null}),
    );
    assert_eq!(
        set["result"]["flag_id"],
        json!("lab.hybrid_search"),
        "set: {set}"
    );
    assert_eq!(
        set["result"]["value"], switch_on,
        "the answer is the stored value: {set}"
    );
    assert!(
        set["result"]["updated_at"].is_string(),
        "the answer carries the revision: {set}"
    );
    let read = owner.call(
        "flags.get",
        json!({"flag_id": "lab.hybrid_search", "model_id": "model-a"}),
    );
    assert_eq!(read["result"]["default_value"], switch_off, "read: {read}");
    assert_eq!(read["result"]["times_fired_30d"], json!(0), "read: {read}");
    let greek = owner.call(
        "flags.set",
        json!({"flag_id": "σημαία-αναζήτησης", "model_id": "*", "value": switch_on, "default_value": switch_off, "proven_benefit": false}),
    );
    assert_eq!(
        greek["error"]["code"],
        json!(-32602),
        "a flag name is ASCII by the contract: {greek}"
    );
    let typo = owner.call("flags.set", json!({"flag_id": "lab.flag_b", "model_id": "*", "value": switch_on, "default_value": switch_off, "proven_benefit": false, "enabeld": true}));
    assert_eq!(
        typo["error"]["code"],
        json!(-32602),
        "a misspelt key is refused: {typo}"
    );
}

#[test]
fn a_cron_job_is_registered_paused_resumed_and_its_history_read() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut owner = owner(&home);
    let made = owner.call(
        "cron.register",
        json!({"job_id": "job-nightly", "name": "νυχτερινό backup", "trigger": {"kind": "cron_expression", "expression": "0 2 * * *"}, "missed_run_policy": "skip", "permissions": [], "timezone": "Europe/Athens", "origin_kind": "human", "blueprint_sha256": "ab".repeat(32), "delivery_channel": null, "quiet_hours": null, "next_run_utc": null}),
    );
    assert_eq!(
        made["result"]["job_id"],
        json!("job-nightly"),
        "registered: {made}"
    );
    let paused = owner.call("cron.pause", json!({"job_id": "job-nightly"}));
    assert!(paused.get("result").is_some(), "pause: {paused}");
    let resumed = owner.call("cron.resume", json!({"job_id": "job-nightly"}));
    assert!(resumed.get("result").is_some(), "resume: {resumed}");
    let history = owner.call("cron.history", json!({"job_id": "job-nightly"}));
    assert!(history["result"].is_array(), "history is a list: {history}");
    let missing = owner.call("cron.pause", json!({"job_id": "job-none"}));
    assert_eq!(
        missing["error"]["code"],
        json!(-32003),
        "unknown job: {missing}"
    );
}

#[test]
fn a_profile_is_staged_and_read_and_an_idea_is_added_and_resolved() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut owner = owner(&home);
    let example: serde_json::Value = serde_json::from_str(include_str!(
        "../../../schemas/examples/model-profile/good/model-profile-unverified-replace.json"
    ))
    .expect("the example is JSON");
    let value = &example["value"];
    let staged = owner.call(
        "profiles.stage",
        json!({"profile_id": value["profile_id"], "model_id": value["model_id"], "model_version": value["model_version"], "settings": value["settings"]}),
    );
    assert_eq!(
        staged["result"]["status"],
        json!("unverified"),
        "staged: {staged}"
    );
    assert_eq!(
        staged["result"]["settings"], value["settings"],
        "the settings are stored as given: {staged}"
    );
    let read = owner.call("profiles.get", json!({"profile_id": value["profile_id"]}));
    assert_eq!(
        read["result"]["profile_id"], value["profile_id"],
        "read: {read}"
    );
    let missing = owner.call("profiles.get", json!({"profile_id": "profile-none"}));
    assert_eq!(
        missing["error"]["code"],
        json!(-32003),
        "unknown profile: {missing}"
    );

    let added = owner.call(
        "ideas.add",
        json!({"source_url": "https://example.test/idea", "source_version": null, "license": "MIT", "summary": "Σύνοψη της ιδέας"}),
    );
    let idea_id = added["result"]["idea_id"]
        .as_str()
        .expect("an idea id")
        .to_owned();
    let resolved = owner.call(
        "ideas.resolve",
        json!({"idea_id": idea_id, "to": "testing", "reason": "δοκιμή"}),
    );
    assert_eq!(
        resolved["result"]["idea_id"],
        json!(idea_id),
        "resolved: {resolved}"
    );
}

#[test]
fn the_listings_of_round_two_are_registered_and_no_longer_method_not_found() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut owner = owner(&home);
    for method in [
        "cron.list",
        "cron.record_execution",
        "flags.list",
        "profiles.list",
        "memory.index_sync",
        "memory.list_probation",
        "ideas.list",
    ] {
        let answer = owner.call(method, json!({}));
        assert_ne!(
            answer["error"]["code"],
            json!(-32601),
            "{method} is registered: {answer}"
        );
    }
}

#[test]
fn an_arena_experiment_is_registered_run_and_reported_through_the_ledger() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut owner = owner(&home);
    // Writes of the arena are the system's (table); the report is the owner's too.
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    let digest = "ab".repeat(32);
    let before = now();
    let registered = system.call(
        "arena.register_experiment",
        json!({"experiment_id": "exp-1", "hypothesis": "ο βοηθός απαντά σωστά", "primary_outcome": "pass", "margin": 0.05, "max_attempts": 3, "stopping_rule": "fixed", "scorer_sha256": digest, "registered_utc": "2026-12-23T10:00:00.000Z", "verdict": null}),
    );
    assert_eq!(
        registered["result"]["experiment_id"],
        json!("exp-1"),
        "registered: {registered}"
    );
    let stamp = registered["result"]["registered_utc"]
        .as_str()
        .expect("a time");
    assert!(
        (before.as_str()..=now().as_str()).contains(&stamp),
        "the time is that of the kernel: {registered}"
    );
    let started = system.call(
        "arena.record_run",
        json!({"arena_run_id": "arun-1", "experiment_id": "exp-1", "purpose": "candidate", "arm": "candidate", "model_id": "model-a", "suite_id": "suite-1", "suite_sha256": digest, "started_utc": now(), "settings": {"temperature": 0}, "cache_state": "unknown", "attempts": []}),
    );
    assert_eq!(
        started["result"]["arena_run_id"],
        json!("arun-1"),
        "started: {started}"
    );
    let recorded = system.call(
        "arena.record_result",
        json!({"arena_run_id": "arun-1", "result": {"task_id": "task-1", "repetition": 1, "attempt": 1, "outcome": "solved", "isolation": "none", "usage": {"cost_usd": null, "input_uncached_tokens": null, "input_cached_tokens": null, "output_tokens": null}, "turns": null, "tool_errors": null, "wall_ms": null, "evidence_sha256": digest}}),
    );
    assert_eq!(
        recorded["result"]["task_id"],
        json!("task-1"),
        "recorded: {recorded}"
    );
    // Whether a wall stood around the judged code has to be said, also when none ran: a promotion depends on it.
    let mut second = json!({"arena_run_id": "arun-1", "result": {"task_id": "task-2", "repetition": 1, "attempt": 2, "outcome": "crashed", "usage": {"cost_usd": null, "input_uncached_tokens": null, "input_cached_tokens": null, "output_tokens": null}, "turns": null, "tool_errors": null, "wall_ms": null, "evidence_sha256": digest}});
    let silent = system.call("arena.record_result", second.clone());
    assert_eq!(
        silent["error"]["data"]["code"],
        json!("ERR_SCHEMA_TYPE"),
        "silent: {silent}"
    );
    second["result"]["isolation"] = json!(null);
    let said = system.call("arena.record_result", second);
    assert_eq!(said["result"]["isolation"], json!(null), "said: {said}");
    assert_eq!(said["result"]["attempt"], json!(2), "said: {said}");
    let report = owner.call("arena.report", json!({"experiment_id": "exp-1"}));
    assert!(
        report["result"]["counts"].is_array(),
        "the report counts outcomes: {report}"
    );
    let told = json!({"tokens": {"median": 1200, "interval": [1100, 1300]}});
    let end = json!({"arena_run_id": "arun-1", "finished_utc": now(), "journal_sha256": digest, "report": told});
    let ended = system.call("arena.finish_run", end);
    assert!(ended.get("result").is_some(), "ended: {ended}");
    let runs = owner.call("arena.list_runs", json!({}));
    let row = &runs["result"]["items"][0];
    assert_eq!(row["arena_run_id"], json!("arun-1"), "{runs}");
    assert_eq!((&row["attempts"], &row["solved"]), (&json!(2), &json!(1)));
    assert_eq!(runs["result"]["next_cursor"], json!(null));
    let one = owner.call("arena.get_run", json!({"arena_run_id": "arun-1"}));
    assert_eq!(&one["result"]["run"], row);
    assert_eq!(one["result"]["report"], told);
    let nobody = owner.call("arena.get_run", json!({"arena_run_id": "arun-9"}));
    assert_eq!(nobody["error"]["data"]["code"], json!("ERR_NOT_FOUND"));
    let typo = system.call(
        "arena.register_experiment",
        json!({"experiment_id": "exp-2", "hypothesis": "x", "primary_outcome": "pass", "margin": 0.05, "max_attempts": 3, "stopping_rule": "fixed", "scorer_sha256": digest, "registered_utc": "2026-12-23T10:00:00.000Z", "verdict": null, "marjin": 1}),
    );
    assert_eq!(
        typo["error"]["code"],
        json!(-32602),
        "a misspelt key is refused: {typo}"
    );
}

/// The members that the contract of `name` declares, read from the schemas by the protocol crate.
fn declared_members(name: &str) -> std::collections::BTreeSet<String> {
    let table = harness_protocol::schema::definitions().expect("the schemas load");
    let node = table.get(name).unwrap_or_else(|| panic!("no type {name}"));
    node["properties"]
        .as_object()
        .expect("an object type")
        .keys()
        .cloned()
        .collect()
}

fn members_of(value: &serde_json::Value) -> std::collections::BTreeSet<String> {
    value
        .as_object()
        .expect("an object")
        .keys()
        .cloned()
        .collect()
}

#[test]
fn an_idea_card_is_answered_with_every_member_of_its_contract() {
    // The contract requires `created_at`, which the first version of this answer left out (round two, point 13).
    let home = Home::new();
    let _kernel = start(&home);
    let mut owner = owner(&home);
    let added = owner.call(
        "ideas.add",
        json!({"source_url": "https://example.test/idea", "source_version": null, "license": null, "summary": "ιδέα"}),
    );
    let card = added["result"].clone();
    assert_eq!(
        members_of(&card),
        declared_members("IdeaCard"),
        "ideas.add: {added}"
    );
    let idea_id = card["idea_id"].as_str().expect("an idea id").to_owned();
    let listed = owner.call("ideas.list", json!({}));
    let items = listed["result"]["items"]
        .as_array()
        .expect("a page of idea cards");
    assert!(!items.is_empty(), "the idea is listed: {listed}");
    for item in items {
        assert_eq!(
            members_of(item),
            declared_members("IdeaCard"),
            "ideas.list: {listed}"
        );
    }
    let resolved = owner.call(
        "ideas.resolve",
        json!({"idea_id": idea_id, "to": "testing", "reason": "δοκιμή"}),
    );
    assert_eq!(
        members_of(&resolved["result"]),
        declared_members("IdeaCard"),
        "ideas.resolve: {resolved}"
    );
    assert_eq!(
        resolved["result"]["created_at"], card["created_at"],
        "the same creation time"
    );
}
