//! `store.put_blob`: content goes into the store folder once per digest, and the ledger row that names it and
//! the project's right to it are in the ledger. Each refusal is tested through the socket.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use harness_ledger::{Ledger, RandomIds, SystemClock};
use serde_json::{Value, json};
use std::sync::Arc;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn owner(home: &Home) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token("owner.token")));
    client
}

fn code_of(answer: &Value) -> String {
    answer["error"]["data"]["code"]
        .as_str()
        .unwrap_or("no code")
        .to_owned()
}

fn ledger(home: &Home) -> Ledger {
    Ledger::open(
        &home.path().join("state").join("ledger.sqlite"),
        Arc::new(SystemClock),
        Arc::new(RandomIds),
    )
    .expect("the ledger opens beside the kernel")
}

#[test]
fn a_blob_is_stored_once_and_the_ledger_names_it_for_its_project() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = owner(&home);
    let content = "Τι κάνει το script «backup.sh»; μόνο εξήγηση"
        .as_bytes()
        .to_vec();
    let put = json!({"project_id": "proj-alpha", "retention_class": "session", "data_hex": hex(&content)});
    let first = client.call("store.put_blob", put.clone());
    let second = client.call("store.put_blob", put);
    assert_eq!(
        first["result"], second["result"],
        "the same content answers the same"
    );
    let digest = first["result"]["sha256"]
        .as_str()
        .expect("a digest")
        .to_owned();
    assert_eq!(first["result"]["bytes"], json!(content.len()));
    let file = home.path().join("store").join("blobs").join(&digest);
    assert_eq!(
        std::fs::read(&file).expect("the file is in the store"),
        content
    );
    let record = harness_ledger::blobs::get(&ledger(&home), &digest, "proj-alpha")
        .expect("the ledger names the blob for its project");
    assert_eq!(
        record.bytes,
        i64::try_from(content.len()).expect("a length")
    );
    assert_eq!(record.retention_class, "session");
}

#[test]
fn a_bad_blob_request_is_refused_and_stores_nothing() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = owner(&home);
    let odd = client.call(
        "store.put_blob",
        json!({"project_id": "proj-alpha", "retention_class": "session", "data_hex": "abc"}),
    );
    assert_eq!(
        odd["error"]["code"],
        json!(-32602),
        "an odd hex text is refused: {odd}"
    );
    let unknown = client.call(
        "store.put_blob",
        json!({"project_id": "proj-alpha", "retention_class": "forever", "data_hex": "00"}),
    );
    assert_eq!(
        unknown["error"]["code"],
        json!(-32602),
        "an unknown class is refused: {unknown}"
    );
    let big = "00".repeat((1 << 20) + 1);
    let large = client.call(
        "store.put_blob",
        json!({"project_id": "proj-alpha", "retention_class": "temporary", "data_hex": big}),
    );
    assert_eq!(code_of(&large), "ERR_BLOB_TOO_LARGE", "answer {large}");
    assert_eq!(large["error"]["code"], json!(-32004));
    let blobs = home.path().join("store").join("blobs");
    let count = std::fs::read_dir(&blobs)
        .map(|entries| entries.count())
        .unwrap_or(0);
    assert_eq!(count, 0, "nothing was stored by the refused requests");
}

#[test]
fn a_false_project_claim_is_denied_and_a_worker_cannot_store() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = owner(&home);
    let claimed = client.call_with(json!({
        "jsonrpc": "2.0",
        "id": "claim-blob",
        "method": "store.put_blob",
        "params": {"project_id": "proj-alpha", "retention_class": "session", "data_hex": "00"},
        "caller": {"principal": {"kind": "owner", "id": "owner"}, "project_id": "proj-other"}
    }));
    assert_eq!(code_of(&claimed), "ERR_DENIED", "answer {claimed}");
    let mut anonymous = Client::connect(&home.socket());
    anonymous.handshake(None);
    let none = anonymous.call(
        "store.put_blob",
        json!({"project_id": "proj-alpha", "retention_class": "session", "data_hex": "00"}),
    );
    assert_eq!(code_of(&none), "ERR_UNAUTHENTICATED", "answer {none}");
}
