//! What a subscriber of `run.events` gets when something is out of the ordinary: a run that has ended, an `error`
//! event of a run that goes on, a token that expires, a snapshot that no line can hold. The session is driven in
//! this process, one line at a time, so no test waits for a timer of the server.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::in_process::{RUN, World, call};
use harness_kernel::session::{MAX_LINE, Session, ledger_now};
use harness_kernel::tokens::RunClaims;
use harness_ledger::runs;
use harness_protocol::contracts_generated::run_generated::RunEventType;
use serde_json::{Value, json};

fn follow(session: &mut Session, after: i64) {
    call(
        session,
        "run.events",
        json!({"run_id": RUN, "after_seq": after, "follow": true}),
    );
}

#[test]
fn a_follower_that_has_seen_the_end_of_a_run_is_not_kept_as_a_subscriber() {
    let world = World::new();
    let head = world.cancel();
    let mut late = world.session("owner.token");
    follow(&mut late, head);
    assert!(late.pump().expect("nothing is wrong").is_empty());
    assert!(!late.is_subscribed(), "nothing more can come");
}

#[test]
fn an_error_event_of_a_run_that_goes_on_does_not_end_the_subscription() {
    let world = World::new();
    let mut follower = world.session("owner.token");
    follow(&mut follower, 0);
    world.append(RunEventType::Error);
    let first = follower.pump().expect("the event");
    assert_eq!(
        first.last().unwrap()["params"]["event_type"],
        json!("error")
    );
    assert!(follower.is_subscribed(), "the run goes on");
    let next = world.append(RunEventType::Status);
    let second = follower.pump().expect("the next event");
    assert_eq!(second[0]["params"]["run_seq"], json!(next));
    // The same event as the last one of an answer does not end it either.
    world.append(RunEventType::Error);
    let mut late = world.session("owner.token");
    follow(&mut late, 0);
    assert!(late.is_subscribed());
}

#[test]
fn a_subscriber_whose_token_has_expired_is_refused() {
    let world = World::new();
    let token = world.app.runs.mint(&RunClaims {
        run_id: RUN.into(),
        project_id: "proj-alpha".into(),
        lease_epoch: 0,
        expires_at: ledger_now(&world.app) + 2,
    });
    let mut worker = world.with_token(&token);
    follow(&mut worker, 0);
    worker.pump().expect("the token is valid");
    std::thread::sleep(std::time::Duration::from_millis(2100));
    world.append(RunEventType::Status);
    // A call that comes before the connection has noticed is refused as well, and it ends the connection.
    let ask =
        json!({"jsonrpc": "2.0", "id": "late", "method": "run.get", "params": {"run_id": RUN}});
    let reply = worker.handle(ask.to_string().as_bytes());
    assert_eq!(
        reply.message["error"]["data"]["code"],
        json!("ERR_UNAUTHENTICATED")
    );
    assert!(reply.close);
    let refused = worker.pump().expect_err("the token has expired");
    assert_eq!(refused.code, "ERR_UNAUTHENTICATED");
}

/// The snapshot of a reset holds the whole run. One that no line can hold is kept as a blob, and the subscriber is
/// told where it is, as every caller is.
#[test]
fn a_snapshot_that_no_line_can_hold_is_kept_as_a_blob_and_the_subscriber_is_told() {
    let world = World::new();
    let head = world.cancel();
    let mut follower = world.session("owner.token");
    follow(&mut follower, head);
    let receipt = runs::receipt(&world.app.ledger, RUN).unwrap();
    let mut receipt = serde_json::to_value(receipt).unwrap();
    receipt["corrections"] = json!(vec!["λάθος ".repeat(600); 700]);
    let database = rusqlite::Connection::open(world.app.home.ledger_path()).unwrap();
    database
        .execute(
            "UPDATE runs SET receipt_json = ?2, last_seq = last_seq + 5000 WHERE run_id = ?1",
            rusqlite::params![RUN, receipt.to_string()],
        )
        .unwrap();
    let refused = follower.pump().expect_err("the snapshot is too large");
    assert_eq!(refused.code, "ERR_REPLY_TOO_LARGE");
    let details = refused.details.expect("where it is");
    assert!(details["size"].as_u64().unwrap() > MAX_LINE as u64);
    let kept = world
        .app
        .store
        .blobs
        .get(details["sha256"].as_str().unwrap(), "home");
    let kept: Value = serde_json::from_slice(&kept.expect("the blob")).unwrap();
    assert_eq!(kept["method"], json!("run.reset"));
}
