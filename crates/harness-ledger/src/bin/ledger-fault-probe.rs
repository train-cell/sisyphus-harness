//! Test program for the kill tests of the ledger. `Cargo.toml` names it as an example, so `cargo test` builds it and
//! `cargo build --bins` does not. Usage: `ledger-fault-probe <ledger file> <operation>`.
//!
//! Operations: `open` (open and migrate), `seed` (one session), `submit` (one run with the command key
//! `cmd-1`), `event` (one event with a state change and one prepared effect, key `ev-1`), `event-dispatch` (the same,
//! and the effect is then marked as dispatched, as a worker does before the call to the outside). The kill tests set
//! `HARNESS_FAULT` for one of these; the process is killed with SIGKILL at that point.

use harness_ledger::effects::{self, NewEffect};
use harness_ledger::runs::{self, CommandKey, EventDraft, RunEventRequest, SubmitRun};
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::{FixedClock, FixedIds, Ledger, LedgerError, spans};
use harness_protocol::contracts_generated::run_generated::{
    RunEventType, RunMode, RunState, Surface, TaskContract,
};
use harness_protocol::decode::decode;
use serde_json::json;
use std::process::ExitCode;
use std::sync::Arc;

const SESSION: &str = "session-one";
const RUN: &str = "run-one";

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().collect();
    let [_, path, operation] = arguments.as_slice() else {
        eprintln!("usage: ledger-fault-probe <ledger file> <operation>");
        return ExitCode::from(2);
    };
    let opened = Ledger::open(
        std::path::Path::new(path),
        Arc::new(FixedClock::new(1_798_048_800_000)),
        Arc::new(FixedIds::new()),
    );
    let ledger = match opened {
        Ok(ledger) => ledger,
        Err(error) => {
            eprintln!("{}", error.code());
            return ExitCode::from(3);
        }
    };
    match run_operation(&ledger, operation) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{}", error.code());
            ExitCode::from(4)
        }
    }
}

fn run_operation(ledger: &Ledger, operation: &str) -> Result<(), LedgerError> {
    match operation {
        "open" => Ok(()),
        "roll-spans" => spans::roll_up(ledger, spans::DETAIL_SECONDS).map(|_| ()),
        "seed" => {
            sessions::create(
                ledger,
                &NewSession {
                    session_id: Some(SESSION.into()),
                    surface: Surface::Tui,
                    mode: RunMode::Ask,
                    model_profile: "profile-one".into(),
                    project_id: Some("project-one".into()),
                    repo_root: None,
                    worktree_path: None,
                    git_branch: None,
                },
            )?;
            Ok(())
        }
        "submit" => {
            runs::submit(
                ledger,
                SubmitRun {
                    key: CommandKey {
                        principal: "owner".into(),
                        command_id: "cmd-1".into(),
                    },
                    contract: contract(),
                    parent_run_id: None,
                },
            )?;
            Ok(())
        }
        "event" | "event-dispatch" => {
            runs::append_event(
                ledger,
                &RunEventRequest {
                    key: Some(CommandKey {
                        principal: "owner".into(),
                        command_id: "ev-1".into(),
                    }),
                    run_id: RUN.into(),
                    lease_epoch: 0,
                    draft: EventDraft {
                        event_type: RunEventType::Status,
                        payload: json!({ "note": "Καλημέρα" }),
                        handle: None,
                        correlation_id: None,
                    },
                    next_state: Some(RunState::Queued),
                    state_reason: None,
                    effects: vec![NewEffect {
                        kind: "file_write".into(),
                        target: "src/lib.rs".into(),
                        before_sha256: None,
                        after_sha256: None,
                        approval_id: None,
                    }],
                },
            )?;
            if operation == "event-dispatch" {
                for effect in effects::list_for_run(ledger, RUN)? {
                    effects::dispatch(ledger, &effect.effect_id, 0)?;
                }
            }
            Ok(())
        }
        _ => Err(LedgerError::ContractRule {
            path: "/operation".into(),
            message: "unknown operation".into(),
        }),
    }
}

/// The contract that the probe submits. It must match what the protocol accepts.
fn contract() -> TaskContract {
    let value = json!({
        "run_id": RUN,
        "session_id": SESSION,
        "project": { "project_id": "project-one", "root": "/Users/example/project", "display_name": "Project one" },
        "base_revision": null,
        "contract_revision": 1,
        "goal": "Διόρθωσε τον αναλυτή",
        "acceptance_checks": [
            { "check_id": "tests", "kind": "command", "description": "a check", "target": "cargo test", "required": true }
        ],
        "mode": "ask",
        "editable_scope": ["."],
        "tool_classes": ["read"],
        "privacy": { "local_only": true, "allowed_providers": [] },
        "caps": {}
    });
    decode(&value).unwrap_or_else(|error| {
        eprintln!("the probe contract is not valid: {error:?}");
        std::process::exit(5)
    })
}
