//! Helpers shared by the ledger tests: a temporary `$APP_HOME`, a fixed clock and counting IDs.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.
#![allow(dead_code)]

pub mod books;
pub mod candidates;
pub mod cases;
pub mod desk;
pub mod exams;
pub mod notes;
pub mod rollouts;
pub mod routes;
pub mod runs;
pub mod talks;

use harness_ledger::{FixedClock, FixedIds, Ledger};
use harness_protocol::contracts_generated::run_generated::TaskContract;
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use tempfile::TempDir;

/// 2026-12-23T18:00:00Z in milliseconds.
pub const START_MS: i64 = 1_798_048_800_000;

/// A temporary folder that holds the `state/` folder of one ledger.
pub struct Home {
    pub dir: TempDir,
}

impl Home {
    pub fn new() -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
        }
    }

    /// The ledger file, `state/ledger.sqlite`.
    pub fn ledger_path(&self) -> PathBuf {
        self.dir.path().join("state").join("ledger.sqlite")
    }

    pub fn state_dir(&self) -> PathBuf {
        self.dir.path().join("state")
    }
}

/// Opens a ledger at `path` with a fixed clock that starts at `START_MS` and counting IDs.
pub fn open_at(path: &std::path::Path) -> Ledger {
    Ledger::open(
        path,
        Arc::new(FixedClock::new(START_MS)),
        Arc::new(FixedIds::new()),
    )
    .unwrap()
}

/// A fresh ledger in a new temporary home.
/// A fresh home whose clock the test can move.
pub fn fresh_clocked() -> (Home, Ledger, Arc<FixedClock>) {
    let home = Home::new();
    let clock = Arc::new(FixedClock::new(START_MS));
    let ledger = Ledger::open(
        &home.ledger_path(),
        clock.clone(),
        Arc::new(FixedIds::new()),
    )
    .unwrap();
    (home, ledger, clock)
}

pub fn fresh() -> (Home, Ledger) {
    let home = Home::new();
    let ledger = open_at(&home.ledger_path());
    (home, ledger)
}

/// A task contract that the protocol accepts. Each check is `(check id, required)`.
pub fn contract(run: &str, session: &str, goal: &str, checks: &[(&str, bool)]) -> TaskContract {
    let acceptance: Vec<serde_json::Value> = checks
        .iter()
        .map(|(id, required)| {
            json!({
                "check_id": id,
                "kind": "command",
                "description": "a check",
                "target": "cargo test",
                "required": required
            })
        })
        .collect();
    let value = json!({
        "run_id": run,
        "session_id": session,
        "project": {
            "project_id": "project-one",
            "root": "/Users/example/project",
            "display_name": "Project one"
        },
        "base_revision": null,
        "contract_revision": 1,
        "goal": goal,
        "acceptance_checks": acceptance,
        "mode": "ask",
        "editable_scope": ["."],
        "tool_classes": ["read"],
        "privacy": { "local_only": true, "allowed_providers": [] },
        "caps": {}
    });
    harness_protocol::decode::decode(&value).unwrap()
}

/// Inserts a session row of the project of `contract` directly, so that a run can name it.
pub fn seed_session(home: &Home, session: &str) {
    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    connection
        .execute(
            "INSERT INTO sessions (session_id, project_id, surface, mode, model_profile, status, created_at, updated_at)
             VALUES (?1, 'project-one', 'tui', 'ask', 'profile-one', 'active', '2026-12-23T18:00:00.000Z', '2026-12-23T18:00:00.000Z')",
            [session],
        )
        .unwrap();
}

/// A receipt that the protocol accepts, for a run that ends in `terminal`.
pub fn receipt(
    run: &str,
    terminal: &str,
    reason: Option<&str>,
    checks: &[(&str, &str)],
) -> serde_json::Value {
    let results: Vec<serde_json::Value> = checks
        .iter()
        .map(|(id, outcome)| json!({ "check_id": id, "outcome": outcome, "detail": "seen" }))
        .collect();
    // Optional fields are absent, never null, as the protocol requires.
    let mut value = json!({
        "run_id": run,
        "terminal_state": terminal,
        "checks": results,
        "evidence": [],
        "base_revision": null,
        "approvals": [],
        "outstanding_effects": [],
        "started_utc": "2026-12-23T18:00:00.000Z",
        "finished_utc": "2026-12-23T18:00:01.000Z",
        "usage": { "input_uncached_tokens": null, "input_cached_tokens": null, "output_tokens": null, "cost_usd": null },
        "corrections": [],
        "rollback_available": false
    });
    if let Some(reason) = reason {
        value["state_reason"] = json!(reason);
    }
    value
}

/// Creates a session through the sessions module, so that tests do not depend on its table layout.
pub fn seed_session_on(ledger: &Ledger, session: &str) {
    use harness_ledger::sessions::{self, NewSession};
    use harness_protocol::contracts_generated::run_generated::{RunMode, Surface};
    sessions::create(
        ledger,
        &NewSession {
            session_id: Some(session.into()),
            surface: Surface::Tui,
            mode: RunMode::Ask,
            model_profile: "profile-one".into(),
            project_id: Some("project-one".into()),
            repo_root: None,
            worktree_path: None,
            git_branch: None,
        },
    )
    .unwrap();
}

/// The SHA-256 of some text, in lowercase hex. The tests compute their own digests, as an outside caller would.
pub fn hash_of(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The settings of a model profile: the schema's own example, which has every member of `ProfileSettings`.
pub fn profile_settings() -> serde_json::Value {
    let example = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../schemas/examples/model-profile/good/profile-settings-unverified.json"
    );
    let example: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(example).unwrap()).unwrap();
    example["value"].clone()
}
