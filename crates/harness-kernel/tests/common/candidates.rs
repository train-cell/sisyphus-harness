//! Changes of the harness for the tests: a version in the folder for candidates, and the call that proposes it.

use super::Home;
use harness_protocol::canonical::canonical_sha256;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs;
use std::os::unix::fs::PermissionsExt;

pub type File<'a> = (&'a str, &'a str);

fn hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Writes the files below `candidates/<id>` and gives the manifest of a version that the harness has made.
pub fn written(home: &Home, id: &str, kind: &str, ring: &str, files: &[File<'_>]) -> Value {
    let folder = home.path().join("candidates").join(id);
    let _old = fs::remove_dir_all(&folder);
    let mut listed = Vec::new();
    for (path, text) in files {
        let target = folder.join(path);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(&target, text).unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o644)).unwrap();
        listed.push(json!({"path": path, "sha256": hex(text.as_bytes()), "bytes": text.len(), "executable": false}));
    }
    listed.sort_by_key(|file| file["path"].as_str().unwrap().to_owned());
    json!({
        "artifact_id": id, "kind": kind, "ring": ring, "version": "1.0.0", "sha256": canonical_sha256(&json!(listed)),
        "origin": {"kind": "harness", "reference": "case-1"}, "files": listed,
    })
}

/// The call that proposes the version `new`. Without a version before it, it is a new part.
pub fn wish(id: &str, artifact: &str, old: Option<&str>, new: &str, trial: &str) -> Value {
    let mode = if old.is_some() {
        "repair_optimize"
    } else {
        "organic_growth"
    };
    json!({
        "command_id": format!("cmd-{id}"),
        "trial_id": trial, "cluster_id": "case-1", "artifact_id": artifact, "sha256": new, "baseline_sha256": old,
        "authors": [],
        "contract": {
            "candidate_id": id, "mode": mode, "weakness": "Χάνει τον κλάδο μετά τη σύμπτυξη",
            "change": "Κρατά και τον κλάδο", "expected_fixes": [{"task_id": "follow-up-el", "outcome": "solved"}],
            "expected_risks": [], "expected_cost_delta": null, "expected_time_delta": null,
            "undo": [{"step": 1, "action": "roll back to the version before"}],
        },
        "economics": {
            "candidate_id": id,
            "trial_cost_usd": null, "expected_saving_30d_usd": null, "measured_saving_30d_usd": null,
            "trial_cost_tokens": 120_000, "expected_saving_30d_tokens": 123_000, "measured_saving_30d_tokens": null,
            "trial_cost_minutes": 0.5, "expected_saving_30d_minutes": 2.5, "measured_saving_30d_minutes": null,
        },
    })
}
