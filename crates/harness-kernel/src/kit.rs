//! The kit for plugins, started by the kernel (plan §12, §10.7, H3, decision D50). The kernel lays out a version from its own store, starts
//! the kit of its own installation on it, and writes down what that has found. Whoever asks names a candidate and cannot send a result.
//!
//! The kit works with a kernel and a home of its own, in a folder that goes with the check. So it can last minutes, and nobody waits for a
//! lock of the store meanwhile.

use crate::app::App;
use crate::errors::KernelError;
use crate::own_program::place::Place;
use crate::own_program::{Over, Program, Starts};
use harness_ledger::evolution::candidates::CandidateRecord;
use rand::random;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::TryLockError;
use std::time::Duration;

const KIT: Program = Program {
    file: "packages/organ-sdk/src/judge.ts",
    starts: Starts::Node,
    who: "the plugin kit",
    code: "ERR_KIT_SILENT",
};
/// The files of the kit. All rules of a check stand in them. The kernel client that it uses only carries its commands to its kernel. No run
/// writes any of these files (decision D55).
const FILES: &str = "packages/organ-sdk/src";
/// It starts the program of a part, in a check and in a run.
const HOST: &str = "packages/organ-sdk/src/host.mjs";
/// The kit ends itself after this time, with everything that it has started.
const LIMIT: Duration = Duration::from_secs(600);
/// So much later the kernel does it.
const LATER: Duration = Duration::from_secs(120);
/// Where its kernel and the programs of macOS are.
const TOOLS: &str = "/usr/bin:/bin";
/// So many failed checks a receipt names. Their number stands beside them.
const MOST_FAILED: usize = 64;
/// The longest reason that a receipt keeps, in letters.
const LONGEST: usize = 1000;

#[derive(Deserialize)]
struct Found {
    checks: Vec<FoundCheck>,
    #[serde(default)]
    negative_total: u32,
    #[serde(default)]
    negative_refused: u32,
}

#[derive(Deserialize)]
struct FoundCheck {
    id: String,
    ok: bool,
    code: Option<String>,
    detail: String,
}

/// The digest of the kit of this installation. With another kit an old receipt says nothing any more.
pub fn digest() -> Result<String, KernelError> {
    let folder = KIT.root()?.join(FILES);
    let read = files_of(&folder).and_then(|files| {
        let mut sum = Sha256::new();
        for path in files {
            let name = path.strip_prefix(&folder).unwrap_or(&path);
            sum.update(name.to_string_lossy().as_bytes());
            sum.update([0]);
            sum.update(Sha256::digest(fs::read(&path)?));
        }
        Ok(sum.finalize())
    });
    let digest = read
        .map_err(|error| KIT.silent(&format!("the plugin kit cannot be read: {}", error.kind())))?;
    Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Every file below the folder in the order of its name. A link is no part of the kit.
fn files_of(folder: &Path) -> io::Result<Vec<PathBuf>> {
    let (mut open, mut files) = (vec![folder.to_owned()], Vec::new());
    while let Some(folder) = open.pop() {
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_dir() {
                open.push(entry.path());
            } else if kind.is_file() {
                files.push(entry.path());
            } else {
                return Err(io::Error::from(io::ErrorKind::InvalidInput));
            }
        }
    }
    files.sort();
    Ok(files)
}

/// The receipt that counts now: one of the kit of this installation. An older one is none, and the kit can be started again.
#[must_use]
pub fn of_now(receipt: Option<&Value>) -> Value {
    let Some(receipt) = receipt else {
        return Value::Null;
    };
    if digest().is_ok_and(|kit| receipt["kit_sha256"] == kit.as_str()) {
        json!({
            "candidate_sha256": receipt["candidate_sha256"],
            "checks_total": receipt["checks_total"], "checks_passed": receipt["checks_passed"],
            "negative_total": receipt["negative_total"], "negative_refused": receipt["negative_refused"],
        })
    } else {
        Value::Null
    }
}

/// Starts the kit on the version of a candidate and returns the receipt, the contract `ConformanceReceipt`. `is_gone` says when nobody
/// waits for it any more.
pub fn check(
    app: &App,
    candidate: &CandidateRecord,
    is_gone: &dyn Fn() -> bool,
) -> Result<Value, KernelError> {
    // Each check starts a kernel and some thirty programs. Two at once would only make both slower.
    let _turn = match app.checking.try_lock() {
        Ok(turn) => turn,
        Err(TryLockError::Poisoned(broken)) => broken.into_inner(),
        Err(TryLockError::WouldBlock) => {
            let why = "another part is being checked now; ask again";
            return Err(KernelError::new(-32002, "ERR_KIT_BUSY", why));
        }
    };
    let kit = digest()?;
    let place = Place::with_a_short_name(&app.home).map_err(|error| KIT.no_place(&error))?;
    let folder = place.path().join("part");
    let (id, version) = (&candidate.artifact_id, &candidate.candidate_sha256);
    lay_out(app, id, version, &folder, &[])?;
    let kernel = std::env::current_exe().map_err(|error| KIT.no_place(&error))?;
    let question = json!({
        "folder": folder, "scratch": place.path(), "kernel": kernel,
        "limit_ms": u64::try_from(LIMIT.as_millis()).unwrap_or(u64::MAX),
    });
    let over = || {
        if app.stopping() {
            Some(Over::KernelStops)
        } else {
            is_gone().then_some(Over::NobodyAsks)
        }
    };
    let said = KIT.ask_in(place, &question, TOOLS, LIMIT + LATER, &over)?;
    if digest()? != kit {
        return Err(KIT.silent("the plugin kit was changed while it worked; ask again"));
    }
    receipt(app, candidate, &kit, &said)
}

/// The files of a version as the store has them, each checked against its digest on the way, without those that `left_out` names. The answer
/// names them for the host.
pub fn lay_out(
    app: &App,
    artifact_id: &str,
    version: &str,
    folder: &Path,
    left_out: &[&str],
) -> Result<Vec<Value>, KernelError> {
    let artifacts = &app.store.artifacts;
    let mut files = artifacts.get_manifest(artifact_id, version)?.files;
    files.retain(|file| !left_out.contains(&&*file.path.0));
    for file in &files {
        let bytes = artifacts.read_file(artifact_id, version, &file.path.0)?;
        let mode = if file.executable { 0o700 } else { 0o600 };
        put(&folder.join(&file.path.0), &bytes, mode).map_err(|error| no_place(&error))?;
    }
    let named = files.iter();
    Ok(named
        .map(|file| json!({"path": file.path, "sha256": file.sha256}))
        .collect())
}

pub fn no_place(error: &io::Error) -> KernelError {
    KIT.no_place(error)
}

/// The Node of this installation, by the name that a sandbox can start.
pub fn node() -> Result<PathBuf, KernelError> {
    KIT.node()
}

/// The program that starts a part. The kit checks a part with this text, so an accepted one works with the same one.
pub fn host() -> Result<String, KernelError> {
    let read = fs::read_to_string(KIT.root()?.join(HOST));
    read.map_err(|error| {
        KIT.silent(&format!(
            "the host of the parts cannot be read: {}",
            error.kind()
        ))
    })
}

fn put(path: &Path, bytes: &[u8], mode: u32) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(folder)?;
    }
    let mut options = OpenOptions::new();
    let mut file = options.write(true).create_new(true).mode(mode).open(path)?;
    file.write_all(bytes)
}

/// What the kit has said, as a receipt about this version. The kernel counts the checks itself.
fn receipt(
    app: &App,
    candidate: &CandidateRecord,
    kit: &str,
    said: &Value,
) -> Result<Value, KernelError> {
    let found: Found = serde_json::from_value(said.clone())
        .ok()
        .filter(|found: &Found| !found.checks.is_empty())
        .ok_or_else(|| KIT.silent("the plugin kit did not say what it has checked"))?;
    let redactor = app.trust.redactor()?;
    let passed = found.checks.iter().filter(|check| check.ok).count();
    let failed: Vec<Value> = found
        .checks
        .iter()
        .filter(|check| !check.ok)
        .take(MOST_FAILED)
        .map(|check| {
            let mut one =
                json!({"check_id": check.id, "detail": reason(&redactor.text(&check.detail))});
            if let Some(code) = &check.code {
                one["code"] = json!(code);
            }
            one
        })
        .collect();
    let mut receipt = json!({
        "receipt_id": format!("conf-{:016x}", random::<u64>()),
        "candidate_id": candidate.candidate_id, "candidate_sha256": candidate.candidate_sha256, "kit_sha256": kit,
        "checks_total": found.checks.len(), "checks_passed": passed,
        "negative_total": found.negative_total, "negative_refused": found.negative_refused,
        "passed": passed == found.checks.len(), "failed": failed, "checked_utc": app.ledger.now(),
    });
    // What the plugin says about itself. A folder that nobody can read as a plugin says nothing.
    for name in ["organ_id", "organ_kind", "version", "manifest_sha256"] {
        if !said[name].is_null() {
            receipt[name] = said[name].clone();
        }
    }
    Ok(receipt)
}

/// One line for a person.
fn reason(text: &str) -> String {
    let line: String = text
        .chars()
        .map(|letter| if letter.is_control() { ' ' } else { letter })
        .take(LONGEST)
        .collect();
    if line.trim().is_empty() {
        "it did not say why".to_owned()
    } else {
        line
    }
}
