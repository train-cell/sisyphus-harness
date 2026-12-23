//! Who may decide about jobs (plan H9, Appendix B): a person and the system register, start, pause and resume them, and only the
//! system reports about a run of one. A worker decides nothing about jobs, so a run of a job cannot make or start another.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::machine::{
    assert_unchanged, contract, ok, refused, session, start_calm, state, submit,
};
use common::{Client, Home};
use serde_json::{Value, json};

const MOMENT: &str = "2026-03-29T00:30:00.000Z";
const NEXT: &str = "2026-03-30T00:30:00.000Z";

fn new_job(id: &str) -> Value {
    json!({"job_id": id, "name": id, "trigger": {"kind": "cron_expression", "expression": "0 2 * * *"},
           "missed_run_policy": "skip", "permissions": [], "timezone": "Europe/Athens", "origin_kind": "human",
           "blueprint_sha256": "ab".repeat(32), "delivery_channel": null, "quiet_hours": null, "next_run_utc": MOMENT})
}

/// Every method about jobs with a request that is right, in an order in which each one can be done.
fn requests() -> Vec<(&'static str, Value)> {
    let job = json!({"job_id": "job-a"});
    let begin = json!({"job_id": "job-a", "scheduled_utc": MOMENT, "at_utc": MOMENT, "status": "running",
                       "next_run_utc": NEXT});
    vec![
        ("cron.register", new_job("job-b")),
        ("cron.list", json!({"limit": 10})),
        ("cron.history", job.clone()),
        ("cron.record_execution", begin),
        ("cron.trigger_now", job.clone()),
        ("cron.pause", job.clone()),
        (
            "cron.resume",
            json!({"job_id": "job-a", "next_run_utc": NEXT}),
        ),
    ]
}

#[test]
fn a_worker_and_a_stranger_decide_nothing_about_jobs_and_only_the_system_reports() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut owner, mut system) = (home.owner(), home.system());
    ok(&mut owner, "cron.register", new_job("job-a"));
    session(&mut system, "sess-1", "tui");
    let task = contract("run-1", "sess-1", "/Users/example/alpha", json!({}));
    let given = submit(&mut system, task, json!({}));
    let mut worker = Client::connect(&home.socket());
    let hello = worker.handshake(given["run_token"].as_str());
    assert!(hello.get("result").is_some(), "{hello}");
    let mut stranger = Client::connect(&home.socket());
    stranger.handshake(None);
    let before = state(&home);
    for (method, params) in requests() {
        for (who, client) in [("worker", &mut worker), ("stranger", &mut stranger)] {
            let code = refused(client, method, params.clone());
            assert!(
                ["ERR_DENIED", "ERR_UNAUTHENTICATED"].contains(&code.as_str()),
                "{who} {method}: {code}"
            );
        }
        if method == "cron.record_execution" {
            assert_eq!(refused(&mut owner, method, params), "ERR_DENIED");
        }
    }
    assert_unchanged(&home, &before);
    // The requests were right, so nothing but the caller was wrong.
    for (method, params) in requests() {
        let client = if method == "cron.record_execution" {
            &mut system
        } else {
            &mut owner
        };
        ok(client, method, params);
    }
}

/// The plan of a paused job is what it was, whoever comes late with a report.
#[test]
fn a_report_about_a_paused_job_changes_nothing() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut owner, mut system) = (home.owner(), home.system());
    ok(&mut owner, "cron.register", new_job("job-a"));
    let begin = requests().swap_remove(3).1;
    ok(&mut system, "cron.record_execution", begin.clone());
    let end = json!({"job_id": "job-a", "scheduled_utc": MOMENT, "at_utc": NEXT, "status": "succeeded",
                     "lease_epoch": 0});
    ok(&mut system, "cron.record_execution", end);
    let back = json!({"job_id": "job-a", "next_run_utc": MOMENT});
    ok(&mut owner, "cron.resume", back);
    ok(&mut owner, "cron.pause", json!({"job_id": "job-a"}));
    let before = state(&home);
    assert_eq!(
        refused(&mut system, "cron.record_execution", begin),
        "ERR_INVALID_TRANSITION"
    );
    assert_unchanged(&home, &before);
}
