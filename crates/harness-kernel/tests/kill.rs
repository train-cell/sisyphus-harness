//! Kill tests (decision 0002, "Fault points"; brief: kill at every fault point, then restart). The kernel is
//! started with `HARNESS_FAULT`, so that it kills itself with SIGKILL at a named point; a real call reaches the
//! point; the next start must find finished work where it was committed, must not do anything twice, and must
//! answer the same command with the same content.
//!
//! The list of points comes from each crate's own `points()`. A point that no registered method reaches yet is
//! in `NOT_REACHABLE` with the reason, and a test fails when a point is in neither list, or in both.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, Kernel, fault_proof, spawn_with_env, start, wait_for_socket};
use harness_ledger::{Ledger, RandomIds, SystemClock};
use harness_protocol::canonical::canonical_sha256;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::ExitStatus;
use std::sync::Arc;
use std::time::{Duration, Instant};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

/// The points that a test kills, with the test that kills them. The test is named as `crate/tests/file.rs::name`
/// and a test fails when the named function is not in that file.
const DRIVEN: &[(&str, &str)] = &[
    (
        "ledger.migrate.before_commit",
        "harness-kernel/tests/kill.rs::a_kill_at_the_first_migration_is_recovered_by_the_next_start",
    ),
    (
        "ledger.tx.before_commit",
        "harness-kernel/tests/kill.rs::a_kill_at_a_commit_or_a_reply_of_a_submit_leaves_one_run_that_the_retry_answers",
    ),
    (
        "ledger.tx.after_commit",
        "harness-kernel/tests/kill.rs::a_kill_between_the_commit_of_a_cancel_and_its_reply_gives_one_logical_transition",
    ),
    (
        "kernel.reply.before_send",
        "harness-kernel/tests/kill.rs::a_kill_at_a_commit_or_a_reply_of_a_submit_leaves_one_run_that_the_retry_answers",
    ),
    (
        "store.blob.after_write",
        "harness-kernel/tests/kill.rs::a_kill_during_a_blob_write_leaves_a_blob_that_the_retry_stores_correctly",
    ),
    (
        "store.blob.after_rename",
        "harness-kernel/tests/kill.rs::a_kill_during_a_blob_write_leaves_a_blob_that_the_retry_stores_correctly",
    ),
    (
        "store.blob.after_take",
        "harness-kernel/tests/reclaim.rs::a_kill_during_the_cleanup_at_start_loses_no_referenced_blob_and_the_next_start_finishes",
    ),
    (
        "ledger.spans.before_delete",
        "harness-kernel/tests/kill.rs::a_kill_during_the_retention_roll_up_loses_nothing_and_the_retry_finishes_it",
    ),
    (
        "kernel.store_intent.after_intent",
        "harness-kernel/tests/kill.rs::a_kill_before_a_store_act_leaves_an_open_intent_that_the_start_reverts_and_the_retry_runs",
    ),
    (
        "kernel.store_intent.after_act",
        "harness-kernel/tests/kill.rs::a_kill_after_a_store_act_keeps_one_effect_and_the_retry_answers_the_first_result",
    ),
];

/// The points that no test in this crate kills, with the test that does, and the reason.
const NOT_REACHABLE: &[(&str, &str, &str)] = &[
    (
        "ledger.migrate.after_backup",
        "harness-ledger/tests/kill.rs::a_crash_during_migration_leaves_the_old_file_and_a_second_open_completes_it",
        "a backup of an older schema is taken only when one exists, and a fresh home has none",
    ),
    (
        "store.switch.after_prepare",
        "harness-store/tests/kill.rs::kill_at_every_store_fault_point_recovers_to_one_outcome",
        "store.approve_and_promote is refused for every caller, so no method promotes an artifact",
    ),
    (
        "store.switch.after_replace",
        "harness-store/tests/kill.rs::kill_at_every_store_fault_point_recovers_to_one_outcome",
        "store.approve_and_promote is refused for every caller, so no method promotes an artifact",
    ),
    (
        "store.switch.after_switched",
        "harness-store/tests/kill.rs::kill_at_every_store_fault_point_recovers_to_one_outcome",
        "store.approve_and_promote is refused for every caller, so no method promotes an artifact",
    ),
    (
        "kernel.effect.after_dispatch",
        "harness-ledger/tests/kill.rs::an_event_killed_at_each_point_moves_state_event_and_effect_together_or_not_at_all",
        "no method dispatches an effect until M1.3; the ledger half, an event and its effects committed together, is killed in the reference",
    ),
];

fn all_points() -> BTreeSet<&'static str> {
    harness_kernel::fault::points()
        .iter()
        .chain(harness_ledger::fault::points())
        .chain(harness_store::fault::points())
        .copied()
        .collect()
}

#[test]
fn every_fault_point_is_driven_here_or_listed_with_its_reason() {
    let driven: BTreeSet<&str> = DRIVEN.iter().map(|(name, _)| *name).collect();
    let listed: BTreeSet<&str> = NOT_REACHABLE.iter().map(|(name, _, _)| *name).collect();
    assert_eq!(driven.len(), DRIVEN.len(), "no point is driven twice");
    assert_eq!(
        listed.len(),
        NOT_REACHABLE.len(),
        "no point is listed twice"
    );
    assert!(driven.is_disjoint(&listed), "a point is driven and listed");
    let covered: BTreeSet<&str> = driven.union(&listed).copied().collect();
    let points = all_points();
    let forgotten: Vec<&&str> = points.difference(&covered).collect();
    let unknown: Vec<&&str> = covered.difference(&points).collect();
    assert!(
        forgotten.is_empty(),
        "fault points neither driven nor listed: {forgotten:?}"
    );
    assert!(
        unknown.is_empty(),
        "listed or driven points that no crate has: {unknown:?}"
    );
    let references = DRIVEN
        .iter()
        .map(|(name, reference)| (*name, *reference))
        .chain(
            NOT_REACHABLE
                .iter()
                .map(|(name, reference, _)| (*name, *reference)),
        );
    for (name, reference) in references {
        assert!(reference_exists(reference), "{name}: {reference} is a test");
    }
    for (name, _, reason) in NOT_REACHABLE {
        assert!(!reason.is_empty(), "{name} has a reason");
    }
}

/// True when `reference` (`crate/tests/file.rs::name`) names a function that the file defines.
fn reference_exists(reference: &str) -> bool {
    let Some((file, name)) = reference.split_once("::") else {
        return false;
    };
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(file);
    std::fs::read_to_string(path).is_ok_and(|text| text.contains(&format!("fn {name}(")))
}

/// Waits for a kernel to exit, at most fifteen seconds, and returns its status.
fn wait_death(kernel: &mut Kernel) -> ExitStatus {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if let Ok(Some(status)) = kernel.child.try_wait() {
            return status;
        }
        assert!(
            Instant::now() < deadline,
            "the kernel did not reach its fault point"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// True when the kernel ended by SIGKILL, the only end that a fault point makes (decision 0002).
fn killed_at_a_fault_point(status: ExitStatus) -> bool {
    status.signal() == Some(9)
}

/// The value that arms `point` for the call that follows the handshake. A reply is counted from the handshake
/// reply, which is the first.
fn armed(point: &str) -> String {
    if point == "kernel.reply.before_send" {
        format!("{point}:2")
    } else {
        format!("{point}:1")
    }
}

/// The number of the visit that kills at `point`: the handshake reply is the first visit of a reply.
fn visit_of(point: &str) -> u64 {
    if point == "kernel.reply.before_send" {
        2
    } else {
        1
    }
}

/// A kernel that dies at `point` on the visit that `armed` names, with a marker of its own. The marker is
/// removed first, so that its proof belongs to this kill only.
fn doomed_at(home: &Home, point: &str) -> (Kernel, PathBuf) {
    let marker = home.marker(&format!("marker-{point}"));
    let _ = std::fs::remove_file(&marker);
    let armed = armed(point);
    let kernel = spawn_with_env(
        home,
        &[
            ("HARNESS_FAULT", &armed),
            (
                "HARNESS_FAULT_MARKER",
                marker.to_str().expect("a UTF-8 path"),
            ),
        ],
    );
    (kernel, marker)
}

/// The proof of a kill: the point that was hit, the visit that killed, and the pid of the killed kernel.
/// A kill without this proof does not count (decision 0002).
fn assert_proof(marker: &Path, point: &str, pid: u32) {
    let proof = fault_proof(marker).unwrap_or_else(|| panic!("{point}: the kill left no proof"));
    assert_eq!(
        proof["fault"],
        json!(point),
        "{point}: the proof names the point"
    );
    assert_eq!(
        proof["count"],
        json!(visit_of(point)),
        "{point}: the proof names the visit"
    );
    assert_eq!(
        proof["pid"],
        json!(pid),
        "{point}: the proof names the killed kernel"
    );
}

fn session(home: &Home) {
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    let created = system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    assert!(created.get("result").is_some(), "session: {created}");
}

fn contract(run_id: &str) -> Value {
    let example =
        include_str!("../../../schemas/examples/run/good/task-contract-question-without-git.json");
    let mut body =
        serde_json::from_str::<Value>(example).expect("the example is JSON")["value"].take();
    body["run_id"] = json!(run_id);
    body["project"]["project_id"] = json!("proj-alpha");
    body["deadline_utc"] = json!(
        (OffsetDateTime::now_utc() + time::Duration::hours(1))
            .format(&Rfc3339)
            .expect("the time formats")
    );
    body
}

fn owner(home: &Home) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token("owner.token")));
    client
}

#[test]
fn a_kill_at_a_commit_or_a_reply_of_a_submit_leaves_one_run_that_the_retry_answers() {
    for point in [
        "ledger.tx.before_commit",
        "ledger.tx.after_commit",
        "kernel.reply.before_send",
    ] {
        let home = Home::new();
        let mut first = start(&home);
        session(&home);
        first.stop();
        let (mut doomed, marker) = doomed_at(&home, point);
        wait_for_socket(&home.socket());
        let mut client = owner(&home);
        // One contract for the doomed call and for every retry: its deadline is part of the content.
        let same = contract("run-kill");
        let envelope = json!({
            "jsonrpc": "2.0",
            "id": "doomed-1",
            "method": "run.submit",
            "params": {"command_id": "cmd-kill", "contract": same.clone()}
        });
        client.send_raw(&envelope.to_string());
        assert!(
            client.read_raw().is_none(),
            "{point}: no answer comes from a killed kernel"
        );
        let status = wait_death(&mut doomed);
        assert!(
            killed_at_a_fault_point(status),
            "{point}: the kernel was killed, not stopped: {status:?}"
        );
        assert_proof(&marker, point, doomed.child.id());

        let _restarted = start(&home);
        let mut after = owner(&home);
        let retry = after.call(
            "run.submit",
            json!({"command_id": "cmd-kill", "contract": same.clone()}),
        );
        assert!(
            retry.get("result").is_some(),
            "{point}: the retry is answered: {retry}"
        );
        assert_eq!(retry["result"]["run"]["run_id"], json!("run-kill"));
        let again = after.call(
            "run.submit",
            json!({"command_id": "cmd-kill", "contract": same}),
        );
        assert_eq!(
            retry["result"], again["result"],
            "{point}: the same command answers the same content"
        );
        let got = after.call("run.get", json!({"run_id": "run-kill"}));
        assert_eq!(
            got["result"]["state"],
            json!("accepted"),
            "{point}: one run, not started twice"
        );
    }
}

#[test]
fn a_kill_during_a_blob_write_leaves_a_blob_that_the_retry_stores_correctly() {
    for point in [
        "store.blob.after_write",
        "store.blob.after_rename",
        "ledger.tx.before_commit",
    ] {
        let home = Home::new();
        let mut first = start(&home);
        session(&home);
        first.stop();
        let content = "Σίσυφος και blob".as_bytes().to_vec();
        let hex: String = content.iter().map(|byte| format!("{byte:02x}")).collect();
        let put =
            json!({"project_id": "proj-alpha", "retention_class": "session", "data_hex": hex});
        let (mut doomed, marker) = doomed_at(&home, point);
        wait_for_socket(&home.socket());
        let mut client = owner(&home);
        client.send_raw(&json!({"jsonrpc": "2.0", "id": "blob-1", "method": "store.put_blob", "params": put.clone()}).to_string());
        assert!(
            client.read_raw().is_none(),
            "{point}: no answer from a killed kernel"
        );
        assert!(
            killed_at_a_fault_point(wait_death(&mut doomed)),
            "{point}: killed"
        );
        assert_proof(&marker, point, doomed.child.id());

        let _restarted = start(&home);
        let mut after = owner(&home);
        let retry = after.call("store.put_blob", put);
        let digest: String = Sha256::digest(&content)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        assert_eq!(
            retry["result"]["sha256"],
            json!(digest),
            "{point}: the retry stores the digest: {retry}"
        );
        let stored = std::fs::read(home.path().join("store").join("blobs").join(&digest))
            .expect("the blob file is in the store");
        assert_eq!(stored, content, "{point}: the file has the content");
    }
}

#[test]
fn a_kill_at_the_first_migration_is_recovered_by_the_next_start() {
    let home = Home::new();
    let (mut doomed, marker) = doomed_at(&home, "ledger.migrate.before_commit");
    assert!(
        killed_at_a_fault_point(wait_death(&mut doomed)),
        "the migration was killed"
    );
    assert_proof(&marker, "ledger.migrate.before_commit", doomed.child.id());
    let _restarted = start(&home);
    let mut client = Client::connect(&home.socket());
    client.handshake(None);
    let pong = client.call("kernel.ping", json!({}));
    assert_eq!(
        pong["result"]["pong"],
        json!(true),
        "the next start answers: {pong}"
    );
    let ledger = Ledger::open(
        &home.path().join("state").join("ledger.sqlite"),
        Arc::new(SystemClock),
        Arc::new(RandomIds),
    );
    assert!(
        ledger.is_ok(),
        "the ledger opens after the killed migration: {:?}",
        ledger.err()
    );
}

#[test]
fn a_kill_during_the_retention_roll_up_loses_nothing_and_the_retry_finishes_it() {
    let home = Home::new();
    let mut first = start(&home);
    session(&home);
    first.stop();
    let (mut doomed, marker) = doomed_at(&home, "ledger.spans.before_delete");
    wait_for_socket(&home.socket());
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    system.send_raw(
        &json!({"jsonrpc": "2.0", "id": "prune-1", "method": "ledger.prune_expired", "params": {}})
            .to_string(),
    );
    assert!(
        system.read_raw().is_none(),
        "no answer from a killed kernel"
    );
    assert!(
        killed_at_a_fault_point(wait_death(&mut doomed)),
        "the roll-up was killed at its point"
    );
    assert_proof(&marker, "ledger.spans.before_delete", doomed.child.id());

    let _restarted = start(&home);
    let mut after = Client::connect(&home.socket());
    after.handshake(Some(&home.token("system.token")));
    let retry = after.call("ledger.prune_expired", json!({}));
    assert!(
        retry.get("result").is_some(),
        "the retry is answered: {retry}"
    );
    let session_still = after.call("ledger.session_get", json!({"session_id": "sess-7"}));
    assert_eq!(
        session_still["result"]["session_id"],
        json!("sess-7"),
        "the session survives the kill"
    );
}

#[test]
fn a_kill_between_the_commit_of_a_cancel_and_its_reply_gives_one_logical_transition() {
    let home = Home::new();
    let mut first = start(&home);
    session(&home);
    let mut client = owner(&home);
    let made = client.call(
        "run.submit",
        json!({"command_id": "cmd-bc", "contract": contract("run-bc")}),
    );
    assert!(made.get("result").is_some(), "submit: {made}");
    let cursor = made["result"]["run"]["last_seq"]
        .as_i64()
        .expect("the run has a sequence number");
    first.stop();

    let (mut doomed, marker) = doomed_at(&home, "ledger.tx.after_commit");
    wait_for_socket(&home.socket());
    let mut subscriber = owner(&home);
    let follow = subscriber.call(
        "run.events",
        json!({"run_id": "run-bc", "after_seq": cursor, "follow": true}),
    );
    assert!(follow.get("result").is_some(), "follow: {follow}");
    let cancel =
        json!({"command_id": "cmd-bc-stop", "run_id": "run-bc", "reason": "user_cancelled"});
    let mut client = owner(&home);
    client.send_raw(
        &json!({"jsonrpc": "2.0", "id": "cancel-1", "method": "run.cancel", "params": cancel.clone()})
            .to_string(),
    );
    assert!(
        client.read_raw().is_none(),
        "no answer from a killed kernel"
    );
    let status = wait_death(&mut doomed);
    assert!(
        killed_at_a_fault_point(status),
        "the cancel was killed after its commit: {status:?}"
    );
    assert_proof(&marker, "ledger.tx.after_commit", doomed.child.id());

    // Whatever the subscriber received before its connection ended, it asks again from the last sequence number
    // it has seen. Nothing is sent twice and nothing is missing.
    let mut seen: Vec<i64> = Vec::new();
    while let Some(text) = subscriber.read_raw() {
        let message: Value = serde_json::from_str(&text).expect("the kernel sent JSON");
        if message["method"] == json!("run.event") {
            seen.push(
                message["params"]["run_seq"]
                    .as_i64()
                    .expect("a sequence number"),
            );
        }
    }
    let _restarted = start(&home);
    let mut after = owner(&home);
    let from = seen.last().copied().unwrap_or(cursor);
    let rest = after.call("run.events", json!({"run_id": "run-bc", "after_seq": from}));
    let fresh: Vec<i64> = rest["result"]["events"]
        .as_array()
        .expect("the events of the rest")
        .iter()
        .filter_map(|event| event["run_seq"].as_i64())
        .collect();
    let got = after.call("run.get", json!({"run_id": "run-bc"}));
    assert_eq!(got["result"]["state"], json!("cancelled"), "{got}");
    let head = got["result"]["last_seq"]
        .as_i64()
        .expect("a committed mark");
    let mut all = seen.clone();
    all.extend(fresh);
    let expected: Vec<i64> = (cursor + 1..=head).collect();
    assert!(
        !expected.is_empty(),
        "the cancel committed at least one event"
    );
    assert_eq!(
        all, expected,
        "one logical transition: every event after the cursor, once and in order"
    );

    let retry = after.call("run.cancel", cancel);
    assert!(
        retry.get("result").is_some(),
        "the retry is answered: {retry}"
    );
    let again = after.call(
        "run.events",
        json!({"run_id": "run-bc", "after_seq": cursor}),
    );
    let count = again["result"]["events"]
        .as_array()
        .expect("the events")
        .len();
    assert_eq!(count, all.len(), "the retry wrote no second transition");
}

/// A system client: the store's artifact methods are the system's (`store.stage_candidate`).
fn system(home: &Home) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token("system.token")));
    client
}

/// A one-file candidate under `candidates/<name>`, and its manifest as the store checks it (as in artifacts.rs).
fn candidate(home: &Home, name: &str, body: &[u8]) -> Value {
    let folder = home.path().join("candidates").join(name);
    std::fs::create_dir_all(&folder).expect("the candidate folder");
    std::fs::write(folder.join("a.txt"), body).expect("the candidate file");
    let hex: String = Sha256::digest(body)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let file = json!({"path": "a.txt", "sha256": hex, "bytes": body.len(), "executable": false});
    let version = canonical_sha256(&json!([file.clone()]));
    json!({
        "artifact_id": name,
        "kind": "skill",
        "ring": "ring_2b",
        "version": "1.0.0",
        "sha256": version,
        "origin": {"kind": "human", "reference": "ανθρώπινη αλλαγή"},
        "files": [file],
    })
}

#[test]
fn a_kill_before_a_store_act_leaves_an_open_intent_that_the_start_reverts_and_the_retry_runs() {
    let home = Home::new();
    let mut first = start(&home);
    first.stop();
    let manifest = candidate(&home, "tool-kill-a", b"kill before the act");
    let params = json!({"candidate": "tool-kill-a", "manifest": manifest.clone(), "command_id": "cmd-kill-a"});
    let point = "kernel.store_intent.after_intent";
    let (mut doomed, marker) = doomed_at(&home, point);
    wait_for_socket(&home.socket());
    let mut client = system(&home);
    client.send_raw(&json!({"jsonrpc": "2.0", "id": "stage-1", "method": "store.stage_candidate", "params": params.clone()}).to_string());
    assert!(
        client.read_raw().is_none(),
        "{point}: no answer from a killed kernel"
    );
    assert!(
        killed_at_a_fault_point(wait_death(&mut doomed)),
        "{point}: killed"
    );
    assert_proof(&marker, point, doomed.child.id());

    // The start reverts the open intent, so the retry runs the act and answers; a retry that met the intent
    // would be refused as still in progress.
    let _restarted = start(&home);
    let mut after = system(&home);
    let retry = after.call("store.stage_candidate", params.clone());
    assert_eq!(
        retry["result"]["sha256"], manifest["sha256"],
        "{point}: the retry stages the version: {retry}"
    );
    let repeat = after.call("store.stage_candidate", params);
    assert_eq!(
        repeat["result"], retry["result"],
        "{point}: the command answers the same again"
    );
}

#[test]
fn a_kill_after_a_store_act_keeps_one_effect_and_the_retry_answers_the_first_result() {
    let home = Home::new();
    let mut first = start(&home);
    first.stop();
    let manifest = candidate(&home, "tool-kill-b", b"kill after the act");
    let params = json!({"candidate": "tool-kill-b", "manifest": manifest.clone(), "command_id": "cmd-kill-b"});
    let point = "kernel.store_intent.after_act";
    let (mut doomed, marker) = doomed_at(&home, point);
    wait_for_socket(&home.socket());
    let mut client = system(&home);
    client.send_raw(&json!({"jsonrpc": "2.0", "id": "stage-2", "method": "store.stage_candidate", "params": params.clone()}).to_string());
    assert!(
        client.read_raw().is_none(),
        "{point}: no answer from a killed kernel"
    );
    assert!(
        killed_at_a_fault_point(wait_death(&mut doomed)),
        "{point}: killed"
    );
    assert_proof(&marker, point, doomed.child.id());

    // The version is staged, and the intent is still open. The start reverts it, and the retry stages the same
    // version again: staging the same content changes nothing, so the one effect stays one.
    let _restarted = start(&home);
    let mut after = system(&home);
    let retry = after.call("store.stage_candidate", params.clone());
    assert_eq!(
        retry["result"]["sha256"], manifest["sha256"],
        "{point}: the retry answers the staged version: {retry}"
    );
    let repeat = after.call("store.stage_candidate", params);
    assert_eq!(
        repeat["result"], retry["result"],
        "{point}: the command answers the same again"
    );
}
