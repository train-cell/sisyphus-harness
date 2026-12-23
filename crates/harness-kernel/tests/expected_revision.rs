//! Expected revisions (decision 0002, "Expected revision"): `flags.set`, `profiles.stage`, `ideas.resolve`,
//! `cron.pause`, `cron.resume` and `ledger.session_update` take an optional `expected`. A write whose `expected` is
//! not the state now is refused with `ERR_STALE_BASE` and changes nothing; a write that matches it goes through,
//! and the answer shows the new revision. A write without `expected` is unconditional.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use serde_json::{Value, json};

fn system(home: &Home) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token("system.token")));
    client
}

/// The code of a refusal, as the kernel answers it.
fn code(reply: &Value) -> Value {
    reply["error"]["data"]["code"].clone()
}

fn result_of(reply: &Value, what: &str) -> Value {
    reply
        .get("result")
        .cloned()
        .unwrap_or_else(|| panic!("{what} answers: {reply}"))
}

const STALE: &str = "2000-01-01T00:00:00.000Z";

#[test]
fn a_flag_set_with_a_stale_revision_is_refused_and_the_matching_one_goes_through() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = system(&home);
    let on = json!({"kind": "switch", "value": true});
    let off = json!({"kind": "switch", "value": false});
    let first = result_of(
        &client.call(
            "flags.set",
            json!({"flag_id": "lab.rev_flag", "model_id": "*", "value": on, "default_value": off, "proven_benefit": false, "evidence_run_id": null, "expected": null}),
        ),
        "flags.set",
    );
    let revision = first["updated_at"].clone();
    assert!(
        revision.is_string(),
        "the answer shows the revision: {first}"
    );

    let stale = client.call(
        "flags.set",
        json!({"flag_id": "lab.rev_flag", "model_id": "*", "value": off, "default_value": off, "proven_benefit": false, "evidence_run_id": null, "expected": STALE}),
    );
    assert_eq!(
        code(&stale),
        json!("ERR_STALE_BASE"),
        "a stale revision: {stale}"
    );
    assert_eq!(
        client.call(
            "flags.get",
            json!({"flag_id": "lab.rev_flag", "model_id": "*"})
        )["result"]["value"],
        on,
        "the refused set changed nothing"
    );

    let matching = result_of(
        &client.call(
            "flags.set",
            json!({"flag_id": "lab.rev_flag", "model_id": "*", "value": off, "default_value": off, "proven_benefit": false, "evidence_run_id": null, "expected": revision}),
        ),
        "flags.set with the revision",
    );
    assert_eq!(
        matching["value"], off,
        "the matching set goes through: {matching}"
    );
    assert_ne!(
        matching["updated_at"], revision,
        "the revision moves: {matching}"
    );
}

#[test]
fn a_profile_stage_with_a_stale_revision_is_refused_and_the_matching_one_goes_through() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = system(&home);
    let example: Value = serde_json::from_str(include_str!(
        "../../../schemas/examples/model-profile/good/model-profile-unverified-replace.json"
    ))
    .expect("the example is JSON");
    let value = &example["value"];
    let request = json!({"profile_id": value["profile_id"], "model_id": value["model_id"], "model_version": value["model_version"], "settings": value["settings"]});
    let first = result_of(
        &client.call("profiles.stage", with_expected(&request, Value::Null)),
        "profiles.stage",
    );
    let revision = first["updated_at"].clone();

    let stale = client.call("profiles.stage", with_expected(&request, json!(STALE)));
    assert_eq!(
        code(&stale),
        json!("ERR_STALE_BASE"),
        "a stale revision: {stale}"
    );

    let matching = result_of(
        &client.call("profiles.stage", with_expected(&request, revision.clone())),
        "profiles.stage with the revision",
    );
    assert_ne!(
        matching["updated_at"], revision,
        "the revision moves: {matching}"
    );
}

fn with_expected(request: &Value, expected: Value) -> Value {
    let mut request = request.clone();
    request["expected"] = expected;
    request
}

#[test]
fn a_cron_pause_or_resume_with_a_stale_state_is_refused_and_changes_nothing() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = system(&home);
    let job = result_of(
        &client.call(
            "cron.register",
            json!({"job_id": "job-rev", "name": "rev", "trigger": {"kind": "cron_expression", "expression": "0 2 * * *"},
                "timezone": "Europe/Athens", "origin_kind": "human", "blueprint_sha256": "a".repeat(64),
                "delivery_channel": null, "quiet_hours": null, "missed_run_policy": "skip", "permissions": [],
                "next_run_utc": null}),
        ),
        "cron.register",
    );
    assert_eq!(job["enabled"], json!(true), "a new job is enabled: {job}");

    let stale = client.call(
        "cron.pause",
        json!({"job_id": "job-rev", "expected": false}),
    );
    assert_eq!(
        code(&stale),
        json!("ERR_STALE_BASE"),
        "pausing a job that is enabled, expecting disabled: {stale}"
    );
    let paused = result_of(
        &client.call("cron.pause", json!({"job_id": "job-rev", "expected": true})),
        "cron.pause",
    );
    assert_eq!(
        paused["enabled"],
        json!(false),
        "the matching pause goes through: {paused}"
    );

    let stale = client.call(
        "cron.resume",
        json!({"job_id": "job-rev", "expected": true}),
    );
    assert_eq!(
        code(&stale),
        json!("ERR_STALE_BASE"),
        "resuming a job that is paused, expecting enabled: {stale}"
    );
    let resumed = result_of(
        &client.call(
            "cron.resume",
            json!({"job_id": "job-rev", "expected": false}),
        ),
        "cron.resume",
    );
    assert_eq!(
        resumed["enabled"],
        json!(true),
        "the matching resume goes through: {resumed}"
    );
}

#[test]
fn an_idea_resolve_with_a_stale_state_is_refused_and_the_matching_one_goes_through() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = system(&home);
    let idea = result_of(
        &client.call(
            "ideas.add",
            json!({"source_url": "https://example.test/rev", "source_version": null, "license": "MIT", "summary": "a revision"}),
        ),
        "ideas.add",
    );
    let idea_id = idea["idea_id"].clone();
    let state = idea["state"].clone();

    let stale = client.call(
        "ideas.resolve",
        json!({"idea_id": idea_id, "to": "testing", "reason": null, "expected": "adopted"}),
    );
    assert_eq!(
        code(&stale),
        json!("ERR_STALE_BASE"),
        "a stale state: {stale}"
    );
    let listed = client.call("ideas.list", json!({"cursor": null, "limit": 10}));
    let items = result_of(&listed, "ideas.list");
    assert_eq!(
        items["items"][0]["state"], state,
        "the refused resolve changed nothing: {listed}"
    );

    let matching = result_of(
        &client.call(
            "ideas.resolve",
            json!({"idea_id": idea_id, "to": "testing", "reason": null, "expected": state}),
        ),
        "ideas.resolve with the state",
    );
    assert_eq!(
        matching["state"],
        json!("testing"),
        "the matching resolve goes through: {matching}"
    );
}

#[test]
fn a_session_update_with_a_stale_status_is_refused_and_the_matching_one_goes_through() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = system(&home);
    result_of(
        &client.call(
            "ledger.session_create",
            json!({"session_id": "sess-rev", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
        ),
        "ledger.session_create",
    );

    let stale = client.call(
        "ledger.session_update",
        json!({"session_id": "sess-rev", "status": "idle", "expected": "compacted"}),
    );
    assert_eq!(
        code(&stale),
        json!("ERR_STALE_BASE"),
        "a stale status: {stale}"
    );
    let matching = result_of(
        &client.call(
            "ledger.session_update",
            json!({"session_id": "sess-rev", "status": "idle", "expected": "active"}),
        ),
        "ledger.session_update with the status",
    );
    assert_eq!(
        matching["status"],
        json!("idle"),
        "the matching update goes through: {matching}"
    );
}
