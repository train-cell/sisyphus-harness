//! The store methods of Appendix B that M1.1c brings, through the socket: `store.list_artifacts`,
//! `store.list_organs`, `store.get_manifest`, `store.stage_candidate`, `store.approve_and_promote`,
//! `store.rollback`, `store.check_drift`, `store.archive_organ`, `store.restore_organ`. Each is checked for its
//! caller, for a wrong input, for Greek text, and for a normal call. How a change comes into use stands in `rollout.rs`. Here a second
//! version is made live below the socket, and `store.rollback` moves back to the first one.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use std::fs;
use std::os::unix::fs::PermissionsExt;

use common::{Client, Home, start};
use harness_protocol::canonical::canonical_sha256;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

fn owner(home: &Home) -> Client {
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    owner
}

fn system(home: &Home) -> Client {
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    system
}

fn code(reply: &Value) -> Value {
    reply["error"]["data"]["code"].clone()
}

fn hex_digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Writes a one-file candidate under `candidates/<name>` and returns its manifest, as the store checks it.
fn candidate(home: &Home, name: &str, body: &[u8]) -> Value {
    let folder = home.path().join("candidates").join(name);
    fs::create_dir_all(&folder).expect("the candidate folder");
    fs::write(folder.join("a.txt"), body).expect("the candidate file");
    fs::set_permissions(folder.join("a.txt"), fs::Permissions::from_mode(0o644)).expect("mode");
    let file = json!({"path": "a.txt", "sha256": hex_digest(body), "bytes": body.len(), "executable": false});
    let version = canonical_sha256(
        &json!([{"path": "a.txt", "sha256": hex_digest(body), "bytes": body.len(), "executable": false}]),
    );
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
fn a_candidate_is_staged_listed_and_read_back_with_its_greek_origin() {
    let home = Home::new();
    let _kernel = start(&home);
    let manifest = candidate(&home, "tool-a", b"one");
    let digest = manifest["sha256"].clone();
    let staged = system(&home).call(
        "store.stage_candidate",
        json!({"candidate": "tool-a", "manifest": manifest}),
    );
    assert_eq!(staged["result"]["sha256"], digest, "staged: {staged}");
    let listed = owner(&home).call("store.list_artifacts", json!({}));
    assert_eq!(
        listed["result"]["items"][0]["artifact_id"],
        json!("tool-a"),
        "{listed}"
    );
    assert!(
        listed["result"]["items"][0]["current_sha256"].is_null(),
        "not promoted yet: {listed}"
    );
    let read = owner(&home).call(
        "store.get_manifest",
        json!({"artifact_id": "tool-a", "sha256": digest}),
    );
    assert_eq!(
        read["result"]["origin"]["reference"],
        json!("ανθρώπινη αλλαγή"),
        "{read}"
    );
}

#[test]
fn staging_refuses_the_owner_a_path_outside_the_candidates_and_a_wrong_manifest() {
    let home = Home::new();
    let _kernel = start(&home);
    let manifest = candidate(&home, "tool-b", b"two");
    let denied = owner(&home).call(
        "store.stage_candidate",
        json!({"candidate": "tool-b", "manifest": manifest}),
    );
    assert_eq!(
        code(&denied),
        json!("ERR_DENIED"),
        "the owner may not stage: {denied}"
    );
    let mut system = system(&home);
    let escape = system.call(
        "store.stage_candidate",
        json!({"candidate": "../escape", "manifest": manifest}),
    );
    assert_eq!(code(&escape), json!("ERR_ARTIFACT_PATH"), "{escape}");
    // A file is no candidate, and what stands behind a link is not read, also when it lies in the home.
    let candidates = home.path().join("candidates");
    std::fs::write(candidates.join("a-file"), "x").expect("a file");
    std::os::unix::fs::symlink(candidates.join("tool-b"), candidates.join("a-link"))
        .expect("a link");
    for name in ["a-file", "a-link", "nobody"] {
        let refused = system.call(
            "store.stage_candidate",
            json!({"candidate": name, "manifest": manifest}),
        );
        assert_eq!(code(&refused), json!("ERR_NOT_FOUND"), "{name}: {refused}");
    }
    let mut extra = manifest.clone();
    extra["surprise"] = json!(true);
    let unknown = system.call(
        "store.stage_candidate",
        json!({"candidate": "tool-b", "manifest": extra}),
    );
    assert_eq!(
        code(&unknown),
        json!("ERR_SCHEMA_UNKNOWN_FIELD"),
        "{unknown}"
    );
    let mut bad = manifest.clone();
    bad["sha256"] = json!("Z".repeat(64));
    let pattern = system.call(
        "store.stage_candidate",
        json!({"candidate": "tool-b", "manifest": bad}),
    );
    assert_eq!(code(&pattern), json!("ERR_SCHEMA_PATTERN"), "{pattern}");
}

#[test]
fn the_artifact_and_organ_lists_page_with_a_limit_and_a_cursor() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    for name in ["tool-a", "tool-b", "tool-c"] {
        let manifest = candidate(&home, name, name.as_bytes());
        let staged = system.call(
            "store.stage_candidate",
            json!({"candidate": name, "manifest": manifest}),
        );
        assert!(staged.get("result").is_some(), "staged {name}: {staged}");
    }
    let mut owner = owner(&home);
    let first = owner.call("store.list_artifacts", json!({"limit": 2}));
    assert_eq!(
        first["result"]["items"].as_array().map(Vec::len),
        Some(2),
        "{first}"
    );
    let cursor = first["result"]["next_cursor"]
        .as_str()
        .expect("a cursor")
        .to_owned();
    let second = owner.call(
        "store.list_artifacts",
        json!({"limit": 2, "cursor": cursor}),
    );
    assert_eq!(
        second["result"]["items"].as_array().map(Vec::len),
        Some(1),
        "{second}"
    );
    assert!(second["result"]["next_cursor"].is_null());
    assert_eq!(
        code(&owner.call("store.list_artifacts", json!({"limit": 0}))),
        json!("ERR_CONTRACT_RULE")
    );
    let none = owner.call("store.list_organs", json!({}));
    assert_eq!(none["result"]["items"], json!([]), "{none}");
    let archived = system.call("store.archive_organ", json!({"artifact_id": "tool-a"}));
    assert!(archived.get("result").is_some(), "archived: {archived}");
    let organs = owner.call("store.list_organs", json!({}));
    assert_eq!(organs["result"]["items"], json!(["tool-a"]), "{organs}");
    let by_owner = owner.call("store.archive_organ", json!({"artifact_id": "tool-b"}));
    assert_eq!(
        by_owner["result"]["artifact_id"],
        json!("tool-b"),
        "the owner may archive: {by_owner}"
    );
    let mut stranger = Client::connect(&home.socket());
    stranger.handshake(None);
    let refused = stranger.call("store.archive_organ", json!({"artifact_id": "tool-b"}));
    assert_eq!(code(&refused), json!("ERR_UNAUTHENTICATED"), "{refused}");
    let restored = system.call("store.restore_organ", json!({"artifact_id": "tool-a"}));
    assert!(restored.get("result").is_some(), "restored: {restored}");
}

/// Appendix C, `POST /api/v1/organs/:id/{enable,disable}`: only the owner turns a part off and on, and while it is off nobody else brings
/// it back.
#[test]
fn only_the_owner_turns_a_part_off_and_on() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let mut owner = owner(&home);
    let manifest = candidate(&home, "tool-a", b"one");
    let stage = json!({"candidate": "tool-a", "manifest": manifest});
    let staged = system.call("store.stage_candidate", stage.clone());
    assert!(staged.get("result").is_some(), "staged: {staged}");
    let tool = json!({"artifact_id": "tool-a"});

    for method in ["store.disable_organ", "store.enable_organ"] {
        let refused = system.call(method, tool.clone());
        assert_eq!(code(&refused), json!("ERR_DENIED"), "{method}: {refused}");
        let nobody = owner.call(method, json!({"artifact_id": "tool-z"}));
        assert_eq!(code(&nobody), json!("ERR_NOT_FOUND"), "{method}: {nobody}");
    }
    let account = json!({
        "organ_id": "tool-a", "organ_kind": "skill_hook", "provenance": "human", "state": "active", "state_since_utc":
        "2026-12-01T10:00:00.000Z", "invocations_30d": 0, "errors_30d": 0, "avg_prompt_tokens": 0, "avg_wall_ms": 0, "last_used_utc": null,
        "installed_sha256": manifest["sha256"],
    });
    let written = system.call("ledger.record_organ", account);
    assert!(written.get("result").is_some(), "account: {written}");
    let mut pin = |is_pinned: bool| {
        let answer = owner.call(
            "ledger.pin_organ",
            json!({"organ_id": "tool-a", "pinned": is_pinned}),
        );
        assert_eq!(answer["result"]["pinned"], json!(is_pinned), "{answer}");
        owner.call("store.disable_organ", tool.clone())
    };
    let pinned = pin(true);
    assert_eq!(code(&pinned), json!("ERR_CONTRACT_RULE"), "{pinned}");
    let off = pin(false);
    assert_eq!(off["result"]["artifact_id"], json!("tool-a"), "{off}");
    let organs = owner.call("store.list_organs", json!({}));
    let one = json!(["tool-a"]);
    assert_eq!(
        (&organs["result"]["items"], &organs["result"]["disabled"]),
        (&one, &one)
    );
    for (method, params) in [
        ("store.restore_organ", tool.clone()),
        ("store.stage_candidate", stage),
    ] {
        let refused = system.call(method, params);
        assert_eq!(code(&refused), json!("ERR_INVALID_TRANSITION"), "{refused}");
    }
    let on = owner.call("store.enable_organ", tool.clone());
    assert_eq!(on["result"]["restored"], json!(true), "{on}");
    let archived = system.call("store.archive_organ", tool);
    assert!(archived.get("result").is_some(), "{archived}");
    let organs = owner.call("store.list_organs", json!({}));
    assert_eq!(
        (&organs["result"]["items"], &organs["result"]["disabled"]),
        (&one, &json!([]))
    );
}

#[test]
fn promotion_needs_a_person_for_every_caller_and_a_wrong_input_is_refused_first() {
    let home = Home::new();
    let _kernel = start(&home);
    let digest = "ab".repeat(32);
    for mut client in [owner(&home), system(&home)] {
        let asked = client.call(
            "store.approve_and_promote",
            json!({"artifact_id": "tool-a", "sha256": digest}),
        );
        assert_eq!(code(&asked), json!("ERR_APPROVAL_REQUIRED"), "{asked}");
        let wrong = client.call(
            "store.approve_and_promote",
            json!({"artifact_id": "tool-a", "sha256": "xyz"}),
        );
        assert_eq!(code(&wrong), json!("ERR_SCHEMA_PATTERN"), "{wrong}");
    }
    let mut stranger = Client::connect(&home.socket());
    stranger.handshake(None);
    let refused = stranger.call(
        "store.approve_and_promote",
        json!({"artifact_id": "tool-a", "sha256": digest}),
    );
    assert_eq!(code(&refused), json!("ERR_UNAUTHENTICATED"), "{refused}");
}

#[test]
fn rollback_and_the_drift_check_work_for_the_owner_after_a_restart() {
    let home = Home::new();
    let mut first = start(&home);
    let version_one = candidate(&home, "tool-d", b"v1");
    let version_two = {
        let mut second = candidate(&home, "tool-d-two", b"v2");
        second["artifact_id"] = json!("tool-d");
        second["version"] = json!("1.0.1");
        second["previous_version"] = json!("1.0.0");
        second["previous_sha256"] = version_one["sha256"].clone();
        second
    };
    let one_digest = system(&home).call(
        "store.stage_candidate",
        json!({"candidate": "tool-d", "manifest": version_one}),
    )["result"]["sha256"]
        .as_str()
        .expect("a digest")
        .to_owned();
    let two_digest = system(&home).call(
        "store.stage_candidate",
        json!({"candidate": "tool-d-two", "manifest": version_two}),
    )["result"]["sha256"]
        .as_str()
        .expect("a digest")
        .to_owned();
    first.stop();
    common::kills::promote(&home, "tool-d", &one_digest);
    common::kills::promote(&home, "tool-d", &two_digest);
    let _restarted = start(&home);
    let mut owner = owner(&home);
    let drift = owner.call("store.check_drift", json!({"artifact_id": "tool-d"}));
    assert_eq!(drift["result"]["drifted"], json!(false), "{drift}");
    let back = owner.call(
        "store.rollback",
        json!({"artifact_id": "tool-d", "sha256": one_digest}),
    );
    assert_eq!(back["result"]["outcome"], json!("rolled_back"), "{back}");
    assert_eq!(
        back["result"]["promoted_sha256"],
        json!(two_digest),
        "the version it moved from: {back}"
    );
    let listed = owner.call("store.list_artifacts", json!({}));
    assert_eq!(
        listed["result"]["items"][0]["current_sha256"],
        json!(one_digest),
        "the pointer moved back: {listed}"
    );
}

/// What the harness wrote by itself needs the switch of its part. A person's own change does not.
#[test]
fn a_candidate_of_the_harness_is_stored_only_while_its_switch_is_on() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let mut grown = candidate(&home, "skill.grown", b"nea");
    grown["origin"] = json!({"kind": "harness", "reference": "case-1"});
    let ask = |command: &str| json!({"command_id": command, "candidate": "skill.grown", "manifest": grown});
    for (evolution, growth) in [(false, false), (true, false)] {
        home.switches(evolution, growth);
        let refused = system.call("store.stage_candidate", ask("cmd-1"));
        assert_eq!(code(&refused), json!("ERR_GROWTH_OFF"), "{refused}");
    }
    let listed = system.call("store.list_artifacts", json!({}));
    assert_eq!(listed["result"]["items"], json!([]), "nothing was stored");
    home.switches(false, true);
    let stored = system.call("store.stage_candidate", ask("cmd-1"));
    assert_eq!(stored["result"]["sha256"], grown["sha256"], "{stored}");
    // A repeat answers what happened, also when the switch is off by now.
    home.switches(false, false);
    assert_eq!(
        system.call("store.stage_candidate", ask("cmd-1"))["result"],
        stored["result"]
    );
    let own = candidate(&home, "skill.own", b"dikh mou");
    let own = json!({"candidate": "skill.own", "manifest": own});
    assert!(
        system
            .call("store.stage_candidate", own)
            .get("result")
            .is_some()
    );
}

/// A change of a part that is live asks the other switch.
#[test]
fn a_change_of_a_live_part_asks_the_switch_for_evolution() {
    let world = common::in_process::World::new();
    let mut system = world.session("system.token");
    let first = candidate(&world.home, "skill.live", b"prwth");
    let stage = |manifest: &Value| json!({"candidate": "skill.live", "manifest": manifest});
    common::in_process::call(&mut system, "store.stage_candidate", stage(&first));
    let digest = first["sha256"].as_str().unwrap();
    world
        .app
        .store
        .artifacts
        .promote("skill.live", digest)
        .unwrap();
    let mut second = candidate(&world.home, "skill.live", b"deuterh");
    second["origin"] = json!({"kind": "harness", "reference": "case-1"});
    second["version"] = json!("1.0.1");
    second["previous_version"] = json!("1.0.0");
    second["previous_sha256"] = json!(digest);
    world.home.switches(false, true);
    let refused = common::in_process::code(&mut system, "store.stage_candidate", stage(&second));
    assert_eq!(refused, "ERR_EVOLUTION_OFF");
    world.home.switches(true, false);
    common::in_process::call(&mut system, "store.stage_candidate", stage(&second));
}
