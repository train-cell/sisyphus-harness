//! The kit for plugins, started by the kernel (plan §12, §10.7, H3, decision D50). The kernel lays out a version from its own store, starts
//! the kit of its own installation on it, and writes down what that has found. Whoever asks names a candidate and cannot send a result.
//!
//! The kit works with a kernel and a home of its own, in a folder that goes with the check. So it can last minutes, and nobody waits for a
//! lock of the store meanwhile.
//!
//! A change of the core is no plugin, so the kit has nothing to say about it. It has a judge of its own, `harness_eval.core`, which the kernel
//! starts in the same way and whose answer becomes the same receipt (decision D58).

use crate::app::App;
use crate::core_base::is_core;
use crate::errors::KernelError;
use crate::own_program::place::Place;
use crate::own_program::{Over, Program, Starts};
use harness_ledger::evolution::candidates::CandidateRecord;
use harness_protocol::contracts_generated::artifact_generated::ArtifactManifest;
use rand::random;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, TryLockError};
use std::time::Duration;

const KIT: Program = Program {
    file: "packages/organ-sdk/src/judge.ts",
    starts: Starts::Node,
    who: "the plugin kit",
    code: "ERR_KIT_SILENT",
};
/// It starts the program of a part, in a check and in a run.
const HOST: &str = "packages/organ-sdk/src/host.mjs";
const CORE: Program = Program {
    file: "python/harness_eval/core/__main__.py",
    starts: Starts::Python("harness_eval.core"),
    who: "the judge of the core",
    code: "ERR_KIT_SILENT",
};
/// Which of the two judges a version.
struct Judge {
    program: Program,
    /// The folders and files with everything that its answer depends on, beside the code that is judged. The kernel client that the kit uses only carries its commands to its kernel, and
    /// the judge of the core starts the check script of the base. No run writes any of these files (decision D55).
    rules: &'static [&'static str],
    /// It ends itself after this time, with everything that it has started.
    limit: Duration,
    /// Each check starts a kernel and some thirty programs, or all the tests. Two at once would only make both slower.
    turn: fn(&App) -> &Mutex<()>,
}
const OF_A_PLUGIN: Judge = Judge {
    program: KIT,
    rules: &["packages/organ-sdk/src"],
    limit: Duration::from_secs(600),
    turn: |app| &app.checking,
};
const OF_THE_CORE: Judge = Judge {
    program: CORE,
    rules: &[
        "python/harness_eval",
        // The judge loads the contracts with its own parts, before any wall stands.
        "python/harness_protocol",
        "scripts",
        "policy",
        // The settings and the libraries of the tests and of the steps that read, and what each test loads first.
        "conftest.py",
        "pyproject.toml",
        "uv.lock",
        "vitest.config.cts",
        "package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        "tsconfig.base.json",
        "tsconfig.json",
        "biome.json",
        "Cargo.toml",
        "Cargo.lock",
        "clippy.toml",
        "rustfmt.toml",
        "packages/testkit/src",
    ],
    limit: Duration::from_secs(3 * 3_600),
    turn: |app| &app.checking_core,
};
/// Python leaves its own form of a file there, and that says nothing new.
const REMEMBERED: &str = "__pycache__";
/// So much later than its limit the kernel ends a judge.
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
    /// The commit that a change of the core was judged on. This and the next seven only the judge of the core says.
    base_commit: Option<String>,
    /// Old tests that work in a check.
    judged: Option<u32>,
    /// Those that cannot, the names of the first of them, and the files among them that know most of the changed code.
    not_judged: Option<u32>,
    not_judged_tests: Option<Vec<String>>,
    near_not_judged: Option<Vec<String>>,
    /// The new lines that no new test asks about, by a small mistake that nobody has noticed.
    not_noticed: Option<Vec<String>>,
    /// How many of these mistakes only old tests notice, and which files those are.
    known_before: Option<Value>,
    /// The languages whose tests nobody has started.
    not_run: Option<Value>,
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

impl Judge {
    fn of(version: &ArtifactManifest) -> &'static Self {
        if is_core(version) {
            &OF_THE_CORE
        } else {
            &OF_A_PLUGIN
        }
    }

    fn is_for_the_core(&self) -> bool {
        self.program.file == CORE.file
    }

    /// Whether this receipt is one that it writes, with rules of this digest.
    fn has_said(&self, receipt: &Value, digest: &str) -> bool {
        let is_whole = receipt["base_commit"].is_string() || !self.is_for_the_core();
        receipt["kit_sha256"] == digest && is_whole
    }

    /// The digest of its rules in this installation. With other rules an old receipt says nothing any more.
    fn digest(&self) -> Result<String, KernelError> {
        let root = self.program.root()?;
        let folders = self.rules.iter().map(|folder| root.join(folder));
        let read = folders
            .map(|folder| files_of(&folder))
            .collect::<io::Result<Vec<_>>>()
            .and_then(|files| {
                let mut sum = Sha256::new();
                for path in files.iter().flatten() {
                    let name = path.strip_prefix(&root).unwrap_or(path);
                    sum.update(name.to_string_lossy().as_bytes());
                    sum.update([0]);
                    sum.update(Sha256::digest(fs::read(path)?));
                }
                Ok(sum.finalize())
            });
        let digest = read.map_err(|error| {
            let (who, why) = (self.program.who, error.kind());
            self.program.silent(&format!("{who} cannot be read: {why}"))
        })?;
        Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
    }
}

/// Every file below the folder in the order of its name, or the one file that has this name. A link is no part of the rules.
fn files_of(folder: &Path) -> io::Result<Vec<PathBuf>> {
    if fs::symlink_metadata(folder)?.is_file() {
        return Ok(vec![folder.to_owned()]);
    }
    let (mut open, mut files) = (vec![folder.to_owned()], Vec::new());
    while let Some(folder) = open.pop() {
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_dir() {
                if entry.file_name() != REMEMBERED {
                    open.push(entry.path());
                }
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

/// The receipt that counts now: one of a judge of this installation. An older one is none, and the judge can be started again. Only the kernel
/// writes a receipt, and it asks the judge of that kind of version, so here either of the two may have said it. One about a change of the core
/// says on which commit the change was judged, or nobody knows what it has compared.
#[must_use]
pub fn of_now(receipt: Option<&Value>) -> Value {
    let Some(receipt) = receipt else {
        return Value::Null;
    };
    let is_of_now = |judge: &Judge| {
        let digest = judge.digest();
        digest.is_ok_and(|digest| judge.has_said(receipt, &digest))
    };
    if [&OF_A_PLUGIN, &OF_THE_CORE].into_iter().any(is_of_now) {
        json!({
            "candidate_sha256": receipt["candidate_sha256"],
            "checks_total": receipt["checks_total"], "checks_passed": receipt["checks_passed"],
            "negative_total": receipt["negative_total"], "negative_refused": receipt["negative_refused"],
        })
    } else {
        Value::Null
    }
}

/// Lets the judge of its kind look at the version of a candidate and returns the receipt, the contract `ConformanceReceipt`. `is_gone` says
/// when nobody waits for it any more.
pub fn check(
    app: &App,
    candidate: &CandidateRecord,
    is_gone: &dyn Fn() -> bool,
) -> Result<Value, KernelError> {
    let (id, version) = (&*candidate.artifact_id, &*candidate.candidate_sha256);
    let judge = Judge::of(&app.store.artifacts.get_manifest(id, version)?);
    let program = &judge.program;
    let _turn = match (judge.turn)(app).try_lock() {
        Ok(turn) => turn,
        Err(TryLockError::Poisoned(broken)) => broken.into_inner(),
        Err(TryLockError::WouldBlock) => {
            let why = "another part is being checked now; ask again";
            return Err(KernelError::new(-32002, "ERR_KIT_BUSY", why));
        }
    };
    let rules = judge.digest()?;
    let is_code = judge.is_for_the_core();
    let place = if is_code {
        Place::for_the_code(&app.home)
    } else {
        Place::with_a_short_name(&app.home)
    };
    let place = place.map_err(|error| program.no_place(&error))?;
    let kernel = std::env::current_exe().map_err(|error| program.no_place(&error))?;
    let folder = place.path().join("part");
    let files = lay_out(app, id, version, &folder, &[])?;
    let mut question = json!({
        "folder": folder, "scratch": place.path(), "kernel": kernel,
        "limit_ms": u64::try_from(judge.limit.as_millis()).unwrap_or(u64::MAX),
    });
    if is_code {
        let old = place.path().join("old");
        let before = match &candidate.baseline_sha256 {
            Some(base) => lay_out(app, id, base, &old, &[])?,
            None => Vec::new(),
        };
        question["new"] = laid(&folder, &files);
        question["old"] = laid(&old, &before);
    }
    let over = || {
        if app.stopping() {
            Some(Over::KernelStops)
        } else {
            is_gone().then_some(Over::NobodyAsks)
        }
    };
    let said = program.ask_in(place, &question, TOOLS, judge.limit + LATER, &over)?;
    if judge.digest()? != rules {
        let who = program.who;
        return Err(program.silent(&format!("{who} was changed while it worked; ask again")));
    }
    receipt(app, candidate, judge, &rules, &said)
}

/// A version for the judge of the core: where its files lie, and which they are.
fn laid(folder: &Path, files: &[Value]) -> Value {
    json!({"folder": folder, "paths": files.iter().map(|file| &file["path"]).collect::<Vec<_>>()})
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
    judge: &Judge,
    rules: &str,
    said: &Value,
) -> Result<Value, KernelError> {
    let program = &judge.program;
    let redactor = app.trust.redactor()?;
    // Every reason that the kernel keeps or tells goes through here, whichever judge has said it.
    let told = |text: &str| reason(&without_the_home(&redactor.text(text)));
    // A judge that names an error has no result, whatever stands beside it.
    if !said["error"].is_null() {
        let why = told(said["detail"].as_str().unwrap_or_default());
        return Err(program.silent(&format!("{}: {why}", program.who)));
    }
    let found: Found = serde_json::from_value(said.clone())
        .ok()
        .filter(|found: &Found| !found.checks.is_empty())
        .ok_or_else(|| {
            program.silent(&format!("{} did not say what it has checked", program.who))
        })?;
    let passed = found.checks.iter().filter(|check| check.ok).count();
    let failed: Vec<Value> = found
        .checks
        .iter()
        .filter(|check| !check.ok)
        .take(MOST_FAILED)
        .map(|check| {
            let mut one = json!({"check_id": check.id, "detail": told(&check.detail)});
            if let Some(code) = &check.code {
                one["code"] = json!(code);
            }
            one
        })
        .collect();
    let mut receipt = json!({
        "receipt_id": format!("conf-{:016x}", random::<u64>()),
        "candidate_id": candidate.candidate_id, "candidate_sha256": candidate.candidate_sha256, "kit_sha256": rules,
        "checks_total": found.checks.len(), "checks_passed": passed,
        "negative_total": found.negative_total, "negative_refused": found.negative_refused,
        "passed": passed == found.checks.len(), "failed": failed, "checked_utc": app.ledger.now(),
    });
    if let Some(commit) = &found.base_commit {
        receipt["base_commit"] = json!(commit);
    } else if judge.is_for_the_core() {
        let why = "the judge of the core did not say on which commit it has judged";
        return Err(program.silent(why));
    }
    for (name, count) in [("judged", found.judged), ("not_judged", found.not_judged)] {
        if let Some(count) = count {
            receipt[name] = json!(count);
        }
    }
    for (list, lines) in [
        ("not_judged_tests", &found.not_judged_tests),
        ("near_not_judged", &found.near_not_judged),
        ("not_noticed", &found.not_noticed),
    ] {
        if let Some(lines) = lines {
            receipt[list] = lines.iter().map(|line| told(line)).collect();
        }
    }
    for (name, value) in [
        ("known_before", &found.known_before),
        ("not_run", &found.not_run),
    ] {
        if let Some(value) = value {
            receipt[name] = value.clone();
        }
    }
    // What the plugin says about itself. A folder that nobody can read as a plugin says nothing.
    for name in ["organ_id", "organ_kind", "version", "manifest_sha256"] {
        if !said[name].is_null() {
            receipt[name] = said[name].clone();
        }
    }
    Ok(receipt)
}

/// The home folder has the name of the person in it, so a reason calls it `~`, as a shell does.
fn without_the_home(text: &str) -> String {
    let Some(named) = std::env::home_dir().filter(|home| home.parent().is_some()) else {
        return text.to_owned();
    };
    let real = named.canonicalize().unwrap_or_else(|_| named.clone());
    [real, named].iter().fold(text.to_owned(), |text, home| {
        text.replace(&*home.to_string_lossy(), "~")
    })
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

#[cfg(test)]
mod tests {
    use super::*;

    /// With another library a test can end in another way, so a receipt from before says nothing any more.
    #[test]
    fn the_settings_and_the_libraries_of_each_language_are_among_the_rules_of_the_core() {
        let each = [
            ["Cargo.toml", "Cargo.lock"],
            ["pyproject.toml", "uv.lock"],
            ["pnpm-workspace.yaml", "pnpm-lock.yaml"],
        ];
        for name in each.iter().flatten() {
            assert!(OF_THE_CORE.rules.contains(name), "{name}");
        }
    }

    #[test]
    fn a_receipt_about_the_core_without_its_commit_counts_for_nothing() {
        let (now, before) = ("ab".repeat(32), "cd".repeat(32));
        let commit = json!("ef".repeat(20));
        let good = json!({"kit_sha256": now, "base_commit": commit});
        assert!(OF_THE_CORE.has_said(&good, &now));
        for wrong in [Value::Null, json!(7), json!([commit])] {
            let old = json!({"kit_sha256": now, "base_commit": wrong});
            assert!(!OF_THE_CORE.has_said(&old, &now), "{old}");
        }
        assert!(!OF_THE_CORE.has_said(&json!({"kit_sha256": now}), &now));
        // A plugin starts from no commit, and its judge names none.
        assert!(OF_A_PLUGIN.has_said(&json!({"kit_sha256": now}), &now));
        // Neither with a commit nor without one does the word of an older judge count.
        assert!(!OF_THE_CORE.has_said(&good, &before));
        assert!(!OF_A_PLUGIN.has_said(&good, &before));
    }
}
