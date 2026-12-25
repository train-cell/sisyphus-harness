//! One command sent by several clients at the same moment is one change with one answer, for the ledger's writes and
//! for the store's acts on files; and what a write answers about itself is true: `created`, and a token that works.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::kills::{candidate, promote, stage_versions, store_dir, system};
use common::work::until_lost;
use common::{Client, Home, start};
use serde_json::{Value, json};
use std::sync::Barrier;

const CLIENTS: usize = 6;

/// Sends one request from several connections at the same moment, and returns every answer.
fn together(home: &Home, method: &str, params: &Value) -> Vec<Value> {
    together_as(home, system, method, params)
}

fn together_as(home: &Home, who: fn(&Home) -> Client, method: &str, params: &Value) -> Vec<Value> {
    let clients: Vec<Client> = (0..CLIENTS).map(|_| who(home)).collect();
    let barrier = Barrier::new(CLIENTS);
    std::thread::scope(|scope| {
        let calls: Vec<_> = clients
            .into_iter()
            .map(|mut client| {
                let barrier = &barrier;
                scope.spawn(move || {
                    barrier.wait();
                    client.call(method, params.clone())
                })
            })
            .collect();
        calls
            .into_iter()
            .map(|call| call.join().expect("a client"))
            .collect()
    })
}

/// Every answer is a result, and all of them are the same.
fn one_answer(answers: &[Value], context: &str) -> Value {
    for answer in answers {
        assert!(answer.get("result").is_some(), "{context}: {answer}");
        assert_eq!(answer["result"], answers[0]["result"], "{context}");
    }
    answers[0]["result"].clone()
}

#[test]
fn one_store_command_at_the_same_moment_is_one_act_with_one_answer() {
    let home = Home::new();
    let mut kernel = start(&home);
    let mut client = system(&home);
    let digests = stage_versions(
        &mut client,
        &home,
        "moment-roll",
        &[
            ("moment-0", "πρώτη".as_bytes()),
            ("moment-1", "δεύτερη".as_bytes()),
        ],
    );
    drop(client);
    kernel.stop();
    for digest in &digests {
        promote(&home, "moment-roll", digest);
    }
    let _kernel = start(&home);
    let rolled = together(
        &home,
        "store.rollback",
        &json!({"artifact_id": "moment-roll", "sha256": digests[0], "command_id": "cmd-roll"}),
    );
    one_answer(&rolled, "rollback");
    for round in 0..5 {
        let name = format!("moment-{round}-new");
        let manifest = candidate(&home, &name, name.as_bytes());
        let staged = together(
            &home,
            "store.stage_candidate",
            &json!({"candidate": name, "manifest": manifest, "command_id": format!("stage-{round}")}),
        );
        one_answer(&staged, "stage");
        for (method, command) in [
            ("store.archive_organ", "archive"),
            ("store.restore_organ", "restore"),
        ] {
            let done = together_as(
                &home,
                Home::owner,
                method,
                &json!({"artifact_id": name, "command_id": format!("{command}-{round}")}),
            );
            one_answer(&done, method);
        }
    }
}

#[test]
fn one_ledger_command_at_the_same_moment_is_one_record_with_one_answer() {
    let home = Home::new();
    let _kernel = start(&home);
    let session = json!({"session_id": null, "surface": "tui", "mode": "ask", "model_profile": "default",
        "project_id": "proj-alpha"});
    let mut client = system(&home);
    for round in 0..5 {
        let command = |method: &str, mut params: Value| {
            params["command_id"] = json!(format!("{method}-{round}"));
            one_answer(&together(&home, method, &params), method)
        };
        let mut new_session = session.clone();
        new_session
            .as_object_mut()
            .expect("an object")
            .remove("session_id");
        command("ledger.session_create", new_session);
        command(
            "ideas.add",
            json!({"source_url": "https://example.com/idea", "source_version": null, "license": "MIT",
                "summary": "μία ιδέα"}),
        );
        command(
            "flags.set",
            json!({"flag_id": "lab.stream.tokens", "model_id": "*", "value": {"kind": "switch", "value": true},
                "default_value": {"kind": "switch", "value": false}, "proven_benefit": false,
                "evidence_run_id": null, "expected": null}),
        );
    }
    let ideas = client.call("ideas.list", json!({"limit": 200, "cursor": null}));
    assert_eq!(
        ideas["result"]["items"].as_array().map(Vec::len),
        Some(5),
        "one idea for each command: {ideas}"
    );
}

#[test]
fn a_repeat_of_a_stage_answers_also_when_the_candidate_folder_is_gone() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = system(&home);
    let manifest = candidate(&home, "gone-soon", "περιεχόμενο".as_bytes());
    let params = json!({"candidate": "gone-soon", "manifest": manifest, "command_id": "cmd-gone"});
    let first = client.call("store.stage_candidate", params.clone());
    assert!(first.get("result").is_some(), "{first}");
    std::fs::remove_dir_all(home.path().join("candidates").join("gone-soon"))
        .expect("the worker cleans up its folder");
    let repeat = client.call("store.stage_candidate", params);
    assert_eq!(repeat["result"], first["result"], "{repeat}");
    assert!(
        store_dir(&home)
            .join("artifacts")
            .join("gone-soon")
            .is_dir()
    );
}

#[test]
fn created_is_true_for_a_new_record_and_false_for_a_repeat() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = system(&home);
    let made = client.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default",
            "project_id": "proj-alpha"}),
    );
    assert!(made.get("result").is_some(), "{made}");
    let calls = [
        (
            "ledger.save_turn_snapshot",
            json!({"session_id": "sess-7", "turn_index": 1, "parent_snapshot_id": null, "project_id": "proj-alpha",
                "git_branch": null, "git_head_sha": null, "model_id": "model-a", "tokenizer_profile_id": "tok-1",
                "context_budget": {"max_tokens": 8192}, "messages_manifest": {"count": 2}, "hooks_executed": [],
                "compaction_diff": null, "pinned_state": {}}),
        ),
        (
            "ledger.save_handoff",
            json!({"project_id": "proj-alpha", "repo_root": "/repo", "git_branch": null, "session_id": "sess-7",
                "compaction_epoch": 1, "active_contract": null, "open_acs": null, "pinned_state": {},
                "summary_md": "σύνοψη"}),
        ),
        (
            "ledger.outbox_enqueue",
            json!({"target": "telegram", "key": "msg-1", "payload": {"text": "γεια"},
                "next_retry_utc": "2026-12-23T11:00:00.000Z"}),
        ),
    ];
    for (method, params) in calls {
        let first = client.call(method, params.clone());
        assert_eq!(first["result"]["created"], json!(true), "{method}: {first}");
        let again = client.call(method, params);
        assert_eq!(
            again["result"]["created"],
            json!(false),
            "{method}: {again}"
        );
    }
}

/// A run that waited for a person longer than a token lives (a laptop that slept for a weekend). The resume gives a
/// worker a token that works, and the repeat of the resume gives the same one.
#[test]
fn the_token_of_a_resume_works_when_the_run_is_older_than_a_token_lives() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = system(&home);
    let made = client.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default",
            "project_id": "proj-alpha"}),
    );
    assert!(made.get("result").is_some(), "{made}");
    let example =
        include_str!("../../../schemas/examples/run/good/task-contract-question-without-git.json");
    let mut contract =
        serde_json::from_str::<Value>(example).expect("the example is JSON")["value"].take();
    contract["run_id"] = json!("run-slept");
    contract["project"]["project_id"] = json!("proj-alpha");
    contract
        .as_object_mut()
        .expect("an object")
        .remove("deadline_utc");
    let submitted = client.call(
        "run.submit",
        json!({"command_id": "cmd-slept", "contract": contract}),
    );
    assert!(submitted.get("result").is_some(), "{submitted}");
    rusqlite::Connection::open(home.path().join("state").join("ledger.sqlite"))
        .expect("the ledger file")
        .execute(
            "UPDATE runs SET created_at = '2026-01-01T00:00:00.000Z', updated_at = '2026-01-01T00:00:00.000Z',
                 state = 'waiting_input' WHERE run_id = 'run-slept'",
            [],
        )
        .expect("the run is made old");
    let params = json!({"command_id": "cmd-wake", "run_id": "run-slept"});
    let resumed = until_lost(|| client.call("run.resume", params.clone()));
    let token = resumed["result"]["run_token"].as_str().expect("a token");
    let mut worker = Client::connect(&home.socket());
    let greeted = worker.handshake(Some(token));
    assert!(greeted.get("result").is_some(), "{greeted}");
    let read = worker.call("run.get", json!({"run_id": "run-slept"}));
    assert!(read.get("result").is_some(), "the token works: {read}");
    let again = client.call("run.resume", params);
    assert_eq!(again["result"], resumed["result"], "a repeat is the same");
}

/// A full disk or a locked ledger can stop the last write of a store command, after the act on the files. The next
/// store command of the running kernel decides what is left, as a start does, so nobody has to restart the kernel.
#[test]
fn an_intent_that_a_failed_write_left_open_is_decided_by_the_next_store_command() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = system(&home);
    let manifest = candidate(&home, "left-open", "περιεχόμενο".as_bytes());
    let params = json!({"candidate": "left-open", "manifest": manifest});
    let answer = json!({"artifact_id": "left-open", "sha256": manifest["sha256"]});
    let leave_open = |command: &str| {
        let ledger = harness_ledger::Ledger::open(
            &home.path().join("state").join("ledger.sqlite"),
            std::sync::Arc::new(harness_ledger::SystemClock),
            std::sync::Arc::new(harness_ledger::RandomIds),
        )
        .expect("the ledger opens beside the kernel");
        let key = harness_ledger::commands::CommandKey {
            principal: "system".into(),
            project_id: String::new(),
            command_id: command.into(),
            method: "store.stage_candidate".into(),
        };
        let mut decision = answer.clone();
        decision["kind"] = json!("stage");
        decision["answer"] = answer.clone();
        ledger
            .command_begin(harness_ledger::Space::Normal, &key, &params, &decision)
            .expect("the intent is written");
    };
    let mut call = |command: &str| {
        let mut params = params.clone();
        params["command_id"] = json!(command);
        client.call("store.stage_candidate", params)["result"].clone()
    };
    leave_open("cmd-before-the-act");
    assert_eq!(call("cmd-before-the-act"), answer);
    leave_open("cmd-after-the-act");
    assert_eq!(call("cmd-after-the-act"), answer);
}
