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
            json!({"job_id": job, "name": name, "trigger": {"kind": "cron_expression", "expression": "0 2 * * *"}, "missed_run_policy": "skip", "permissions": [], "timezone": "Europe/Athens", "origin_kind": "human", "blueprint_sha256": "ab".repeat(32), "delivery_channel": null, "quiet_hours": null, "next_run_utc": MOMENT}),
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

/// The planned moment of the seeded jobs, and the one after it.
const MOMENT: &str = "2026-03-29T00:30:00.000Z";
const NEXT: &str = "2026-03-30T00:30:00.000Z";

/// A report about `MOMENT` of job-a with more members.
fn report(more: Value) -> Value {
    let mut report =
        json!({"job_id": "job-a", "scheduled_utc": MOMENT, "at_utc": "2026-03-29T00:31:00.000Z"});
    for (key, value) in more.as_object().expect("an object") {
        report[key] = value.clone();
    }
    report
}

#[test]
fn a_recorded_cron_execution_is_for_the_system_and_a_repeat_answers_the_first_time() {
    let home = Home::new();
    let _kernel = start(&home);
    seed_three_of_each(&home);
    let begin =
        report(json!({"status": "running", "next_run_utc": NEXT, "command_id": "cmd-exec-1"}));
    let refused = owner(&home).call("cron.record_execution", begin.clone());
    assert_eq!(
        code(&refused),
        json!("ERR_DENIED"),
        "the owner may not record: {refused}"
    );
    let mut system = system(&home);
    let recorded = system.call("cron.record_execution", begin.clone());
    assert_eq!(
        recorded["result"]["status"],
        json!("running"),
        "recorded: {recorded}"
    );
    // A repeat with the same request answers the first time, and changes nothing (decision 0002, "Repeats").
    let again = system.call("cron.record_execution", begin.clone());
    assert_eq!(again["result"], recorded["result"], "a repeat: {again}");
    // The same command with other content is a command conflict, and changes nothing.
    let mut other = begin.clone();
    other["next_run_utc"] = json!(null);
    let conflict = system.call("cron.record_execution", other);
    assert_eq!(
        code(&conflict),
        json!("ERR_COMMAND_CONFLICT"),
        "other content under the command: {conflict}"
    );
    // Another command for the same moment finds the moment taken: a conflict too.
    let mut fresh = begin;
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
}

#[test]
fn an_execution_is_begun_taken_over_and_ended_and_the_owner_reads_it() {
    let home = Home::new();
    let _kernel = start(&home);
    seed_three_of_each(&home);
    let mut system = system(&home);
    let mut step = |more: Value| system.call("cron.record_execution", report(more));
    let begun = step(json!({"status": "running", "next_run_utc": NEXT, "summary": {"missed": 2}}));
    assert_eq!(begun["result"]["lease_epoch"], json!(0), "{begun}");
    let taken = step(json!({"status": "running", "lease_epoch": 0}));
    assert_eq!(taken["result"]["lease_epoch"], json!(1), "{taken}");
    let late = step(json!({"status": "succeeded", "lease_epoch": 0, "tokens_used": 5}));
    assert_eq!(code(&late), json!("ERR_STALE_LEASE"), "{late}");
    let ended = step(
        json!({"status": "failed", "lease_epoch": 1, "tokens_used": null,
        "delivery_status": "queued", "summary": {"text": "ο δίσκος ήταν γεμάτος"}}),
    );
    let ended = &ended["result"];
    assert_eq!(ended["status"], json!("failed"), "{ended}");
    assert_eq!(ended["tokens_used"], json!(null), "unknown is not zero");
    assert_eq!(
        ended["summary"],
        json!({"missed": 2, "text": "ο δίσκος ήταν γεμάτος"})
    );
    let skipped = system.call(
        "cron.record_execution",
        json!({"job_id": "job-b", "scheduled_utc": MOMENT, "at_utc": MOMENT, "status": "skipped_quiet",
            "next_run_utc": NEXT}),
    );
    assert_eq!(
        skipped["result"]["finished_utc"],
        json!(MOMENT),
        "{skipped}"
    );
    let mut owner = owner(&home);
    let mut history = |more: Value| {
        let mut asked = json!({"job_id": "job-a"});
        for (key, value) in more.as_object().expect("an object") {
            asked[key] = value.clone();
        }
        owner.call("cron.history", asked)
    };
    assert_eq!(history(json!({}))["result"], json!([ended]));
    assert_eq!(history(json!({"status": "succeeded"}))["result"], json!([]));
    assert_eq!(
        history(json!({"before_utc": MOMENT, "limit": 5}))["result"],
        json!([])
    );
    for wrong in [
        json!({"limit": 0}),
        json!({"limit": 1001}),
        json!({"before_utc": "χθες"}),
    ] {
        let refused = history(wrong.clone());
        assert_eq!(
            code(&refused),
            json!("ERR_CONTRACT_RULE"),
            "{wrong}: {refused}"
        );
    }
}

#[test]
fn a_report_that_says_more_or_less_than_its_step_is_refused_and_changes_nothing() {
    let home = Home::new();
    let _kernel = start(&home);
    seed_three_of_each(&home);
    let mut system = system(&home);
    for (wrong, at) in [
        (json!({"status": "running"}), "/next_run_utc"),
        (
            json!({"status": "running", "next_run_utc": NEXT, "tokens_used": 1}),
            "/tokens_used",
        ),
        (
            json!({"status": "running", "next_run_utc": MOMENT}),
            "/next_run_utc",
        ),
        (
            json!({"status": "running", "next_run_utc": "αύριο"}),
            "/next_run_utc",
        ),
        (
            json!({"status": "succeeded", "next_run_utc": NEXT}),
            "/status",
        ),
        (
            json!({"status": "running", "lease_epoch": 0, "next_run_utc": NEXT}),
            "/next_run_utc",
        ),
        (
            json!({"status": "running", "lease_epoch": 0, "summary": {}}),
            "/summary",
        ),
        (
            json!({"status": "running", "next_run_utc": NEXT, "at_utc": "2026-03-29T00:29:00.000Z"}),
            "/at_utc",
        ),
        (
            json!({"status": "running", "next_run_utc": NEXT, "scheduled_utc": "yesterday"}),
            "/scheduled_utc",
        ),
    ] {
        let refused = system.call("cron.record_execution", report(wrong.clone()));
        assert_eq!(
            code(&refused),
            json!("ERR_CONTRACT_RULE"),
            "{wrong}: {refused}"
        );
        let message = refused["error"]["message"].as_str().unwrap_or_default();
        assert!(
            message.starts_with(&format!("{at}: ")),
            "{wrong}: {refused}"
        );
    }
    let unknown = report(json!({"status": "done", "next_run_utc": NEXT}));
    let unknown = system.call("cron.record_execution", unknown);
    assert_eq!(unknown["error"]["code"], json!(-32602), "{unknown}");
    let history = system.call("cron.history", json!({"job_id": "job-a"}));
    assert_eq!(history["result"], json!([]));
}

#[test]
fn a_job_is_asked_for_now_by_the_owner_and_a_resume_brings_its_new_plan() {
    let home = Home::new();
    let _kernel = start(&home);
    seed_three_of_each(&home);
    let mut owner = owner(&home);
    let far = "2999-01-01T00:00:00.000Z";
    let mut job = |method: &str, more: Value| {
        let mut asked = json!({"job_id": "job-a"});
        for (key, value) in more.as_object().expect("an object") {
            asked[key] = value.clone();
        }
        owner.call(method, asked)
    };
    job("cron.pause", json!({}));
    let paused = job("cron.trigger_now", json!({}));
    assert_eq!(code(&paused), json!("ERR_INVALID_TRANSITION"), "{paused}");
    let resumed = job("cron.resume", json!({"next_run_utc": far}));
    assert_eq!(resumed["result"]["next_run_utc"], json!(far), "{resumed}");
    let asked = job("cron.trigger_now", json!({"command_id": "cmd-now-1"}));
    let due = asked["result"]["next_run_utc"].clone();
    assert!(due.as_str().is_some_and(|due| due < far), "{asked}");
    let twice = job("cron.trigger_now", json!({}));
    assert_eq!(twice["result"]["next_run_utc"], due, "it is due already");
    let nobody = owner.call("cron.trigger_now", json!({"job_id": "job-none"}));
    assert_eq!(code(&nobody), json!("ERR_NOT_FOUND"), "{nobody}");
}

/// The clock was an hour ahead, the job ran, and then the clock was set right. The next moment of the schedule is then one that has
/// its run already. It gets no second one, and the job must not wait for it for ever.
#[test]
fn a_plan_that_comes_back_to_a_moment_with_a_run_goes_on_behind_it() {
    let home = Home::new();
    let _kernel = start(&home);
    seed_three_of_each(&home);
    let mut system = system(&home);
    let mut step = |more: Value| system.call("cron.record_execution", report(more));
    let begin = json!({"status": "running", "next_run_utc": NEXT});
    step(begin.clone());
    let end = step(json!({"status": "succeeded", "lease_epoch": 0}));
    assert_eq!(end["result"]["status"], json!("succeeded"), "{end}");
    let resume = json!({"job_id": "job-a", "next_run_utc": MOMENT});
    let resumed = owner(&home).call("cron.resume", resume.clone());
    assert_eq!(resumed["result"]["next_run_utc"], json!(MOMENT));
    for status in ["running", "skipped_missed"] {
        let mut again = begin.clone();
        again["status"] = json!(status);
        let refused = step(again);
        assert_eq!(code(&refused), json!("ERR_COMMAND_CONFLICT"), "{refused}");
        let jobs = owner(&home).call("cron.list", json!({"limit": 10}));
        assert_eq!(jobs["result"]["items"][0]["next_run_utc"], json!(NEXT));
        owner(&home).call("cron.resume", resume.clone());
    }
    let mut begun = begin;
    begun["scheduled_utc"] = json!(NEXT);
    begun["at_utc"] = json!(NEXT);
    begun["next_run_utc"] = json!(null);
    let begun = step(begun);
    assert_eq!(begun["result"]["scheduled_utc"], json!(NEXT), "{begun}");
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
