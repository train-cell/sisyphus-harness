//! A worker writes an event together with the message that it names, in one call (decision 0002, "What a worker
//! writes"). The files come first, then one transaction, so a kill at any point leaves all of it or nothing.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::kills::{killed_at_a_fault_point, wait_death};
use common::work::{code_of, ok, submitted, system, token_of, worker};
use common::{Client, Home, fault_proof, spawn_with_env, start, wait_for_socket};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::os::unix::fs::PermissionsExt;

const CONTENT: &str = r#"{"role":"assistant","content":"Έτοιμο 🪨"}"#;
const TEXT: &str = "Έτοιμο 🪨";

fn hash(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn says(command: &str) -> Value {
    json!({
        "command_id": command, "run_id": "run-1", "event_type": "status", "payload": {"phase": "answer"},
        "message": {
            "content": CONTENT,
            "entry": {"parent_entry_id": null, "turn_index": 1, "role": "assistant", "body": TEXT}
        }
    })
}

/// The files of the blob store, with the temporary ones.
fn files(home: &Home) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(home.path().join("store/blobs"))
        .unwrap()
        .map(|found| found.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// The events that name a message, without the first events of the run.
fn told(system: &mut Client) -> Vec<Value> {
    let events = ok(system.call("run.events", json!({"run_id": "run-1"})));
    events["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|event| event["payload"].get("message").is_some())
        .cloned()
        .collect()
}

fn text_of(system: &mut Client, digest: &str, project: &str) -> Value {
    system.call(
        "store.get_blob",
        json!({"sha256": digest, "project_id": project}),
    )
}

#[test]
fn a_message_goes_with_its_event_into_the_project_and_the_session_of_the_run() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let token = submitted(&mut system, "run-1");
    let mut worker = worker(&home, &token);
    let written = ok(worker.call("run.append_event", says("say-1")));
    assert_eq!(
        written["message"],
        json!(format!("evidence://{}", hash(CONTENT)))
    );
    let events = told(&mut system);
    assert_eq!(events[0]["payload"]["message"], json!([written["message"]]));
    assert_eq!(events[0]["payload"]["entry_id"], written["entry_id"]);
    for text in [CONTENT, TEXT] {
        let mine = ok(text_of(&mut system, &hash(text), "proj-alpha"));
        let hex: String = text.bytes().map(|byte| format!("{byte:02x}")).collect();
        assert_eq!(mine["data_hex"], json!(hex));
        let other = text_of(&mut system, &hash(text), "proj-other");
        assert_eq!(code_of(&other), "ERR_NOT_FOUND");
    }
    assert_eq!(ok(worker.call("run.append_event", says("say-1"))), written);
    assert_eq!(told(&mut system).len(), 1, "a repeat writes nothing");
}

#[test]
fn a_repeat_gets_its_answer_also_when_no_file_can_be_written() {
    let home = Home::new();
    let _kernel = start(&home);
    let token = submitted(&mut system(&home), "run-1");
    let mut worker = worker(&home, &token);
    let written = ok(worker.call("run.append_event", says("say-1")));
    let folder = home.path().join("store/blobs");
    let allow = |mode: u32| {
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(mode)).unwrap();
    };
    allow(0o500);
    let repeated = worker.call("run.append_event", says("say-1"));
    let new = worker.call("run.append_event", says("say-2"));
    allow(0o700);
    assert_eq!(ok(repeated), written);
    assert!(new.get("error").is_some(), "{new}");
}

#[test]
fn a_refused_message_leaves_no_file() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let token = submitted(&mut system, "run-1");
    let mut worker = worker(&home, &token);
    let change = |path: &str, value: Value| {
        let mut asked = says("say-1");
        *asked.pointer_mut(path).unwrap() = value;
        asked
    };
    let long = "α".repeat((1 << 19) + 1);
    let cases = [
        (
            change("/message/entry/parent_entry_id", json!("entry-of-nobody")),
            "ERR_NOT_FOUND",
        ),
        (
            change("/message/entry/role", json!("king")),
            "ERR_SCHEMA_ENUM",
        ),
        (
            change("/message/content", json!(long)),
            "ERR_BLOB_TOO_LARGE",
        ),
        (
            change("/message/entry/body", json!(long)),
            "ERR_BLOB_TOO_LARGE",
        ),
        (
            change("/message", json!({"project_id": "proj-other"})),
            "ERR_SCHEMA_UNKNOWN_FIELD",
        ),
        (
            change(
                "/message/entry",
                json!({"session_id": "sess-8", "turn_index": 1, "role": "user", "body": "x"}),
            ),
            "ERR_SCHEMA_UNKNOWN_FIELD",
        ),
        (
            change("/payload", json!({"entry_id": "entry-1"})),
            "ERR_CONTRACT_RULE",
        ),
    ];
    for (asked, code) in cases {
        let refused = worker.call("run.append_event", asked);
        assert_eq!(code_of(&refused), code, "{refused}");
    }
    assert_eq!(files(&home), Vec::<String>::new());
    assert!(told(&mut system).is_empty());
}

#[test]
fn a_kill_at_any_point_leaves_the_whole_message_or_nothing_of_it() {
    // The visit that kills (the session and the run are two commits before), and whether the message is kept then.
    let points = [
        ("store.blob.after_write", 1, false),
        ("store.blob.after_rename", 1, false),
        ("ledger.tx.before_commit", 3, false),
        ("ledger.tx.after_commit", 3, true),
    ];
    for (point, visit, kept) in points {
        let home = Home::new();
        let marker = home.marker("marker");
        let armed = format!("{point}:{visit}");
        let mut doomed = spawn_with_env(
            &home,
            &[
                ("HARNESS_FAULT", &armed),
                ("HARNESS_FAULT_MARKER", marker.to_str().unwrap()),
            ],
        );
        wait_for_socket(&home.socket());
        let token = submitted(&mut system(&home), "run-1");
        let mut old = worker(&home, &token);
        old.send_raw(
            &json!({"jsonrpc": "2.0", "id": "armed", "method": "run.append_event", "params": says("say-1")})
                .to_string(),
        );
        assert!(old.read_raw().is_none(), "{point}: no answer");
        assert!(killed_at_a_fault_point(wait_death(&mut doomed)), "{point}");
        let proof = fault_proof(&marker).expect("a proof of the kill");
        assert_eq!(
            (&proof["fault"], &proof["count"]),
            (&json!(point), &json!(visit))
        );

        let _kernel = start(&home);
        let mut system = system(&home);
        let events = told(&mut system);
        assert_eq!(events.len(), usize::from(kept), "{point}");
        let found = [CONTENT, TEXT].map(|text| {
            let answer = text_of(&mut system, &hash(text), "proj-alpha");
            answer.get("result").is_some()
        });
        assert_eq!(found, [kept, kept], "{point}: the texts");

        // The next worker says it again, and it is there once.
        let taken = system.call(
            "run.take_over",
            json!({"command_id": "t", "run_id": "run-1"}),
        );
        let mut next = worker(&home, &token_of(&taken));
        if !kept {
            ok(next.call("run.append_event", says("say-1")));
        }
        assert_eq!(told(&mut system).len(), 1, "{point}");
        let mut expected = [hash(CONTENT), hash(TEXT)];
        expected.sort();
        assert_eq!(files(&home), expected, "{point}: no temporary file stays");
    }
}
