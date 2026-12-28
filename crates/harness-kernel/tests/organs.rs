//! The account of skills and other organs through the socket (plan §9.3, §10.7): who writes it, who pins, what a pin protects,
//! and the words that a program compares with.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use serde_json::{Value, json};
use std::os::unix::fs::PermissionsExt;
use std::{fs, path::Path};

fn with_token(home: &Home, token: &str) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token(token)));
    client
}

fn ok(client: &mut Client, method: &str, params: Value) -> Value {
    let answer = client.call(method, params);
    assert!(answer.get("result").is_some(), "{method}: {answer}");
    answer["result"].clone()
}

fn code(answer: &Value) -> &str {
    answer["error"]["data"]["code"]
        .as_str()
        .unwrap_or("no error")
}

fn report(id: &str, state: &str) -> Value {
    json!({"organ_id": id, "organ_kind": "skill_hook", "provenance": "human", "state": state,
        "state_since_utc": "2026-12-01T10:00:00Z", "invocations_30d": 3, "errors_30d": 1, "avg_prompt_tokens": 200,
        "avg_wall_ms": 1500, "last_used_utc": null, "installed_sha256": "ab".repeat(32)})
}

/// A skill in the live folder of the store, as a promotion leaves it. The store keeps the versions beside it.
fn live_skill(home: &Home, id: &str, text: &str) -> std::path::PathBuf {
    let folder = home.path().join("store/artifacts").join(id).join("live");
    fs::create_dir_all(folder.join("references")).unwrap();
    fs::write(folder.join("SKILL.md"), text).unwrap();
    fs::write(folder.join("references/λίστα.md"), "ένα\n").unwrap();
    fs::set_permissions(folder.join("SKILL.md"), fs::Permissions::from_mode(0o640)).unwrap();
    folder
}

fn bytes_and_mode(file: &Path) -> (Vec<u8>, u32) {
    let mode = fs::metadata(file).unwrap().permissions().mode() & 0o7777;
    (fs::read(file).unwrap(), mode)
}

#[test]
fn a_curator_writes_the_account_and_only_the_owner_pins() {
    let home = Home::new();
    let _kernel = start(&home);
    let (mut system, mut owner) = (
        with_token(&home, "system.token"),
        with_token(&home, "owner.token"),
    );
    let stored = ok(
        &mut system,
        "ledger.record_organ",
        report("skill.a", "active"),
    );
    assert_eq!(stored["pinned"], json!(false));
    assert_eq!(stored["state_since_utc"], json!("2026-12-01T10:00:00.000Z"));
    assert_eq!(stored.get("state_before"), None);
    let refused = owner.call("ledger.record_organ", report("skill.a", "stale"));
    assert_eq!(code(&refused), "ERR_DENIED", "{refused}");
    let pin = |pinned: bool| json!({"organ_id": "skill.a", "pinned": pinned});
    let refused = system.call("ledger.pin_organ", pin(true));
    assert_eq!(code(&refused), "ERR_DENIED", "{refused}");
    assert_eq!(
        ok(&mut owner, "ledger.pin_organ", pin(true))["pinned"],
        json!(true)
    );
    // A curator that writes the account again does not take the pin away, and it cannot say anything about it.
    let again = ok(
        &mut system,
        "ledger.record_organ",
        report("skill.a", "stale"),
    );
    assert_eq!(again["pinned"], json!(true));
    // The ledger knows by itself what it was before. A curator has no word about that either.
    assert_eq!(again["state_before"], json!("active"));
    for (member, value) in [
        ("pinned", json!(false)),
        ("state_before", json!("archived")),
    ] {
        let mut with_more = report("skill.a", "stale");
        with_more[member] = value;
        let refused = system.call("ledger.record_organ", with_more);
        assert_ne!(code(&refused), "no error", "{member}: {refused}");
    }
    let page = ok(&mut owner, "ledger.organ_accounts", json!({}));
    assert_eq!(page["items"], json!([again]));
    let unknown = owner.call(
        "ledger.pin_organ",
        json!({"organ_id": "skill.b", "pinned": true}),
    );
    assert_eq!(code(&unknown), "ERR_NOT_FOUND", "{unknown}");
}

#[test]
fn a_pinned_skill_is_not_put_away_and_another_one_comes_back_as_it_was() {
    let home = Home::new();
    let _kernel = start(&home);
    let (mut system, mut owner) = (
        with_token(&home, "system.token"),
        with_token(&home, "owner.token"),
    );
    let folder = live_skill(&home, "skill.a", "---\nname: a\n---\nΑλλαγή με το χέρι\r\n");
    let files = [folder.join("SKILL.md"), folder.join("references/λίστα.md")];
    let before = files.each_ref().map(|file| bytes_and_mode(file));
    ok(
        &mut system,
        "ledger.record_organ",
        report("skill.a", "stale"),
    );
    let id = json!({"artifact_id": "skill.a"});
    let pin = |pinned: bool| json!({"organ_id": "skill.a", "pinned": pinned});
    ok(&mut owner, "ledger.pin_organ", pin(true));
    for client in [&mut system, &mut owner] {
        // With and without a command, because the two ways are checked at different places.
        let plain = client.call("store.archive_organ", id.clone());
        assert_eq!(code(&plain), "ERR_CONTRACT_RULE", "{plain}");
        let named = json!({"artifact_id": "skill.a", "command_id": "cmd-archive"});
        assert_eq!(
            code(&client.call("store.archive_organ", named)),
            "ERR_CONTRACT_RULE"
        );
    }
    assert!(folder.join("SKILL.md").is_file());
    ok(&mut owner, "ledger.pin_organ", pin(false));
    ok(&mut owner, "store.archive_organ", id.clone());
    assert!(!folder.exists());
    // Something that stands where the skill was is not overwritten.
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("SKILL.md"), "κάτι άλλο").unwrap();
    assert_ne!(
        code(&system.call("store.restore_organ", id.clone())),
        "no error"
    );
    assert_eq!(
        fs::read_to_string(folder.join("SKILL.md")).unwrap(),
        "κάτι άλλο"
    );
    fs::remove_dir_all(folder.parent().unwrap()).unwrap();
    ok(&mut system, "store.restore_organ", id);
    assert_eq!(files.each_ref().map(|file| bytes_and_mode(file)), before);
}

#[test]
fn use_comes_from_what_runs_reported() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = with_token(&home, "system.token");
    for (origin, id) in [("user", "skill.a"), ("evolve_trial", "skill.b")] {
        let event = json!({"origin_id": origin, "session_hash": "cd".repeat(32), "project_id": null, "model_id": "m",
            "provider_id": "p", "kind": "task_done", "failure_class": null, "gap_signature": null, "artifact_versions": {},
            "prompt_tokens": null, "cached_tokens": null, "completion_tokens": null, "predicted_tokens": null, "wall_ms": 20,
            "ttft_ms": null, "decode_tps": null, "metadata": {"organs": {"used": [{"part_id": id, "tokens": 40}]}}});
        ok(&mut system, "ledger.record_telemetry", event);
    }
    let since = json!({"since_utc": "2026-01-01T00:00:00Z"});
    let found = ok(&mut system, "ledger.organ_usage", since);
    assert_eq!(found.as_array().unwrap().len(), 1, "{found}");
    assert_eq!(
        (&found[0]["organ_id"], &found[0]["uses"]),
        (&json!("skill.a"), &json!(1))
    );
    assert_eq!(found[0]["avg_prompt_tokens"], json!(40));
}

#[test]
fn a_program_gets_the_words_of_its_texts_with_their_other_forms() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = with_token(&home, "system.token");
    let asked = json!({"texts": ["Οι ΘΎΡΕΣ", "failing_test", ""]});
    let found = ok(&mut system, "tokenizer.tokenize_search", asked);
    let words = |at: usize| -> Vec<&str> {
        let texts = found["texts"].as_array().unwrap();
        let words = texts[at].as_array().unwrap();
        words
            .iter()
            .map(|it| it["word"].as_str().unwrap())
            .collect()
    };
    assert_eq!(words(0), ["οι", "θυρεσ"]);
    assert_eq!(found["texts"][0][0]["is_filler"], json!(true));
    let others = found["texts"][0][1]["others"].as_array().unwrap();
    assert!(others.contains(&json!("θυρα")), "{others:?}");
    assert_eq!(words(1), ["failing", "test"]);
    assert_eq!(words(2), Vec::<&str>::new());
    let many = vec!["a"; 1001];
    let long = vec!["α".repeat(300 * 1024)];
    for wrong in [json!({"texts": many}), json!({"texts": long})] {
        let refused = system.call("tokenizer.tokenize_search", wrong);
        assert_eq!(code(&refused), "ERR_SCHEMA_LENGTH", "{refused}");
    }
    let full = json!({"texts": vec!["a"; 1000]});
    let found = ok(&mut system, "tokenizer.tokenize_search", full);
    assert_eq!(found["texts"].as_array().unwrap().len(), 1000);
}
