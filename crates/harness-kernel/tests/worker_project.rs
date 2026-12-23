//! A worker token that the kernel signed for another project is refused, even though its signature is right
//! (decision 0002, "Run tokens"). No socket can carry such a token, because the kernel never mints one for another
//! project; so this test signs the token with the secret of this start, in process, and reaches the check that
//! compares the project of the run with the project of the token.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use harness_kernel::app::App;
use harness_kernel::home::Home as KernelHome;
use harness_kernel::session::Session;
use harness_kernel::tokens::RunClaims;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

fn call(session: &mut Session, method: &str, params: Value) -> Value {
    let line = json!({"jsonrpc": "2.0", "id": "req", "method": method, "params": params});
    session.handle(line.to_string().as_bytes()).message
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

fn contract(run_id: &str) -> Value {
    let example =
        include_str!("../../../schemas/examples/run/good/task-contract-question-without-git.json");
    let mut body =
        serde_json::from_str::<Value>(example).expect("the example is JSON")["value"].take();
    body["run_id"] = json!(run_id);
    body["project"]["project_id"] = json!("proj-alpha");
    body
}

fn token_file(app: &App, name: &str) -> String {
    std::fs::read_to_string(app.home.run_dir().join(name))
        .expect("the token file of this start")
        .trim()
        .to_owned()
}

#[test]
fn a_worker_token_of_another_project_is_denied_and_its_own_project_reads_the_run() {
    let scratch = Home::new();
    let app = Arc::new(
        App::open(KernelHome::prepare(&scratch.path()).expect("the home is prepared"))
            .expect("the app opens"),
    );
    let system_token = token_file(&app, "system.token");
    let owner_token = token_file(&app, "owner.token");

    let mut system = Session::new(app.clone());
    handshake(&mut system, &system_token);
    let created = call(
        &mut system,
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    assert!(created.get("result").is_some(), "session: {created}");

    let mut owner = Session::new(app.clone());
    handshake(&mut owner, &owner_token);
    let submitted = call(
        &mut owner,
        "run.submit",
        json!({"command_id": "cmd-p", "contract": contract("run-p")}),
    );
    assert!(submitted.get("result").is_some(), "submit: {submitted}");
    let lease = harness_ledger::runs::take_lease(&app.ledger, "run-p").expect("the lease is taken");
    assert_eq!(lease.lease_epoch, 1);

    let expires_at = i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("the clock is after 1970")
            .as_secs(),
    )
    .expect("the time fits")
        + 3600;
    let mint = |project: &str| {
        app.runs.mint(&RunClaims {
            run_id: "run-p".to_owned(),
            project_id: project.to_owned(),
            lease_epoch: 1,
            expires_at,
        })
    };

    // The control: a token of the run's own project reads the run.
    let mut own = Session::new(app.clone());
    handshake(&mut own, &mint("proj-alpha"));
    let read = call(&mut own, "run.get", json!({"run_id": "run-p"}));
    assert!(
        read.get("result").is_some(),
        "own project reads the run: {read}"
    );

    // The same signature with another project is refused, and the answer names no other project.
    let mut other = Session::new(app.clone());
    handshake(&mut other, &mint("proj-beta"));
    let refused = call(&mut other, "run.get", json!({"run_id": "run-p"}));
    assert_eq!(
        refused["error"]["data"]["code"],
        json!("ERR_DENIED"),
        "another project is denied: {refused}"
    );
    assert!(
        !refused.to_string().contains("proj-alpha"),
        "no hint of the run's project: {refused}"
    );
}
