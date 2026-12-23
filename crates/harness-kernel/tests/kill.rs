//! Kill tests (decision 0002, "Fault points"; brief: kill at every fault point, then restart). The kernel is
//! started with `HARNESS_FAULT`, so that it kills itself with SIGKILL at a named point; a real call reaches the
//! point; the next start must find finished work where it was committed, must not do anything twice, and must
//! answer the same command with the same content.
//!
//! The list of points comes from each crate's own `points()`. A point that no registered method reaches yet is
//! in `NOT_REACHABLE` with the reason, and a test fails when a point is in neither list, or in both.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, Kernel, spawn_with_env, start, wait_for_socket};
use harness_ledger::{Ledger, RandomIds, SystemClock};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::os::unix::process::ExitStatusExt;
use std::process::ExitStatus;
use std::sync::Arc;
use std::time::{Duration, Instant};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

/// The points that a real call reaches in this file, with the call that reaches them.
const DRIVEN: &[&str] = &[
    "ledger.migrate.before_commit",
    "ledger.tx.before_commit",
    "ledger.tx.after_commit",
    "kernel.reply.before_send",
    "store.blob.after_write",
    "store.blob.after_rename",
    "ledger.spans.before_delete",
];

/// The points that no registered method reaches yet, with the reason.
const NOT_REACHABLE: &[(&str, &str)] = &[
    (
        "ledger.migrate.after_backup",
        "a migration makes a backup only when an older schema exists; the first start creates the current one",
    ),
    (
        "store.blob.after_take",
        "store reclaim runs no method until the ledger can find a blob by its digest",
    ),
    (
        "store.switch.after_prepare",
        "store.approve_and_promote is not registered yet (M1.1c)",
    ),
    (
        "store.switch.after_replace",
        "store.approve_and_promote is not registered yet (M1.1c)",
    ),
    (
        "store.switch.after_switched",
        "store.approve_and_promote is not registered yet (M1.1c)",
    ),
    (
        "kernel.effect.after_dispatch",
        "no method dispatches an effect; the runtime that does is M1.3",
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
    let driven: BTreeSet<&str> = DRIVEN.iter().copied().collect();
    let listed: BTreeSet<&str> = NOT_REACHABLE.iter().map(|(name, _)| *name).collect();
    assert_eq!(driven.len(), DRIVEN.len(), "no point is driven twice");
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
    for (name, reason) in NOT_REACHABLE {
        assert!(!reason.is_empty(), "{name} has a reason");
    }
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

/// True when the kernel ended by a kill at a fault point: SIGKILL, or SIGABRT from the fallback that the
/// ledger and store points use when SIGKILL is not yet delivered. Both are hard ends with no unwinding.
fn killed_at_a_fault_point(status: ExitStatus) -> bool {
    matches!(status.signal(), Some(9 | 6))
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
        let mut doomed = spawn_with_env(&home, &[("HARNESS_FAULT", &armed(point))]);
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
        let mut doomed = spawn_with_env(&home, &[("HARNESS_FAULT", &armed(point))]);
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
    let mut doomed = spawn_with_env(
        &home,
        &[("HARNESS_FAULT", "ledger.migrate.before_commit:1")],
    );
    assert!(
        killed_at_a_fault_point(wait_death(&mut doomed)),
        "the migration was killed"
    );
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
    let mut doomed = spawn_with_env(&home, &[("HARNESS_FAULT", "ledger.spans.before_delete:1")]);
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
