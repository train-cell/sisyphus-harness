//! The registry methods of Appendix B that M1.1c brings: `cron.list`, `cron.record_execution`,
//! `memory.list_probation`, `memory.index_sync`, `flags.list`, `profiles.list`, `ideas.list`. Each is checked
//! for its caller, for a parameter it does not have, for a limit or cursor that is wrong, for Greek text, and
//! for a normal call. Lists are read in pages through the socket.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use std::sync::Arc;

use common::{Client, Home, start};
use harness_ledger::Ledger;
use harness_ledger::clock::SystemClock;
use harness_ledger::ids::RandomIds;
use harness_ledger::memory::{self, Layer, NoteDraft};
use serde_json::{Value, json};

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

fn anonymous(home: &Home) -> Client {
    let mut anonymous = Client::connect(&home.socket());
    anonymous.handshake(None);
    anonymous
}

fn code(reply: &Value) -> Value {
    reply["error"]["data"]["code"].clone()
}

fn seed_three_of_each(home: &Home) {
    let mut system = system(home);
    for (name, job) in [
        ("νυχτερινό", "job-a"),
        ("ημερήσιο", "job-b"),
        ("εβδομαδιαίο", "job-c"),
    ] {
        let made = system.call(
            "cron.register",
            json!({"job_id": job, "name": name, "trigger": {"kind": "cron_expression", "expression": "0 2 * * *"}, "missed_run_policy": "skip", "permissions": [], "timezone": "Europe/Athens", "origin_kind": "human", "blueprint_sha256": "ab".repeat(32), "delivery_channel": null, "quiet_hours": null, "next_run_utc": null}),
        );
        assert_eq!(made["result"]["job_id"], json!(job), "registered: {made}");
    }
    for (flag, model) in [
        ("lab.flag_a", "*"),
        ("lab.flag_b", "*"),
        ("lab.flag_c", "model-b"),
    ] {
        let set = system.call(
            "flags.set",
            json!({"flag_id": flag, "model_id": model, "value": {"kind": "switch", "value": true}, "default_value": {"kind": "switch", "value": false}, "proven_benefit": false, "evidence_run_id": null}),
        );
        assert_eq!(set["result"]["flag_id"], json!(flag), "set: {set}");
    }
    for id in ["profile-a", "profile-b", "profile-c"] {
        let staged = system.call(
            "profiles.stage",
            json!({"profile_id": id, "model_id": "model-a", "model_version": "2026-01", "settings": profile_settings()}),
        );
        assert!(staged.get("result").is_some(), "staged: {staged}");
    }
    for (index, summary) in ["Σύνοψη πρώτη", "Σύνοψη δεύτερη", "Σύνοψη τρίτη"]
        .iter()
        .enumerate()
    {
        let added = system.call(
            "ideas.add",
            json!({"source_url": format!("https://example.test/idea-{index}"), "source_version": null, "license": "MIT", "summary": summary}),
        );
        assert!(added.get("result").is_some(), "idea: {added}");
    }
}

/// Reads every page of one list, `limit` at a time, and returns the key of each record.
fn all_pages(client: &mut Client, method: &str, key: &str, limit: u32) -> Vec<String> {
    let mut keys = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let mut params = json!({"limit": limit});
        if let Some(next) = &cursor {
            params["cursor"] = json!(next);
        }
        let page = client.call(method, params);
        assert!(page.get("result").is_some(), "{method}: {page}");
        for item in page["result"]["items"].as_array().expect("items") {
            keys.push(item[key].as_str().expect("a key").to_owned());
        }
        match page["result"]["next_cursor"].as_str() {
            Some(next) => cursor = Some(next.to_owned()),
            None => return keys,
        }
    }
}

#[test]
fn the_registry_lists_read_every_record_once_in_pages() {
    let home = Home::new();
    let _kernel = start(&home);
    seed_three_of_each(&home);
    let mut owner = owner(&home);
    assert_eq!(
        all_pages(&mut owner, "cron.list", "job_id", 2),
        vec!["job-a", "job-b", "job-c"]
    );
    let flags = all_pages(&mut owner, "flags.list", "flag_id", 2);
    assert_eq!(
        flags,
        vec!["lab.flag_a", "lab.flag_b", "lab.flag_c"],
        "one page of two, then one"
    );
    assert_eq!(
        all_pages(&mut owner, "profiles.list", "profile_id", 1).len(),
        3
    );
    let ideas = owner.call("ideas.list", json!({"limit": 10}));
    let summaries: Vec<&str> = ideas["result"]["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|item| item["summary"].as_str().expect("a summary"))
        .collect();
    assert!(
        summaries.contains(&"Σύνοψη τρίτη"),
        "Greek summaries come back as written: {ideas}"
    );
    assert!(ideas["result"]["next_cursor"].is_null());
}

#[test]
fn a_list_refuses_a_wrong_limit_an_unknown_key_a_bad_cursor_and_a_stranger() {
    let home = Home::new();
    let _kernel = start(&home);
    seed_three_of_each(&home);
    let mut owner = owner(&home);
    for limit in [0, 201] {
        let refused = owner.call("cron.list", json!({"limit": limit}));
        assert_eq!(
            code(&refused),
            json!("ERR_CONTRACT_RULE"),
            "limit {limit}: {refused}"
        );
    }
    let typo = owner.call("cron.list", json!({"page": 2}));
    assert_eq!(code(&typo), json!("ERR_SCHEMA_UNKNOWN_FIELD"), "{typo}");
    let bad = owner.call("flags.list", json!({"cursor": "no-line-break"}));
    assert_eq!(code(&bad), json!("ERR_CONTRACT_RULE"), "{bad}");
    let mut stranger = anonymous(&home);
    for method in ["cron.list", "flags.list", "profiles.list", "ideas.list"] {
        let refused = stranger.call(method, json!({}));
        assert_eq!(
            code(&refused),
            json!("ERR_UNAUTHENTICATED"),
            "{method}: {refused}"
        );
    }
}

#[test]
fn a_recorded_cron_execution_is_for_the_system_and_a_repeat_answers_the_first_time() {
    let home = Home::new();
    let _kernel = start(&home);
    seed_three_of_each(&home);
    let params = json!({"job_id": "job-a", "scheduled_utc": "2026-03-29T00:30:00.000Z", "started_utc": "2026-03-29T00:30:00.000Z", "finished_utc": "2026-03-29T00:31:00.000Z", "ok": true, "tokens_used": 42});
    let refused = owner(&home).call("cron.record_execution", params.clone());
    assert_eq!(
        code(&refused),
        json!("ERR_DENIED"),
        "the owner may not record: {refused}"
    );
    let mut system = system(&home);
    let mut params = params;
    params["command_id"] = json!("cmd-exec-1");
    let recorded = system.call("cron.record_execution", params.clone());
    assert_eq!(
        recorded["result"]["status"],
        json!("succeeded"),
        "recorded: {recorded}"
    );
    // A repeat with the same request answers the first time, and changes nothing (decision 0002, "Repeats").
    let again = system.call("cron.record_execution", params.clone());
    assert_eq!(again["result"], recorded["result"], "a repeat: {again}");
    // The same command with other content is a command conflict, and changes nothing.
    let mut other = params.clone();
    other["tokens_used"] = json!(999_999);
    let conflict = system.call("cron.record_execution", other);
    assert_eq!(
        code(&conflict),
        json!("ERR_COMMAND_CONFLICT"),
        "other content under the command: {conflict}"
    );
    // Another command for the same moment finds the moment taken: a conflict too.
    let mut fresh = params;
    fresh
        .as_object_mut()
        .expect("an object")
        .remove("command_id");
    let taken = system.call("cron.record_execution", fresh);
    assert_eq!(
        code(&taken),
        json!("ERR_COMMAND_CONFLICT"),
        "the moment is taken: {taken}"
    );
    let wrong = system.call("cron.record_execution", json!({"job_id": "job-b", "scheduled_utc": "yesterday", "started_utc": "2026-03-29T00:30:00.000Z", "finished_utc": "2026-03-29T00:31:00.000Z", "ok": true, "tokens_used": 0}));
    assert_eq!(code(&wrong), json!("ERR_CONTRACT_RULE"), "{wrong}");
}

#[test]
fn probation_is_listed_for_the_owner_and_the_index_is_synced_by_the_system() {
    let home = Home::new();
    let _kernel = start(&home);
    let ledger = Ledger::open(
        &home.path().join("state").join("ledger.sqlite"),
        Arc::new(SystemClock),
        Arc::new(RandomIds),
    )
    .expect("the ledger opens");
    let waiting = memory::upsert(
        &ledger,
        &NoteDraft {
            rel_path: "notes/καλημέρα.md".into(),
            project_id: "proj-alpha".into(),
            layer: Layer::Semantic,
            title: "Καλημέρα".into(),
            body: "σώμα της σημείωσης".into(),
            tags: vec![],
            valid_from: "2026-12-23T18:00:00.000Z".into(),
            pinned: false,
            ai_visible: true,
            probation: true,
            origin_id: "user".into(),
            evidence: vec![],
            confidence: 0.8,
        },
    )
    .expect("the note is stored");
    drop(ledger);
    let mut owner = owner(&home);
    let listed = owner.call(
        "memory.list_probation",
        json!({"project_id": "proj-alpha", "limit": 5}),
    );
    assert_eq!(
        listed["result"]["items"][0]["note_id"],
        json!(waiting.note_id),
        "{listed}"
    );
    assert_eq!(listed["result"]["items"][0]["title"], json!("Καλημέρα"));
    let refused =
        anonymous(&home).call("memory.list_probation", json!({"project_id": "proj-alpha"}));
    assert_eq!(code(&refused), json!("ERR_UNAUTHENTICATED"), "{refused}");
    let denied = owner.call("memory.index_sync", json!({"project_id": "proj-alpha"}));
    assert_eq!(
        code(&denied),
        json!("ERR_DENIED"),
        "the owner may not sync: {denied}"
    );
    let synced = system(&home).call("memory.index_sync", json!({"project_id": "proj-alpha"}));
    assert_eq!(synced["result"]["indexed"], json!(1), "{synced}");
    assert_eq!(synced["result"]["removed"], json!(0), "{synced}");
}

/// The settings of a model profile: the schema's own example, which is every member of `ProfileSettings`.
fn profile_settings() -> Value {
    let example: Value = serde_json::from_str(include_str!(
        "../../../schemas/examples/model-profile/good/model-profile-unverified-replace.json"
    ))
    .expect("the example is JSON");
    example["value"]["settings"].clone()
}
