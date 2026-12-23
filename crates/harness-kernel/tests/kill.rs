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
use std::collections::{BTreeMap, BTreeSet};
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

    // The start reverts the open intent of a stage that did not run, so the retry runs the act and answers; a retry that met the intent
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

    // The version is staged, and the intent is still open. The start finishes it with the answer recorded before the
    // act, and the retry answers that answer: the one effect stays one.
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

// ---- Store intents of the four artifact methods (decision 0002, "Store intents and start recovery") ----

/// The four store methods that act under a command. Each one needs its own setup on the home.
#[derive(Clone, Copy, Debug)]
enum Act {
    Stage,
    Archive,
    Restore,
    Rollback,
}

impl Act {
    const ALL: [Act; 4] = [Act::Stage, Act::Archive, Act::Restore, Act::Rollback];

    fn method(self) -> &'static str {
        match self {
            Act::Stage => "store.stage_candidate",
            Act::Archive => "store.archive_organ",
            Act::Restore => "store.restore_organ",
            Act::Rollback => "store.rollback",
        }
    }

    /// The artifact that this act names, so that each act has a folder of its own in the store.
    fn artifact(self) -> &'static str {
        match self {
            Act::Stage => "kill-stage",
            Act::Archive => "kill-archive",
            Act::Restore => "kill-restore",
            Act::Rollback => "kill-roll",
        }
    }
}

/// A request of one act, with its command ID, and what its answer must say without a crash. `digests` are the
/// versions of a rollback, oldest first: the live version is the last one, and the target is the one before it.
struct Prepared {
    params: Value,
    expected: Value,
    digests: Vec<String>,
}

fn store_dir(home: &Home) -> PathBuf {
    home.path().join("store")
}

/// Runs a kernel on the home, calls `with` through a system client, and stops the kernel.
fn with_kernel<T>(home: &Home, with: impl FnOnce(&mut Client) -> T) -> T {
    let mut kernel = start(home);
    let mut client = system(home);
    let out = with(&mut client);
    drop(client);
    kernel.stop();
    out
}

/// A promotion through the store's own switch, while no kernel runs on the home. The journal and the blob index
/// are the in-memory ones of the store: a switch finishes within its call, so no row is left to recover.
fn promote(home: &Home, artifact_id: &str, digest: &str) {
    let store = harness_store::Store::open(
        &store_dir(home),
        harness_store::Deps {
            clock: Arc::new(harness_store::SystemClock),
            ids: Arc::new(harness_store::RandomIds),
            journal: Arc::new(harness_store::MemoryJournal::default()),
            blob_index: Arc::new(harness_store::MemoryBlobIndex::default()),
        },
    )
    .expect("the store opens while no kernel runs");
    store
        .artifacts
        .promote(artifact_id, digest)
        .expect("the version is promoted");
}

/// Stages the candidates as versions of one artifact, and returns their digests.
fn stage_versions(
    client: &mut Client,
    home: &Home,
    artifact_id: &str,
    folders: &[(&str, &[u8])],
) -> Vec<String> {
    folders
        .iter()
        .map(|(folder, body)| {
            let manifest = candidate_as(home, folder, artifact_id, body);
            let answer = client.call(
                "store.stage_candidate",
                json!({"candidate": folder, "manifest": manifest.clone()}),
            );
            assert_eq!(
                answer["result"]["sha256"], manifest["sha256"],
                "staged: {answer}"
            );
            manifest["sha256"].as_str().expect("a digest").to_owned()
        })
        .collect()
}

fn prepared(home: &Home, act: Act, command: &str) -> Prepared {
    let artifact = act.artifact();
    match act {
        Act::Stage => {
            let manifest = candidate(home, artifact, b"kill stage");
            Prepared {
                params: json!({"candidate": artifact, "manifest": manifest.clone(), "command_id": command}),
                expected: json!({"artifact_id": artifact, "sha256": manifest["sha256"]}),
                digests: vec![],
            }
        }
        Act::Archive => {
            with_kernel(home, |client| {
                stage_versions(client, home, artifact, &[(artifact, b"archive body")]);
            });
            Prepared {
                params: json!({"artifact_id": artifact, "command_id": command}),
                expected: json!({"artifact_id": artifact}),
                digests: vec![],
            }
        }
        Act::Restore => {
            with_kernel(home, |client| {
                stage_versions(client, home, artifact, &[(artifact, b"restore body")]);
                let archived = client.call("store.archive_organ", json!({"artifact_id": artifact}));
                assert!(archived.get("error").is_none(), "archived: {archived}");
            });
            Prepared {
                params: json!({"artifact_id": artifact, "command_id": command}),
                expected: json!({"artifact_id": artifact, "restored": true}),
                digests: vec![],
            }
        }
        Act::Rollback => {
            let digests = with_kernel(home, |client| {
                stage_versions(
                    client,
                    home,
                    artifact,
                    &[
                        ("kill-roll-0", b"version zero"),
                        ("kill-roll-1", b"version one"),
                        ("kill-roll-2", b"version two"),
                    ],
                )
            });
            for digest in &digests {
                promote(home, artifact, digest);
            }
            // The live version is the last one. The rollback moves it to the one before.
            Prepared {
                params: json!({"artifact_id": artifact, "sha256": digests[1], "command_id": command}),
                expected: json!({
                    "artifact_id": artifact,
                    "promoted_sha256": digests[2],
                    // The receipt names the live version before the switch, as the store's switch test pins.
                    "live_sha256": digests[2],
                    "forced": false,
                }),
                digests,
            }
        }
    }
}

/// The live digest of an artifact, from the store's list.
fn live_of(client: &mut Client, artifact_id: &str) -> Value {
    let listed = client.call(
        "store.list_artifacts",
        json!({"cursor": null, "limit": 200}),
    );
    listed["result"]["items"]
        .as_array()
        .expect("a list of artifacts")
        .iter()
        .find(|item| item["artifact_id"] == artifact_id)
        .map(|item| item["current_sha256"].clone())
        .unwrap_or(Value::Null)
}

/// True when `expected` holds in `answer`: every field of `expected` is in `answer` with the same value.
fn holds(answer: &Value, expected: &Value) -> bool {
    expected
        .as_object()
        .expect("an object")
        .iter()
        .all(|(key, value)| answer.get(key) == Some(value))
}

/// Kills the act at `point` after its intent, then restarts. The repeat of the same command must answer what the
/// act answers without a crash, and the act must have one effect.
fn killed_store_intent_is_finished_or_reverted(act: Act, point: &str) {
    let home = Home::new();
    let command = format!(
        "cmd-{}-{}",
        act.method(),
        point.rsplit('.').next().unwrap_or(point)
    );
    let prepared = prepared(&home, act, &command);
    let context = format!("{} at {point}", act.method());
    let (mut doomed, marker) = doomed_at(&home, point);
    wait_for_socket(&home.socket());
    let mut client = system(&home);
    client.send_raw(
        &json!({"jsonrpc": "2.0", "id": "armed", "method": act.method(), "params": prepared.params.clone()})
            .to_string(),
    );
    assert!(
        client.read_raw().is_none(),
        "{context}: no answer from a killed kernel"
    );
    assert!(
        killed_at_a_fault_point(wait_death(&mut doomed)),
        "{context}: killed"
    );
    assert_proof(&marker, point, doomed.child.id());

    let _restarted = start(&home);
    let mut after = system(&home);
    let first = after.call(act.method(), prepared.params.clone());
    assert!(
        first.get("error").is_none(),
        "{context}: the repeat answers: {first}"
    );
    assert!(
        holds(&first["result"], &prepared.expected),
        "{context}: the answer is the one without a crash: {first}"
    );
    let repeat = after.call(act.method(), prepared.params.clone());
    assert_eq!(
        repeat["result"], first["result"],
        "{context}: the command answers the same again"
    );

    match act {
        Act::Stage => {
            let versions = std::fs::read_dir(
                store_dir(&home)
                    .join("artifacts")
                    .join(act.artifact())
                    .join("versions"),
            )
            .expect("the versions")
            .count();
            assert_eq!(versions, 1, "{context}: one version is stored");
        }
        Act::Archive => {
            assert!(
                !store_dir(&home)
                    .join("artifacts")
                    .join(act.artifact())
                    .exists(),
                "{context}: the live folder moved"
            );
            assert!(
                store_dir(&home)
                    .join("archives")
                    .join(act.artifact())
                    .is_dir(),
                "{context}: one archive"
            );
            let inventory = std::fs::read_to_string(
                store_dir(&home)
                    .join("archives")
                    .join(format!("{}.inventory.json", act.artifact())),
            )
            .expect("the inventory");
            let digest =
                canonical_sha256(&serde_json::from_str::<Value>(&inventory).expect("JSON"));
            assert_eq!(
                first["result"]["archived_sha256"],
                json!(digest),
                "{context}: the archive digest"
            );
        }
        Act::Restore => {
            assert!(
                store_dir(&home)
                    .join("artifacts")
                    .join(act.artifact())
                    .is_dir(),
                "{context}: the live folder is back"
            );
            assert!(
                !store_dir(&home)
                    .join("archives")
                    .join(act.artifact())
                    .exists(),
                "{context}: no archive is left"
            );
        }
        Act::Rollback => {
            assert_eq!(
                live_of(&mut after, act.artifact()),
                json!(prepared.digests[1]),
                "{context}: the live version is the target, once"
            );
        }
    }
}

#[test]
fn each_store_act_killed_at_an_intent_point_is_finished_or_reverted_and_its_repeat_answers_once() {
    for act in Act::ALL {
        for point in [
            "kernel.store_intent.after_intent",
            "kernel.store_intent.after_act",
        ] {
            killed_store_intent_is_finished_or_reverted(act, point);
        }
    }
}

#[test]
fn a_repeated_rollback_after_a_crash_does_not_move_the_live_version_again() {
    let home = Home::new();
    let prepared = prepared(&home, Act::Rollback, "cmd-roll-x");
    let artifact = Act::Rollback.artifact();
    let point = "kernel.store_intent.after_act";
    let (mut doomed, marker) = doomed_at(&home, point);
    wait_for_socket(&home.socket());
    let mut client = system(&home);
    client.send_raw(
        &json!({"jsonrpc": "2.0", "id": "armed", "method": "store.rollback", "params": prepared.params.clone()})
            .to_string(),
    );
    assert!(
        client.read_raw().is_none(),
        "{point}: no answer from a killed kernel"
    );
    assert!(
        killed_at_a_fault_point(wait_death(&mut doomed)),
        "{point}: killed"
    );
    assert_proof(&marker, point, doomed.child.id());

    // The rollback to version one happened before the kill. Its live version is one, and the start finishes it.
    let _restarted = start(&home);
    let mut after = system(&home);

    // A later rollback, with a new command, goes back to the oldest version.
    let later = after.call(
        "store.rollback",
        json!({"artifact_id": artifact, "sha256": prepared.digests[0], "command_id": "cmd-roll-y"}),
    );
    assert!(later.get("error").is_none(), "the later rollback: {later}");
    assert_eq!(
        live_of(&mut after, artifact),
        json!(prepared.digests[0]),
        "the oldest version is live"
    );

    // The repeat of the crashed command answers as it would without the crash, and does not move the live version
    // back to version one. A repeat that ran the rollback again would do exactly that.
    let repeat = after.call("store.rollback", prepared.params.clone());
    assert!(
        repeat.get("error").is_none(),
        "the repeat answers: {repeat}"
    );
    assert!(
        holds(&repeat["result"], &prepared.expected),
        "the repeat answers as without a crash: {repeat}"
    );
    assert_eq!(
        live_of(&mut after, artifact),
        json!(prepared.digests[0]),
        "the repeat of a crashed rollback does not move the live version again"
    );
    let again = after.call("store.rollback", prepared.params.clone());
    assert_eq!(
        again["result"], repeat["result"],
        "the command answers the same again"
    );
}

#[test]
fn an_intent_no_known_state_explains_is_reviewed_and_its_repeat_is_refused_as_needs_review() {
    let home = Home::new();
    let prepared = prepared(&home, Act::Archive, "cmd-review");
    let point = "kernel.store_intent.after_intent";
    let (mut doomed, marker) = doomed_at(&home, point);
    wait_for_socket(&home.socket());
    let mut client = system(&home);
    client.send_raw(
        &json!({"jsonrpc": "2.0", "id": "armed", "method": "store.archive_organ", "params": prepared.params.clone()})
            .to_string(),
    );
    assert!(
        client.read_raw().is_none(),
        "{point}: no answer from a killed kernel"
    );
    assert!(
        killed_at_a_fault_point(wait_death(&mut doomed)),
        "{point}: killed"
    );
    assert_proof(&marker, point, doomed.child.id());

    // The live folder is still there. A second copy in the archive is a state that neither the act nor its
    // recovery can explain: the live folder and the archive both exist.
    std::fs::create_dir_all(
        store_dir(&home)
            .join("archives")
            .join(Act::Archive.artifact()),
    )
    .expect("the second copy");
    let _restarted = start(&home);
    let mut after = system(&home);
    let refused = after.call("store.archive_organ", prepared.params.clone());
    assert_eq!(
        refused["error"]["data"]["code"],
        json!("ERR_NEEDS_REVIEW"),
        "the repeat needs a review: {refused}"
    );
    assert_eq!(
        refused["error"]["code"],
        json!(-32005),
        "the typed code: {refused}"
    );
    let again = after.call("store.archive_organ", prepared.params.clone());
    assert_eq!(
        again["error"]["data"]["code"],
        json!("ERR_NEEDS_REVIEW"),
        "still refused: {again}"
    );
    assert!(
        store_dir(&home)
            .join("artifacts")
            .join(Act::Archive.artifact())
            .is_dir(),
        "the live folder is left as it was"
    );
    let log =
        std::fs::read_to_string(home.path().join("logs").join("kernel.log")).expect("the log");
    assert!(log.contains("needs review"), "the review is logged: {log}");
}

/// A candidate that is one version of `artifact_id`. Its folder is named after the version, not the artifact.
fn candidate_as(home: &Home, folder: &str, artifact_id: &str, body: &[u8]) -> Value {
    let mut manifest = candidate(home, folder, body);
    manifest["artifact_id"] = json!(artifact_id);
    manifest
}

// ---- A store act that recovery reviews: the files that a person or a crash left are kept as they are, and every
// repeat of the command is refused with the typed review error. Each case is checked against a mutated verdict too:
// a review turned into a revert repeats the act, and a review turned into a finish answers the stored answer. ----

/// The artifact's folder in the store, as the store lays it out (`harness-store/src/artifacts/mod.rs`). The store's
/// own path functions are not public, so the tests name the folders here.
fn artifact_folder(home: &Home, artifact_id: &str) -> PathBuf {
    store_dir(home).join("artifacts").join(artifact_id)
}

fn live_folder(home: &Home, artifact_id: &str) -> PathBuf {
    artifact_folder(home, artifact_id).join("live")
}

fn archive_folder(home: &Home, artifact_id: &str) -> PathBuf {
    store_dir(home).join("archives").join(artifact_id)
}

fn inventory_file(home: &Home, artifact_id: &str) -> PathBuf {
    store_dir(home)
        .join("archives")
        .join(format!("{artifact_id}.inventory.json"))
}

/// The files under `folder` with their contents, by their path inside it.
fn tree_of(folder: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    fn walk(base: &Path, at: &Path, out: &mut BTreeMap<PathBuf, Vec<u8>>) {
        for entry in std::fs::read_dir(at).expect("a folder") {
            let entry = entry.expect("an entry");
            let path = entry.path();
            if entry.file_type().expect("a file type").is_dir() {
                walk(base, &path, out);
            } else {
                out.insert(
                    path.strip_prefix(base)
                        .expect("inside the folder")
                        .to_path_buf(),
                    std::fs::read(&path).expect("a file"),
                );
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(folder, folder, &mut out);
    out
}

/// Sends `method` to a kernel that is armed at `point`, and kills it there.
fn killed_at(home: &Home, point: &str, method: &str, params: &Value) {
    let (mut doomed, marker) = doomed_at(home, point);
    wait_for_socket(&home.socket());
    let mut client = system(home);
    client.send_raw(
        &json!({"jsonrpc": "2.0", "id": "armed", "method": method, "params": params}).to_string(),
    );
    assert!(
        client.read_raw().is_none(),
        "{point}: no answer from a killed kernel"
    );
    assert!(
        killed_at_a_fault_point(wait_death(&mut doomed)),
        "{point}: killed"
    );
    assert_proof(&marker, point, doomed.child.id());
}

/// A call that the store refuses before it writes an intent. The armed kernel answers the refusal and stays up: the
/// fault point after the intent is never reached. Returns the refusal.
fn refused_before_any_intent(home: &Home, point: &str, method: &str, params: &Value) -> Value {
    let (mut armed, _marker) = doomed_at(home, point);
    wait_for_socket(&home.socket());
    let mut client = system(home);
    let answer = client.call(method, params.clone());
    assert!(
        armed
            .child
            .try_wait()
            .expect("the kernel's status")
            .is_none(),
        "{method}: the kernel stays up, so the refusal came before the intent: {answer}"
    );
    drop(client);
    armed.stop();
    answer
}

/// Two repeats of a command that recovery reviewed: each is refused as needing a review, with the typed code.
fn assert_repeats_need_review(client: &mut Client, method: &str, params: &Value, context: &str) {
    for _ in 0..2 {
        let answer = client.call(method, params.clone());
        assert_eq!(
            answer["error"]["data"]["code"],
            json!("ERR_NEEDS_REVIEW"),
            "{context}: the repeat needs a review: {answer}"
        );
        assert_eq!(
            answer["error"]["code"],
            json!(-32005),
            "{context}: the typed code: {answer}"
        );
    }
}

fn assert_logged_review(home: &Home, method: &str) {
    let log =
        std::fs::read_to_string(home.path().join("logs").join("kernel.log")).expect("the log");
    assert!(
        log.contains(&format!("needs review: {method}")),
        "the review is logged: {log}"
    );
}

#[test]
fn a_rollback_whose_live_files_a_person_edited_after_the_crash_is_reviewed_and_the_edit_stays() {
    for point in [
        "kernel.store_intent.after_intent",
        "kernel.store_intent.after_act",
    ] {
        let home = Home::new();
        let command = format!("cmd-edit-{}", point.rsplit('.').next().unwrap_or(point));
        let prepared = prepared(&home, Act::Rollback, &command);
        killed_at(&home, point, Act::Rollback.method(), &prepared.params);
        let edit = live_folder(&home, Act::Rollback.artifact()).join("person-edit.txt");
        std::fs::write(&edit, b"a person's edit").expect("the edit");

        let _restarted = start(&home);
        let mut after = system(&home);
        assert_repeats_need_review(&mut after, Act::Rollback.method(), &prepared.params, point);
        assert_eq!(
            std::fs::read(&edit).expect("the edit is still there"),
            b"a person's edit",
            "{point}: the edit is untouched"
        );
        assert_logged_review(&home, Act::Rollback.method());
    }
}

#[test]
fn a_rollback_whose_pointer_a_person_moved_to_another_version_after_the_crash_is_reviewed() {
    let home = Home::new();
    let artifact = Act::Rollback.artifact();
    let prepared = prepared(&home, Act::Rollback, "cmd-third");
    // A fourth version, staged and not promoted: a person promotes it after the crash.
    let third = with_kernel(&home, |client| {
        stage_versions(
            client,
            &home,
            artifact,
            &[("kill-roll-3", b"version three")],
        )
    })[0]
        .clone();
    let point = "kernel.store_intent.after_intent";
    killed_at(&home, point, Act::Rollback.method(), &prepared.params);
    promote(&home, artifact, &third);

    let _restarted = start(&home);
    let mut after = system(&home);
    assert_repeats_need_review(&mut after, Act::Rollback.method(), &prepared.params, point);
    assert_eq!(
        live_of(&mut after, artifact),
        json!(third),
        "the version the person promoted stays live"
    );
    assert_logged_review(&home, Act::Rollback.method());
}

#[test]
fn a_stage_whose_manifest_a_person_removed_after_the_crash_is_reviewed_and_the_version_stays() {
    let home = Home::new();
    let prepared = prepared(&home, Act::Stage, "cmd-partial");
    let point = "kernel.store_intent.after_act";
    killed_at(&home, point, Act::Stage.method(), &prepared.params);
    let digest = prepared.expected["sha256"]
        .as_str()
        .expect("a digest")
        .to_owned();
    let manifest = artifact_folder(&home, Act::Stage.artifact())
        .join("manifests")
        .join(format!("{digest}.json"));
    std::fs::remove_file(&manifest).expect("the manifest is removed");
    let version = artifact_folder(&home, Act::Stage.artifact())
        .join("versions")
        .join(&digest);
    let before = tree_of(&version);

    let _restarted = start(&home);
    let mut after = system(&home);
    assert_repeats_need_review(&mut after, Act::Stage.method(), &prepared.params, point);
    assert!(!manifest.exists(), "the manifest is not written again");
    assert_eq!(
        tree_of(&version),
        before,
        "the partly stored version is as it was"
    );
    assert_logged_review(&home, Act::Stage.method());
}

#[test]
fn an_archive_whose_archive_a_person_removed_after_the_crash_is_reviewed_and_nothing_appears() {
    let home = Home::new();
    let prepared = prepared(&home, Act::Archive, "cmd-gone");
    let point = "kernel.store_intent.after_act";
    killed_at(&home, point, Act::Archive.method(), &prepared.params);
    std::fs::remove_dir_all(archive_folder(&home, Act::Archive.artifact()))
        .expect("the archive is removed");

    let _restarted = start(&home);
    let mut after = system(&home);
    assert_repeats_need_review(&mut after, Act::Archive.method(), &prepared.params, point);
    assert!(
        !archive_folder(&home, Act::Archive.artifact()).exists(),
        "nothing is archived again"
    );
    assert!(
        !artifact_folder(&home, Act::Archive.artifact()).exists(),
        "nothing is live again"
    );
    assert_logged_review(&home, Act::Archive.method());
}

#[test]
fn an_archive_whose_inventory_a_person_changed_after_the_crash_is_reviewed_and_left_as_it_is() {
    let home = Home::new();
    let prepared = prepared(&home, Act::Archive, "cmd-inventory");
    let point = "kernel.store_intent.after_act";
    killed_at(&home, point, Act::Archive.method(), &prepared.params);
    let inventory = inventory_file(&home, Act::Archive.artifact());
    std::fs::write(&inventory, b"{}\n").expect("the inventory is changed");

    let _restarted = start(&home);
    let mut after = system(&home);
    assert_repeats_need_review(&mut after, Act::Archive.method(), &prepared.params, point);
    assert_eq!(
        std::fs::read(&inventory).expect("the inventory"),
        b"{}\n",
        "the changed inventory is kept"
    );
    assert!(
        archive_folder(&home, Act::Archive.artifact()).is_dir(),
        "the archive is kept"
    );
    assert_logged_review(&home, Act::Archive.method());
}

#[test]
fn a_restore_with_a_live_folder_beside_its_archive_after_the_crash_is_reviewed() {
    let home = Home::new();
    let prepared = prepared(&home, Act::Restore, "cmd-both");
    let point = "kernel.store_intent.after_intent";
    killed_at(&home, point, Act::Restore.method(), &prepared.params);
    std::fs::create_dir_all(artifact_folder(&home, Act::Restore.artifact()))
        .expect("a live folder beside the archive");

    let _restarted = start(&home);
    let mut after = system(&home);
    assert_repeats_need_review(&mut after, Act::Restore.method(), &prepared.params, point);
    assert!(
        archive_folder(&home, Act::Restore.artifact()).is_dir(),
        "the archive is kept"
    );
    assert!(
        artifact_folder(&home, Act::Restore.artifact()).is_dir(),
        "the live folder is kept"
    );
    assert_logged_review(&home, Act::Restore.method());
}

#[test]
fn a_restore_whose_archive_a_person_removed_after_the_crash_is_reviewed_and_nothing_appears() {
    let home = Home::new();
    let prepared = prepared(&home, Act::Restore, "cmd-restore-gone");
    let point = "kernel.store_intent.after_intent";
    killed_at(&home, point, Act::Restore.method(), &prepared.params);
    std::fs::remove_dir_all(archive_folder(&home, Act::Restore.artifact()))
        .expect("the archive is removed");

    let _restarted = start(&home);
    let mut after = system(&home);
    assert_repeats_need_review(&mut after, Act::Restore.method(), &prepared.params, point);
    assert!(
        !artifact_folder(&home, Act::Restore.artifact()).exists(),
        "nothing is live"
    );
    assert!(
        !archive_folder(&home, Act::Restore.artifact()).exists(),
        "nothing is archived"
    );
    assert_logged_review(&home, Act::Restore.method());
}

#[test]
fn a_rollback_with_nothing_promoted_is_refused_before_any_intent_and_moves_nothing() {
    let home = Home::new();
    let artifact = "kill-nothing";
    let digest = with_kernel(&home, |client| {
        stage_versions(client, &home, artifact, &[(artifact, b"never promoted")])
    })[0]
        .clone();
    let params = json!({"artifact_id": artifact, "sha256": digest, "command_id": "cmd-nothing"});
    let point = "kernel.store_intent.after_intent";
    let refused = refused_before_any_intent(&home, point, "store.rollback", &params);
    assert_eq!(
        refused["error"]["data"]["code"],
        json!("ERR_INVALID_TRANSITION"),
        "nothing was promoted, so the rollback is refused: {refused}"
    );
    assert!(
        !artifact_folder(&home, artifact).join("current").exists(),
        "no pointer was written"
    );
    assert!(!live_folder(&home, artifact).exists(), "nothing went live");
}

#[test]
fn a_restore_of_an_organ_that_is_not_archived_is_refused_before_any_intent() {
    let home = Home::new();
    let artifact = "kill-live";
    let digest = with_kernel(&home, |client| {
        stage_versions(client, &home, artifact, &[(artifact, b"live body")])
    })[0]
        .clone();
    promote(&home, artifact, &digest);
    let params = json!({"artifact_id": artifact, "command_id": "cmd-live"});
    let point = "kernel.store_intent.after_intent";
    let refused = refused_before_any_intent(&home, point, "store.restore_organ", &params);
    assert_eq!(
        refused["error"]["data"]["code"],
        json!("ERR_INVALID_TRANSITION"),
        "a live organ is not restored: {refused}"
    );
    assert!(
        live_folder(&home, artifact).is_dir(),
        "the live version stays"
    );
}
