//! Every writing method takes an optional `command_id` (decision 0002, "Repeats"). With one, the change and its command
//! are one ledger transaction: a repeat answers the first time and changes nothing; the same ID with other content or
//! another method is `ERR_COMMAND_CONFLICT`; a creating method with no ID in its request gives the same new ID back.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use harness_kernel::app::App;
use harness_kernel::home::Home as KernelHome;
use harness_kernel::session::Session;
use serde_json::{Value, json};
use std::sync::Arc;

fn call(session: &mut Session, method: &str, params: Value) -> Value {
    let line = json!({"jsonrpc": "2.0", "id": "req", "method": method, "params": params});
    session.handle(line.to_string().as_bytes()).message
}

fn handshake(session: &mut Session, token: &str) {
    let answer = call(
        session,
        "kernel.handshake",
        json!({
            "protocol": {"major": 1, "minor": 0},
            "client_name": "test-client",
            "client_version": "0.1.0",
            "capabilities": ["kernel"],
            "session_token": token,
        }),
    );
    assert!(answer.get("result").is_some(), "handshake: {answer}");
}

fn token_file(app: &App, name: &str) -> String {
    std::fs::read_to_string(app.home.run_dir().join(name))
        .expect("the token file of this start")
        .trim()
        .to_owned()
}

/// The `error.data.code` of a refused call, or the result of a call that succeeded.
fn outcome(answer: &Value) -> Result<Value, String> {
    match answer.get("result") {
        Some(result) => Ok(result.clone()),
        None => Err(answer["error"]["data"]["code"]
            .as_str()
            .unwrap_or("no code")
            .to_owned()),
    }
}

fn count(app: &App, sql: &str) -> i64 {
    rusqlite::Connection::open(app.ledger.path())
        .unwrap()
        .query_row(sql, [], |row| row.get(0))
        .unwrap()
}

fn setup() -> (Home, Arc<App>, Session) {
    let scratch = Home::new();
    let app = Arc::new(
        App::open(KernelHome::prepare(&scratch.path()).expect("the home is prepared"))
            .expect("the app opens"),
    );
    let mut owner = Session::new(app.clone());
    handshake(&mut owner, &token_file(&app, "owner.token"));
    (scratch, app, owner)
}

#[test]
fn a_repeat_of_a_flag_write_with_its_command_answers_the_first_time_and_changes_nothing() {
    let (_home, app, mut owner) = setup();
    let request = json!({"command_id": "cmd-flag-1", "flag_id": "lab.f1", "model_id": "*", "value": {"kind": "switch", "value": true}, "default_value": {"kind": "switch", "value": false}, "proven_benefit": false, "evidence_run_id": null});
    let first = outcome(&call(&mut owner, "flags.set", request.clone())).unwrap();
    assert_eq!(first["flag_id"], json!("lab.f1"));
    assert!(
        first["updated_at"].is_string(),
        "the answer carries the revision: {first}"
    );
    let again = outcome(&call(&mut owner, "flags.set", request)).unwrap();
    assert_eq!(again, first);
    assert_eq!(count(&app, "SELECT count(*) FROM commands"), 1);
    assert_eq!(count(&app, "SELECT count(*) FROM feature_flags"), 1);
}

#[test]
fn the_same_command_with_other_content_is_refused_and_changes_nothing() {
    let (_home, app, mut owner) = setup();
    let first = json!({"command_id": "cmd-flag-2", "flag_id": "lab.f2", "model_id": "*", "value": {"kind": "switch", "value": true}, "default_value": {"kind": "switch", "value": false}, "proven_benefit": false, "evidence_run_id": null});
    let other = json!({"command_id": "cmd-flag-2", "flag_id": "lab.f2", "model_id": "*", "value": {"kind": "switch", "value": false}, "default_value": {"kind": "switch", "value": false}, "proven_benefit": false, "evidence_run_id": null});
    outcome(&call(&mut owner, "flags.set", first)).unwrap();
    let refused = outcome(&call(&mut owner, "flags.set", other));
    assert_eq!(refused, Err("ERR_COMMAND_CONFLICT".to_owned()));
    assert_eq!(count(&app, "SELECT count(*) FROM commands"), 1);
}

#[test]
fn the_same_command_id_on_another_method_is_refused() {
    let (_home, _app, mut owner) = setup();
    let flag = json!({"command_id": "cmd-shared", "flag_id": "lab.f3", "model_id": "*", "value": {"kind": "switch", "value": true}, "default_value": {"kind": "switch", "value": false}, "proven_benefit": false, "evidence_run_id": null});
    outcome(&call(&mut owner, "flags.set", flag)).unwrap();
    let profile = json!({"command_id": "cmd-shared", "profile_id": "p-3", "model_id": "m-3", "model_version": "1", "settings": {}});
    assert_eq!(
        outcome(&call(&mut owner, "profiles.stage", profile)),
        Err("ERR_COMMAND_CONFLICT".to_owned())
    );
}

#[test]
fn a_creating_method_without_an_id_in_its_request_gives_the_same_new_id_back() {
    let (_home, app, mut owner) = setup();
    let job = json!({"command_id": "cmd-job-1", "name": "nightly-report", "trigger": {"kind": "cron_expression", "expression": "0 3 * * *"}, "missed_run_policy": "skip", "permissions": [], "timezone": "Europe/Athens", "origin_kind": "human", "blueprint_sha256": "a".repeat(64), "delivery_channel": null, "quiet_hours": null, "next_run_utc": null});
    let first = outcome(&call(&mut owner, "cron.register", job.clone())).unwrap();
    let job_id = first["job_id"]
        .as_str()
        .expect("the kernel names the new job")
        .to_owned();
    let again = outcome(&call(&mut owner, "cron.register", job)).unwrap();
    assert_eq!(again["job_id"].as_str(), Some(job_id.as_str()));
    assert_eq!(count(&app, "SELECT count(*) FROM cron_jobs"), 1);
}

#[test]
fn a_write_without_a_command_id_keeps_no_command() {
    let (_home, app, mut owner) = setup();
    let flag = json!({"flag_id": "lab.f4", "model_id": "*", "value": {"kind": "switch", "value": true}, "default_value": {"kind": "switch", "value": false}, "proven_benefit": false, "evidence_run_id": null});
    assert_eq!(
        outcome(&call(&mut owner, "flags.set", flag)).unwrap()["flag_id"],
        json!("lab.f4")
    );
    assert_eq!(count(&app, "SELECT count(*) FROM commands"), 0);
}

#[test]
fn a_command_id_that_is_not_an_id_is_refused_with_its_path() {
    let (_home, _app, mut owner) = setup();
    let flag = json!({"command_id": "", "flag_id": "lab.f5", "model_id": "*", "value": {"kind": "switch", "value": true}, "default_value": {"kind": "switch", "value": false}, "proven_benefit": false, "evidence_run_id": null});
    let answer = call(&mut owner, "flags.set", flag);
    assert!(answer.get("error").is_some(), "{answer}");
    assert!(
        answer["error"]["message"]
            .as_str()
            .unwrap_or_default()
            .contains("/command_id"),
        "{answer}"
    );
}
