//! Helpers of the kill tests: a kernel that dies at a named fault point, the proof that it died there, and a store
//! home with staged and promoted versions.

use super::{Client, Home, Kernel, fault_proof, spawn_with_env, wait_for_socket};
use harness_kernel::store_ports::{LedgerBlobIndex, LedgerJournal};
use harness_kernel::troubles::Troubles;
use harness_protocol::canonical::canonical_sha256;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::ExitStatus;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Waits for a kernel to exit, at most two minutes, and returns its status.
pub fn wait_death(kernel: &mut Kernel) -> ExitStatus {
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        if let Ok(Some(status)) = kernel.child.try_wait() {
            return status;
        }
        assert!(
            Instant::now() < deadline,
            "the kernel did not reach its fault point"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// True when the kernel ended by SIGKILL, the only end that a fault point makes (decision 0002).
pub fn killed_at_a_fault_point(status: ExitStatus) -> bool {
    status.signal() == Some(9)
}

/// The value that arms `point` for the call that follows the handshake. A reply is counted from the handshake
/// reply, which is the first.
pub fn armed(point: &str) -> String {
    if point == "kernel.reply.before_send" {
        format!("{point}:2")
    } else {
        format!("{point}:1")
    }
}

/// The number of the visit that kills at `point`: the handshake reply is the first visit of a reply.
pub fn visit_of(point: &str) -> u64 {
    if point == "kernel.reply.before_send" {
        2
    } else {
        1
    }
}

/// A kernel that dies at `point` on the visit that `armed` names, with a marker of its own. The marker is
/// removed first, so that its proof belongs to this kill only.
pub fn doomed_at(home: &Home, point: &str) -> (Kernel, PathBuf) {
    let marker = home.marker(&format!("marker-{point}"));
    let _ = std::fs::remove_file(&marker);
    let armed = armed(point);
    let kernel = spawn_with_env(
        home,
        &[
            ("HARNESS_FAULT", &armed),
            (
                "HARNESS_FAULT_MARKER",
                marker.to_str().expect("a UTF-8 path"),
            ),
        ],
    );
    (kernel, marker)
}

/// The proof of a kill: the point that was hit, the visit that killed, and the pid of the killed kernel.
/// A kill without this proof does not count (decision 0002).
pub fn assert_proof(marker: &Path, point: &str, pid: u32) {
    let proof = fault_proof(marker).unwrap_or_else(|| panic!("{point}: the kill left no proof"));
    assert_eq!(
        proof["fault"],
        json!(point),
        "{point}: the proof names the point"
    );
    assert_eq!(
        proof["count"],
        json!(visit_of(point)),
        "{point}: the proof names the visit"
    );
    assert_eq!(
        proof["pid"],
        json!(pid),
        "{point}: the proof names the killed kernel"
    );
}

/// A system client: the store's artifact methods are the system's (`store.stage_candidate`).
pub fn system(home: &Home) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token("system.token")));
    client
}

/// A one-file candidate under `candidates/<name>`, and its manifest as the store checks it (as in artifacts.rs).
pub fn candidate(home: &Home, name: &str, body: &[u8]) -> Value {
    let folder = home.path().join("candidates").join(name);
    std::fs::create_dir_all(&folder).expect("the candidate folder");
    std::fs::write(folder.join("a.txt"), body).expect("the candidate file");
    let hex: String = Sha256::digest(body)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let file = json!({"path": "a.txt", "sha256": hex, "bytes": body.len(), "executable": false});
    let version = canonical_sha256(&json!([file.clone()]));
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

pub fn store_dir(home: &Home) -> PathBuf {
    home.path().join("store")
}

/// A promotion through the store's own switch, while no kernel runs on the home. The store and the ledger are connected as in the kernel,
/// so the ledger knows which versions were live.
pub fn promote(home: &Home, artifact_id: &str, digest: &str) {
    let ledger = harness_ledger::Ledger::open(
        &home.path().join("state/ledger.sqlite"),
        Arc::new(harness_ledger::SystemClock),
        Arc::new(harness_ledger::RandomIds),
    );
    let ledger = Arc::new(ledger.expect("the ledger opens while no kernel runs"));
    let store = harness_store::Store::open(
        &store_dir(home),
        harness_store::Deps {
            clock: Arc::new(harness_store::SystemClock),
            ids: Arc::new(harness_store::RandomIds),
            journal: Arc::new(LedgerJournal::new(
                Arc::clone(&ledger),
                Arc::new(Troubles::untold()),
            )),
            blob_index: Arc::new(LedgerBlobIndex::new(ledger)),
        },
    )
    .expect("the store opens while no kernel runs");
    store
        .artifacts
        .promote(artifact_id, digest)
        .expect("the version is promoted");
}

/// Stages the candidates as versions of one artifact, and returns their digests.
pub fn stage_versions(
    client: &mut Client,
    home: &Home,
    artifact_id: &str,
    folders: &[(&str, &[u8])],
) -> Vec<String> {
    folders
        .iter()
        .map(|(folder, body)| {
            let manifest = candidate_as(home, folder, artifact_id, body);
            let answer = client.call(
                "store.stage_candidate",
                json!({"candidate": folder, "manifest": manifest.clone()}),
            );
            assert_eq!(
                answer["result"]["sha256"], manifest["sha256"],
                "staged: {answer}"
            );
            manifest["sha256"].as_str().expect("a digest").to_owned()
        })
        .collect()
}

/// A candidate that is one version of `artifact_id`. Its folder is named after the version, not the artifact.
pub fn candidate_as(home: &Home, folder: &str, artifact_id: &str, body: &[u8]) -> Value {
    let mut manifest = candidate(home, folder, body);
    manifest["artifact_id"] = json!(artifact_id);
    manifest
}

/// The artifact's folder in the store, as the store lays it out (`harness-store/src/artifacts/mod.rs`). The store's
/// own path functions are not public, so the tests name the folders here.
pub fn artifact_folder(home: &Home, artifact_id: &str) -> PathBuf {
    store_dir(home).join("artifacts").join(artifact_id)
}

pub fn live_folder(home: &Home, artifact_id: &str) -> PathBuf {
    artifact_folder(home, artifact_id).join("live")
}

/// Sends `method` to a kernel that is armed at `point`, and kills it there.
pub fn killed_at(home: &Home, point: &str, method: &str, params: &Value) {
    killed_as(home, system, point, method, params);
}

/// The same with another caller than the harness itself.
pub fn killed_as(home: &Home, who: fn(&Home) -> Client, point: &str, method: &str, params: &Value) {
    let (mut doomed, marker) = doomed_at(home, point);
    wait_for_socket(&home.socket());
    let mut client = who(home);
    client.send_raw(
        &json!({"jsonrpc": "2.0", "id": "armed", "method": method, "params": params}).to_string(),
    );
    assert!(
        client.read_raw().is_none(),
        "{point}: no answer from a killed kernel"
    );
    assert!(
        killed_at_a_fault_point(wait_death(&mut doomed)),
        "{point}: killed"
    );
    assert_proof(&marker, point, doomed.child.id());
}
