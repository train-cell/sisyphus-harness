//! The jobs of the scheduler over the socket (plan §13, H9): a run now, and what the kernel refuses with a reason.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use rusqlite::Connection;
use serde_json::{Value, json};

const MOMENT: &str = "2026-03-29T00:30:00.000Z";
const NEXT: &str = "2026-03-30T00:30:00.000Z";

fn client(home: &Home, token: &str) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token(token)));
    client
}

fn code(reply: &Value) -> Value {
    reply["error"]["data"]["code"].clone()
}

fn with(mut base: Value, more: Value) -> Value {
    let Value::Object(more) = more else {
        panic!("an object, not {more}")
    };
    base.as_object_mut().unwrap().extend(more);
    base
}

fn new_job(more: Value) -> Value {
    let job = json!({
        "job_id": "job-a", "name": "νυχτερινό", "timezone": "Europe/Athens", "origin_kind": "human",
        "trigger": {"kind": "cron_expression", "expression": "0 2 * * *"}, "blueprint_sha256": "ab".repeat(32),
        "missed_run_policy": "skip", "permissions": [], "next_run_utc": MOMENT,
    });
    with(job, more)
}

fn report(more: Value) -> Value {
    let report =
        json!({"job_id": "job-a", "scheduled_utc": MOMENT, "at_utc": "2026-03-29T00:31:00.000Z"});
    with(report, more)
}

fn listed(owner: &mut Client) -> Value {
    owner.call("cron.list", json!({"limit": 10}))["result"]["items"][0].clone()
}

/// The kernel knows who pauses a job from the connection and not from the words of the caller.
#[test]
fn a_paused_job_says_who_paused_it_and_when() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut owner = client(&home, "owner.token");
    let mut program = client(&home, "system.token");
    owner.call("cron.register", new_job(json!({})));
    let one = json!({"job_id": "job-a"});
    for (who, by) in [(&mut owner, "owner"), (&mut program, "program")] {
        let before = common::now();
        let answer = who.call("cron.pause", one.clone());
        let paused = &answer["result"]["paused"];
        assert_eq!(paused["by"], json!(by), "{answer}");
        let at = paused["at_utc"].as_str().unwrap();
        assert!(
            before.as_str() <= at && at <= common::now().as_str(),
            "{at}"
        );
        let resumed = who.call("cron.resume", one.clone());
        assert_eq!(resumed["result"].get("paused"), None, "{resumed}");
    }
    let lie = json!({"job_id": "job-a", "paused": {"by": "failures"}});
    assert!(program.call("cron.pause", lie).get("error").is_some());
}

#[test]
fn a_job_is_asked_for_now_by_the_owner_and_a_resume_brings_its_new_plan() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut owner = client(&home, "owner.token");
    owner.call("cron.register", new_job(json!({})));
    let far = "2999-01-01T00:00:00.000Z";
    let mut job =
        |method: &str, more: Value| owner.call(method, with(json!({"job_id": "job-a"}), more));
    job("cron.pause", json!({}));
    let paused = job("cron.trigger_now", json!({}));
    assert_eq!(code(&paused), json!("ERR_INVALID_TRANSITION"), "{paused}");
    let resumed = job("cron.resume", json!({"next_run_utc": far}));
    assert_eq!(resumed["result"]["next_run_utc"], json!(far), "{resumed}");
    let asked = job("cron.trigger_now", json!({"command_id": "cmd-now-1"}));
    let since = asked["result"]["asked_utc"].clone();
    assert!(since.is_string(), "{asked}");
    assert_eq!(asked["result"]["next_run_utc"], json!(far), "its schedule");
    let twice = job("cron.trigger_now", json!({}));
    assert_eq!(
        twice["result"]["asked_utc"], since,
        "it is asked for already"
    );
    let event = job("cron.trigger_now", json!({"event": "project_opened"}));
    assert_eq!(code(&event), json!("ERR_CONTRACT_RULE"), "{event}");
    let nobody = owner.call("cron.trigger_now", json!({"job_id": "job-none"}));
    assert_eq!(code(&nobody), json!("ERR_NOT_FOUND"), "{nobody}");
}

/// The run that a person asked for is beside the plan. A report with an older view of the job moves nothing.
#[test]
fn the_run_that_was_asked_for_answers_the_request_and_leaves_the_plan() {
    let home = Home::new();
    let _kernel = start(&home);
    let (mut owner, mut system) = (client(&home, "owner.token"), client(&home, "system.token"));
    owner.call("cron.register", new_job(json!({})));
    let asked = owner.call("cron.trigger_now", json!({"job_id": "job-a"}));
    let since = asked["result"]["asked_utc"].clone();
    let mut step = |more: Value| system.call("cron.record_execution", report(more));
    for (wrong, at) in [
        (
            json!({"status": "running", "answers_utc": since, "next_run_utc": NEXT}),
            "/next_run_utc",
        ),
        (
            json!({"status": "skipped_pressure", "answers_utc": since}),
            "/answers_utc",
        ),
        (
            json!({"status": "succeeded", "answers_utc": since, "lease_epoch": 0}),
            "/answers_utc",
        ),
    ] {
        let refused = step(wrong.clone());
        assert_eq!(code(&refused), json!("ERR_CONTRACT_RULE"), "{refused}");
        let message = refused["error"]["message"].as_str().unwrap_or_default();
        assert!(
            message.starts_with(&format!("{at}: ")),
            "{wrong}: {refused}"
        );
    }
    let old = step(json!({"status": "running", "answers_utc": NEXT}));
    assert_eq!(code(&old), json!("ERR_COMMAND_CONFLICT"), "{old}");
    assert_eq!(listed(&mut owner)["next_run_utc"], json!(MOMENT));
    assert_eq!(listed(&mut owner)["asked_utc"], since);
    let begun = step(json!({"status": "running", "answers_utc": since}));
    assert_eq!(begun["result"]["status"], json!("running"), "{begun}");
    let after = listed(&mut owner);
    assert_eq!(
        (&after["next_run_utc"], after.get("asked_utc")),
        (&json!(MOMENT), None)
    );
    // The answer was lost and the report comes again with a command ID of its own. The plan stands at a moment with a run now, and
    // this report has nothing to say about the plan.
    step(json!({"status": "succeeded", "lease_epoch": 0}));
    let late = step(json!({"status": "running", "answers_utc": since}));
    assert_eq!(code(&late), json!("ERR_COMMAND_CONFLICT"), "{late}");
    assert_eq!(listed(&mut owner)["next_run_utc"], json!(MOMENT));
}

/// The scheduler moves a plan that a wrong clock left ahead. It says which plan it saw, and forgets no failure.
#[test]
fn a_resume_that_replaces_a_plan_keeps_the_count_of_failures() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = client(&home, "system.token");
    system.call("cron.register", new_job(json!({})));
    let far = "2999-01-01T00:00:00.000Z";
    for more in [
        json!({"status": "running", "next_run_utc": far}),
        json!({"status": "failed", "lease_epoch": 0}),
    ] {
        system.call("cron.record_execution", report(more));
    }
    let mut resume =
        |more: Value| system.call("cron.resume", with(json!({"job_id": "job-a"}), more));
    for (wrong, expected) in [
        (json!({"replaces_utc": far}), "ERR_CONTRACT_RULE"),
        (
            json!({"replaces_utc": far, "next_run_utc": NEXT, "expected": true}),
            "ERR_CONTRACT_RULE",
        ),
        (
            json!({"replaces_utc": MOMENT, "next_run_utc": NEXT}),
            "ERR_STALE_BASE",
        ),
    ] {
        let refused = resume(wrong);
        assert_eq!(code(&refused), json!(expected), "{refused}");
    }
    let again = resume(json!({"replaces_utc": far, "next_run_utc": NEXT}));
    assert_eq!(
        (
            &again["result"]["next_run_utc"],
            &again["result"]["consecutive_failures"]
        ),
        (&json!(NEXT), &json!(1)),
        "{again}"
    );
    let resumed = resume(json!({}));
    assert_eq!(
        resumed["result"]["consecutive_failures"],
        json!(0),
        "a person did"
    );
}

/// A row that a damaged file or another version left. The other jobs stay, and the person can pause this one.
#[test]
fn an_unreadable_job_is_listed_by_name_and_can_be_paused() {
    let home = Home::new();
    let kernel = start(&home);
    let mut owner = client(&home, "owner.token");
    for (id, name) in [
        ("job-a", "πρώτη"),
        ("job-b", "σπασμένη"),
        ("job-c", "τρίτη"),
    ] {
        owner.call(
            "cron.register",
            new_job(json!({"job_id": id, "name": name, "delivery_channel": "chat-1"})),
        );
    }
    let ledger = Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    let broken =
        "UPDATE cron_jobs SET trigger_json = '{\"kind\":\"yearly\"}' WHERE job_id = 'job-b'";
    assert_eq!(ledger.execute(broken, []).unwrap(), 1);
    drop(ledger);
    let list = |owner: &mut Client| owner.call("cron.list", json!({"limit": 10}))["result"].clone();
    let page = list(&mut owner);
    let names: Vec<&str> = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|job| job["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["πρώτη", "τρίτη"]);
    let problem = page["unreadable"][0]["problem"].as_str().unwrap();
    assert!(problem.starts_with("/trigger"), "{problem}");
    let named = json!([{"job_id": "job-b", "name": "σπασμένη", "enabled": true, "delivery_channel": "chat-1", "problem": problem}]);
    assert_eq!(page["unreadable"], named);
    let id = json!({"job_id": "job-b"});
    let now = owner.call("cron.trigger_now", id.clone());
    assert_eq!(code(&now), json!("ERR_CONTRACT_RULE"), "{now}");
    let message = now["error"]["message"].as_str().unwrap();
    assert!(
        message.starts_with("/job_id: ") && message.contains("/trigger"),
        "{message}"
    );
    let paused = owner.call("cron.pause", id);
    assert_eq!(paused.get("result"), Some(&Value::Null), "{paused}");
    assert_eq!(list(&mut owner)["unreadable"][0]["enabled"], json!(false));
    drop(kernel);
}

/// The kernel holds the runs of a job to its permissions (`cron_run_rights.rs`), and whoever registers one cannot say so in its place.
#[test]
fn every_answer_about_a_job_says_that_its_permissions_are_applied() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut owner = client(&home, "owner.token");
    let grants = json!([{"permission": "fs_read", "scopes": ["docs"]}]);
    for (id, permissions) in [("job-a", grants.clone()), ("job-b", json!([]))] {
        let job = new_job(json!({"job_id": id, "name": id, "permissions": permissions}));
        let made = owner.call("cron.register", job)["result"].clone();
        assert_eq!(
            (&made["permissions"], &made["permissions_applied"]),
            (&permissions, &json!(true)),
            "{made}"
        );
    }
    let page = owner.call("cron.list", json!({"limit": 10}))["result"].clone();
    for job in page["items"].as_array().unwrap() {
        assert_eq!(job["permissions_applied"], json!(true), "{job}");
    }
    let pretends = new_job(json!({"name": "άλλη", "job_id": "job-c", "permissions_applied": true}));
    let refused = owner.call("cron.register", pretends);
    assert_eq!(
        code(&refused),
        json!("ERR_SCHEMA_UNKNOWN_FIELD"),
        "{refused}"
    );
}
