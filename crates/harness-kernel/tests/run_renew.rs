//! `run.renew_token` (M1.8, plan §7.6): a worker that holds the lease of an open run asks for a new token of the same run. Real kernel,
//! real sockets, a real run in a real project folder. The clock of a debug kernel is moved with `HARNESS_CLOCK`, as in the other tests.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{contract, ok, project, refused, session, start_calm, submit, submitted_in};
use common::work::until_lost;
use common::{Client, Home, spawn_with_env, wait_for_socket};
use serde_json::{Value, json};
use std::io::Write;
use std::path::Path;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

const RUN: &str = "run-renew";
const DAY: i64 = 24 * 60 * 60;

/// A worker connection with a run token as the text it has.
fn worker(home: &Home, token: &str) -> Client {
    let mut client = Client::connect(&home.socket());
    let answer = client.handshake(Some(token));
    assert!(
        answer.get("result").is_some(),
        "the worker is let in: {answer}"
    );
    client
}

fn renew(client: &mut Client, lease: i64) -> Value {
    client.call(
        "run.renew_token",
        json!({"run_id": RUN, "lease_epoch": lease}),
    )
}

fn seconds_of(text: &str) -> i64 {
    OffsetDateTime::parse(text, &Rfc3339)
        .expect("the time is RFC 3339")
        .unix_timestamp()
}

#[test]
fn a_renewed_token_is_for_the_same_run_and_lease_only_to_the_holder() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let submitted = submitted_in(&mut system, RUN, &root, "ask");
    let lease = submitted["run"]["lease_epoch"].as_i64().unwrap();
    let first = submitted["run_token"].as_str().unwrap().to_owned();
    let mut holder = worker(&home, &first);
    let answer = renew(&mut holder, lease);
    let result = answer
        .get("result")
        .unwrap_or_else(|| panic!("renewed: {answer}"));
    let second = result["run_token"].as_str().unwrap().to_owned();
    assert!(
        seconds_of(result["expires_at"].as_str().unwrap())
            > OffsetDateTime::now_utc().unix_timestamp()
    );
    // The new token is the same run, and it works on a connection of its own.
    let mut again = worker(&home, &second);
    let run = ok(&mut again, "run.get", json!({"run_id": RUN}));
    assert_eq!(run["run_id"], json!(RUN));
    // The old token is not taken back before its time.
    let mut old = worker(&home, &first);
    assert_eq!(
        ok(&mut old, "run.get", json!({"run_id": RUN}))["run_id"],
        json!(RUN)
    );
    // Nobody else gets one: not the owner, not the system, and not with a lease that the run does not have.
    let mut owner = home.owner();
    let code = refused(
        &mut owner,
        "run.renew_token",
        json!({"run_id": RUN, "lease_epoch": lease}),
    );
    assert_eq!(code, "ERR_DENIED");
    assert_eq!(
        refused(
            &mut system,
            "run.renew_token",
            json!({"run_id": RUN, "lease_epoch": lease})
        ),
        "ERR_DENIED"
    );
    assert_eq!(
        refused(
            &mut holder,
            "run.renew_token",
            json!({"run_id": RUN, "lease_epoch": lease + 1})
        ),
        "ERR_STALE_LEASE"
    );
    // The run of somebody else has the same number of a lease, and the token is not for it.
    submitted_in(&mut system, "run-other", &root, "ask");
    let other = json!({"run_id": "run-other", "lease_epoch": lease});
    assert_eq!(refused(&mut holder, "run.renew_token", other), "ERR_DENIED");
    // A run that has ended gives nothing more to whoever worked on it.
    let cancel = json!({"command_id": "cancel-1", "run_id": RUN, "reason": "no more"});
    ok(&mut home.owner(), "run.cancel", cancel);
    let late = worker_answer(&home, &second);
    assert_eq!(late.as_deref(), Some("ERR_INVALID_TRANSITION"));
}

/// The run went to another worker. The one before knows the new lease from the events, and its own token is still good for hours.
#[test]
fn a_worker_that_lost_its_run_gets_no_token_for_the_lease_of_the_next_one() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let submitted = submitted_in(&mut system, RUN, &root, "ask");
    let first = submitted["run_token"].as_str().unwrap().to_owned();
    drop(worker(&home, &first));
    let take = json!({"command_id": "take", "run_id": RUN});
    let taken = until_lost(|| system.call("run.take_over", take.clone()));
    let next = taken["result"]["run"]["lease_epoch"].as_i64().unwrap();
    for lease in [next - 1, next] {
        let mut lost = Client::connect(&home.socket());
        lost.handshake(Some(&first));
        let ask = json!({"jsonrpc": "2.0", "id": "ask", "method": "run.renew_token",
            "params": {"run_id": RUN, "lease_epoch": lease}});
        // intentionally ignored: the kernel may have closed the connection by now, and what it said is read below.
        lost.writer().write_all(format!("{ask}\n").as_bytes()).ok();
        // It answers the question, or tells the worker by itself that the run is lost, and closes.
        let said = lost.read_raw().unwrap_or_default();
        assert!(said.contains("ERR_STALE_LEASE"), "{said}");
    }
}

/// What a worker with this token hears when it asks for another one, or nothing when it is not let in.
fn worker_answer(home: &Home, token: &str) -> Option<String> {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(token)).get("result")?;
    let answer = renew(&mut client, 0);
    assert!(
        answer.get("result").is_none(),
        "a closed run is renewed: {answer}"
    );
    Some(answer["error"]["data"]["code"].as_str().unwrap().to_owned())
}

#[test]
fn a_renewed_token_never_outlives_the_deadline_of_its_run() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    session(&mut system, "sess-deadline", "tui");
    let deadline = OffsetDateTime::now_utc() + time::Duration::hours(2);
    let mut body = contract(
        RUN,
        "sess-deadline",
        root.to_str().unwrap(),
        json!({"max_tokens": 1000}),
    );
    body["deadline_utc"] = json!(deadline.format(&Rfc3339).unwrap());
    let submitted = submit(&mut system, body, json!({}));
    let lease = submitted["run"]["lease_epoch"].as_i64().unwrap();
    let token = submitted["run_token"].as_str().unwrap().to_owned();
    let answer = renew(&mut worker(&home, &token), lease);
    let expires = seconds_of(answer["result"]["expires_at"].as_str().unwrap());
    assert!(expires <= deadline.unix_timestamp(), "{answer}");
    assert!(expires > deadline.unix_timestamp() - 60, "{answer}");
}

#[test]
fn an_old_token_ends_by_its_own_time_and_a_renewed_one_does_not() {
    let home = Home::new();
    let clock = home.marker("clock");
    std::fs::write(&clock, "0").unwrap();
    home.calm();
    let root = project(&home);
    let _kernel = spawn_with_env(&home, &[("HARNESS_CLOCK", clock.to_str().unwrap())]);
    wait_for_socket(&home.socket());
    let mut system = home.system();
    let submitted = submitted_in(&mut system, RUN, &root, "ask");
    let lease = submitted["run"]["lease_epoch"].as_i64().unwrap();
    let first = submitted["run_token"].as_str().unwrap().to_owned();
    // A day less half a minute later the first token is about to end; the renewal gives a new one for a day from now.
    move_clock(&clock, DAY - 30);
    let renewed = renew(&mut worker(&home, &first), lease);
    let second = renewed["result"]["run_token"].as_str().unwrap().to_owned();
    move_clock(&clock, 60);
    let mut probe = Client::connect(&home.socket());
    let refused_now = probe.handshake(Some(&first));
    assert_eq!(
        refused_now["error"]["data"]["code"],
        json!("ERR_UNAUTHENTICATED"),
        "{refused_now}"
    );
    let mut fresh = worker(&home, &second);
    assert_eq!(
        ok(&mut fresh, "run.get", json!({"run_id": RUN}))["run_id"],
        json!(RUN)
    );
}

fn move_clock(file: &Path, seconds: i64) {
    let before: i64 = std::fs::read_to_string(file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    std::fs::write(file, (before + seconds * 1000).to_string()).unwrap();
}
