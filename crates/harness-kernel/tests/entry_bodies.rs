//! The body of a session entry lives in the blob store (plan Appendix A, "Session Tree & Search"): it is stored by the
//! same call as the entry, it is read back by the digest that the entry names, and the cleanup keeps it as long as
//! the entry or a copy of it in a fork is there. Evidence stays until a person removes it.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::kills::{armed, assert_proof, doomed_at, killed_at_a_fault_point, wait_death};
use common::{Client, Home, start};
use serde_json::{Value, json};
use std::fs::{self, File};
use std::time::{Duration, SystemTime};

const BODY: &str = "Ο Σίσυφος ανεβαίνει το βουνό · and rolls the stone";

fn system(home: &Home) -> Client {
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    system
}

fn ok(client: &mut Client, method: &str, params: Value) -> Value {
    let answer = client.call(method, params);
    assert!(answer.get("result").is_some(), "{method}: {answer}");
    answer["result"].clone()
}

fn session(client: &mut Client, id: &str, project: Option<&str>) {
    let mut params =
        json!({"session_id": id, "surface": "tui", "mode": "ask", "model_profile": "default"});
    if let Some(project) = project {
        params["project_id"] = json!(project);
    }
    ok(client, "ledger.session_create", params);
}

fn entry(id: &str, session: &str, project: Option<&str>, body: &str) -> Value {
    json!({"entry_id": id, "session_id": session, "parent_entry_id": null, "turn_index": 0, "role": "user",
        "body": body, "project_id": project, "command_id": format!("cmd-{id}")})
}

/// The text of a blob, or the code of the refusal.
fn text_of(client: &mut Client, digest: &Value, project: &str) -> Result<String, String> {
    let answer = client.call(
        "store.get_blob",
        json!({"sha256": digest, "project_id": project}),
    );
    let Some(hex) = answer["result"]["data_hex"].as_str() else {
        return Err(answer["error"]["data"]["code"]
            .as_str()
            .unwrap_or("?")
            .to_owned());
    };
    let bytes: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
        .collect();
    Ok(String::from_utf8(bytes).unwrap())
}

fn hex(text: &str) -> String {
    text.bytes().map(|byte| format!("{byte:02x}")).collect()
}

/// Every row and every file of a blob becomes older than the grace period.
fn age_everything(home: &Home) {
    let ledger = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    for sql in [
        "UPDATE blobs SET created_at = '2020-01-01T00:00:00.000Z'",
        "UPDATE blob_access SET stored_at = '2020-01-01T00:00:00.000Z'",
    ] {
        ledger.execute(sql, []).unwrap();
    }
    let old = SystemTime::now() - Duration::from_secs(60 * 60 * 24 * 365);
    for found in fs::read_dir(home.path().join("store/blobs")).unwrap() {
        let file = File::options().write(true).open(found.unwrap().path());
        file.unwrap().set_modified(old).unwrap();
    }
}

#[test]
fn the_body_of_an_entry_is_read_back_by_its_digest_in_the_project_of_the_entry() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = system(&home);
    session(&mut client, "sess-a", Some("proj-alpha"));
    session(&mut client, "sess-home", None);
    let cases = [
        ("entry-named", "sess-a", Some("proj-alpha"), "proj-alpha"),
        ("entry-by-session", "sess-a", None, "proj-alpha"),
        ("entry-no-project", "sess-home", None, "home"),
    ];
    for (id, of_session, project, reads) in cases {
        let body = format!("{BODY} · {id}");
        let written = ok(
            &mut client,
            "ledger.append_entry",
            entry(id, of_session, project, &body),
        );
        let digest = &written["content_sha256"];
        assert_eq!(text_of(&mut client, digest, reads), Ok(body), "{id}");
        assert_eq!(
            text_of(&mut client, digest, "proj-other"),
            Err("ERR_NOT_FOUND".to_owned()),
            "{id}: another project learns nothing"
        );
    }
}

#[test]
fn the_cleanup_keeps_the_body_of_an_entry_and_evidence_and_takes_what_nothing_names() {
    let home = Home::new();
    let mut first = start(&home);
    let mut client = system(&home);
    session(&mut client, "sess-a", Some("proj-alpha"));
    let written = ok(
        &mut client,
        "ledger.append_entry",
        entry("entry-1", "sess-a", Some("proj-alpha"), BODY),
    );
    ok(
        &mut client,
        "ledger.fork_session",
        json!({"source_id": "sess-a", "at_turn": 0, "new_id": "sess-fork"}),
    );
    let mut stored = |class: &str| {
        let params =
            json!({"project_id": "proj-alpha", "retention_class": class, "data_hex": hex(class)});
        ok(&mut client, "store.put_blob", params)["sha256"].clone()
    };
    let evidence = stored("evidence");
    let garbage = stored("session");
    age_everything(&home);
    first.stop();
    // The first session goes: the copy in the fork keeps the body by itself.
    let ledger = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    let kinds: Vec<String> = ledger
        .prepare("SELECT owner_kind FROM blob_refs WHERE sha256 = ?1 ORDER BY owner_kind")
        .unwrap()
        .query_map([written["content_sha256"].as_str().unwrap()], |row| {
            row.get(0)
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(kinds, ["fork", "snapshot"]);
    drop(ledger);
    let _second = start(&home);
    let mut after = system(&home);
    let digest = &written["content_sha256"];
    assert_eq!(
        text_of(&mut after, digest, "proj-alpha"),
        Ok(BODY.to_owned())
    );
    assert_eq!(
        text_of(&mut after, &evidence, "proj-alpha"),
        Ok("evidence".to_owned())
    );
    assert_eq!(
        text_of(&mut after, &garbage, "proj-alpha"),
        Err("ERR_NOT_FOUND".to_owned())
    );
}

/// A kill at each step between the file and the answer: the entry and its body are both there or both not, and the
/// repeat ends with one entry whose body can be read.
#[test]
fn a_kill_while_an_entry_is_written_never_leaves_an_entry_without_its_body() {
    for point in [
        "store.blob.after_write",
        "store.blob.after_rename",
        "ledger.tx.before_commit",
        "ledger.tx.after_commit",
        "kernel.reply.before_send",
    ] {
        let home = Home::new();
        let mut ready = start(&home);
        session(&mut system(&home), "sess-a", Some("proj-alpha"));
        ready.stop();
        let (mut doomed, marker) = doomed_at(&home, point);
        common::wait_for_socket(&home.socket());
        let mut client = system(&home);
        let params = entry("entry-1", "sess-a", Some("proj-alpha"), BODY);
        let line = json!({"jsonrpc": "2.0", "id": "req-1", "method": "ledger.append_entry", "params": params});
        client.send_raw(&line.to_string());
        assert!(
            killed_at_a_fault_point(wait_death(&mut doomed)),
            "{point} ({})",
            armed(point)
        );
        assert_proof(&marker, point, doomed.child.id());
        let ledger = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
        let count = |sql: &str| -> i64 { ledger.query_row(sql, [], |row| row.get(0)).unwrap() };
        assert_eq!(
            count("SELECT count(*) FROM session_entries"),
            count("SELECT count(*) FROM blobs"),
            "{point}: both or neither"
        );
        drop(ledger);
        let _again = start(&home);
        let mut after = system(&home);
        let written = ok(
            &mut after,
            "ledger.append_entry",
            entry("entry-1", "sess-a", Some("proj-alpha"), BODY),
        );
        let digest = &written["content_sha256"];
        assert_eq!(
            text_of(&mut after, digest, "proj-alpha"),
            Ok(BODY.to_owned()),
            "{point}"
        );
    }
}
