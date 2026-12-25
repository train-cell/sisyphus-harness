//! A ledger in a temporary home, with a clock that the test moves, and runs in it.

use super::Home;
use harness_ledger::runs::{self, CommandKey, SubmitRun};
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::{FixedClock, FixedIds, Ledger};
use harness_protocol::contracts_generated::run_generated::{RunMode, Surface, TaskContract};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use serde_json::{Value, json};
use std::sync::Arc;

/// 2026-12-23T18:00:00Z.
pub const NOW: i64 = 1_798_048_800_000;
pub const HOUR: i64 = 3600 * 1000;

pub struct World {
    pub home: Home,
    pub ledger: Ledger,
    pub clock: Arc<FixedClock>,
}

impl World {
    pub fn new() -> Self {
        let home = Home::new();
        let clock = Arc::new(FixedClock::new(NOW));
        let ledger = Ledger::open(
            &home.path().join("state").join("ledger.sqlite"),
            clock.clone(),
            Arc::new(FixedIds::new()),
        )
        .unwrap();
        sessions::create(
            &ledger,
            &NewSession {
                session_id: Some("session-one".into()),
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
        Self {
            home,
            ledger,
            clock,
        }
    }

    /// Submits a run with these limits in its contract.
    pub fn run(&self, run: &str, parent: Option<&str>, caps: &Value) {
        self.submit(run, parent, caps, None, None);
    }

    pub fn run_until(&self, run: &str, parent: Option<&str>, caps: &Value, deadline: Option<&str>) {
        self.submit(run, parent, caps, deadline, None);
    }

    /// Submits a run that says where it comes from.
    pub fn run_from(&self, run: &str, parent: Option<&str>, origin: Option<OriginId>) {
        self.submit(run, parent, &json!({}), None, origin);
    }

    fn submit(
        &self,
        run: &str,
        parent: Option<&str>,
        caps: &Value,
        deadline: Option<&str>,
        origin: Option<OriginId>,
    ) {
        let mut contract = json!({
            "run_id": run, "session_id": "session-one",
            "project": {"project_id": "project-one", "root": "/Users/example/project", "display_name": "Project one"},
            "base_revision": null, "contract_revision": 1, "goal": "Διόρθωσε το bug",
            "acceptance_checks": [{"check_id": "tests", "kind": "command", "description": "a check",
                                   "target": "cargo test", "required": true}],
            "mode": "ask", "editable_scope": ["."], "tool_classes": ["read"],
            "privacy": {"local_only": true, "allowed_providers": []}, "caps": caps,
        });
        if let Some(deadline) = deadline {
            contract["deadline_utc"] = json!(deadline);
        }
        // The helpers of these tests change nothing, so any number of them can work at once.
        if parent.is_some() {
            contract["editable_scope"] = json!([]);
        }
        let contract: TaskContract = serde_json::from_value(contract).unwrap();
        let request = SubmitRun {
            key: CommandKey {
                principal: "owner".into(),
                command_id: format!("cmd-{run}"),
            },
            contract,
            parent_run_id: parent.map(str::to_owned),
        };
        runs::submit_from(&self.ledger, request, origin).unwrap();
    }
}
