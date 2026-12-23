//! `run.reconcile` on the command path (decision 0002, "Repeats"; round-3 point 1). A reconcile that is refused for
//! another run keeps no command, so the same ID with the right run goes through. A done reconcile answers its first
//! result to a repeat, and the same ID with other content is `ERR_COMMAND_CONFLICT`.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use harness_kernel::app::App;
use harness_kernel::home::Home as KernelHome;
use harness_kernel::session::Session;
use harness_ledger::effects::{self, NewEffect};
use serde_json::{Value, json};
use std::sync::Arc;

fn call(session: &mut Session, method: &str, params: Value) -> Value {
    let line = json!({"jsonrpc": "2.0", "id": "req", "method": method, "params": params});
    session.handle(line.to_string().as_bytes()).message
}

fn ok(session: &mut Session, method: &str, params: Value) -> Value {
    let answer = call(session, method, params);
    answer
        .get("result")
        .cloned()
        .unwrap_or_else(|| panic!("{method} answers: {answer}"))
}

fn handshake(session: &mut Session, token: &str) {
    let answer = call(
        session,
        "kernel.handshake",
        json!({
            "protocol": {"major": 1, "minor": 0},
            "client_name": "test-client",
            "client_version": "0.1.0",
            "capabilities": ["kernel"],
            "session_token": token,
        }),
    );
    assert!(answer.get("result").is_some(), "handshake: {answer}");
}

fn token_file(app: &App, name: &str) -> String {
    std::fs::read_to_string(app.home.run_dir().join(name))
        .expect("the token file of this start")
        .trim()
        .to_owned()
}

fn contract(run_id: &str) -> Value {
    let example =
        include_str!("../../../schemas/examples/run/good/task-contract-question-without-git.json");
    let mut body =
        serde_json::from_str::<Value>(example).expect("the example is JSON")["value"].take();
    body["run_id"] = json!(run_id);
    body["project"]["project_id"] = json!("proj-alpha");
    body
}

#[test]
fn a_reconcile_for_another_run_keeps_no_command_and_a_done_one_answers_its_first_result() {
    let scratch = Home::new();
    let app = Arc::new(
        App::open(KernelHome::prepare(&scratch.path()).expect("the home is prepared"))
            .expect("the app opens"),
    );
    let mut system = Session::new(app.clone());
    handshake(&mut system, &token_file(&app, "system.token"));
    let mut owner = Session::new(app.clone());
    handshake(&mut owner, &token_file(&app, "owner.token"));

    ok(
        &mut system,
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    ok(
        &mut owner,
        "run.submit",
        json!({"command_id": "cmd-rec-submit", "contract": contract("run-rec")}),
    );
    let lease = harness_ledger::runs::take_lease(&app.ledger, "run-rec").expect("the lease");
    let effect = effects::prepare(
        &app.ledger,
        "run-rec",
        lease.lease_epoch,
        &NewEffect {
            kind: "file_write".into(),
            target: "notes/rec.txt".into(),
            before_sha256: None,
            after_sha256: None,
            approval_id: None,
        },
    )
    .expect("the effect is prepared");
    effects::dispatch(&app.ledger, &effect.effect_id, lease.lease_epoch).expect("dispatched");
    effects::mark_unknown(&app.ledger, &effect.effect_id, lease.lease_epoch).expect("unknown");
    let effect_id = effect.effect_id.clone();

    // The effect belongs to run-rec, so another run is refused, and the refusal keeps no command.
    let wrong = call(
        &mut owner,
        "run.reconcile",
        json!({"run_id": "run-other", "effect_id": effect_id, "command_id": "cmd-rec-1"}),
    );
    assert_eq!(
        wrong["error"]["data"]["code"],
        json!("ERR_NOT_FOUND"),
        "another run: {wrong}"
    );
    assert_eq!(
        effects::get(&app.ledger, &effect_id)
            .expect("the effect")
            .state,
        harness_protocol::contracts_generated::run_generated::EffectState::Unknown,
        "the refused reconcile changed nothing"
    );

    // The same ID with the right run now runs, and it is reconciled.
    let first = ok(
        &mut owner,
        "run.reconcile",
        json!({"run_id": "run-rec", "effect_id": effect_id, "command_id": "cmd-rec-1"}),
    );
    assert_eq!(first["state"], json!("reconciled"), "{first}");

    // A repeat of the done command answers the first result and changes nothing.
    let repeat = ok(
        &mut owner,
        "run.reconcile",
        json!({"run_id": "run-rec", "effect_id": effect_id, "command_id": "cmd-rec-1"}),
    );
    assert_eq!(repeat, first, "the repeat answers the first result");

    // The same ID with other content is a conflict.
    let conflict = call(
        &mut owner,
        "run.reconcile",
        json!({"run_id": "run-rec", "effect_id": "eff-other", "command_id": "cmd-rec-1"}),
    );
    assert_eq!(
        conflict["error"]["data"]["code"],
        json!("ERR_COMMAND_CONFLICT"),
        "other content under the same ID: {conflict}"
    );
}
