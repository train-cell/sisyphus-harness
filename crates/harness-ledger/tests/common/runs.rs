//! Shared helpers for the run tests: a submitted run in a session, events and transitions on it.

use super::{Home, contract, fresh, seed_session};
use harness_ledger::effects::NewEffect;
use harness_ledger::runs::{
    self, CommandKey, EventDraft, FinishRun, RunEventRequest, SubmitRun, TransitionRun,
};
use harness_protocol::contracts_generated::run_generated::{ResultReceipt, RunEventType, RunState};
use harness_protocol::decode::decode;
use serde_json::json;

pub const RUN: &str = "run-one";
pub const SESSION: &str = "session-one";

pub fn key(command: &str) -> CommandKey {
    CommandKey {
        principal: "owner".into(),
        command_id: command.into(),
    }
}

pub fn submit_goal(
    ledger: &harness_ledger::Ledger,
    command: &str,
    goal: &str,
) -> harness_ledger::Result<runs::Answer<runs::RunRecord>> {
    runs::submit(
        ledger,
        SubmitRun {
            key: key(command),
            contract: contract(RUN, SESSION, goal, &[("tests", true)]),
            parent_run_id: None,
        },
    )
}

pub fn setup() -> (Home, harness_ledger::Ledger) {
    let (home, ledger) = fresh();
    seed_session(&home, SESSION);
    (home, ledger)
}

pub fn status_event() -> EventDraft {
    EventDraft {
        event_type: RunEventType::Status,
        payload: json!({ "note": "working" }),
        handle: None,
        correlation_id: None,
    }
}

pub fn event(
    run_epoch: i64,
    command: Option<&str>,
    next: Option<RunState>,
    effects: Vec<NewEffect>,
) -> RunEventRequest {
    RunEventRequest {
        key: command.map(key),
        run_id: RUN.into(),
        lease_epoch: run_epoch,
        draft: status_event(),
        next_state: next,
        state_reason: None,
        effects,
    }
}

pub fn move_to(ledger: &harness_ledger::Ledger, to: RunState, epoch: i64) {
    runs::transition(
        ledger,
        &TransitionRun {
            run_id: RUN.into(),
            lease_epoch: epoch,
            to,
            reason: None,
        },
    )
    .unwrap();
}

/// Brings a fresh run to `verifying`, the only state from which it can succeed.
pub fn to_verifying(ledger: &harness_ledger::Ledger) {
    let state = runs::get(ledger, RUN).unwrap().state;
    if state == RunState::Accepted {
        move_to(ledger, RunState::Queued, 0);
    }
    if runs::get(ledger, RUN).unwrap().state == RunState::Queued {
        move_to(ledger, RunState::Running, 0);
    }
    move_to(ledger, RunState::Verifying, 0);
}

pub fn finish_with(
    ledger: &harness_ledger::Ledger,
    command: &str,
    value: serde_json::Value,
) -> harness_ledger::Result<runs::Answer<runs::RunRecord>> {
    let typed: ResultReceipt = decode(&value).unwrap();
    runs::finish(
        ledger,
        &FinishRun {
            key: key(command),
            lease_epoch: 0,
            receipt: typed,
        },
    )
}

pub fn count(home: &Home, table: &str) -> i64 {
    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    connection
        .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap()
}
