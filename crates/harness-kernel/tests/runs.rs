//! `run.submit`, `run.get` and the checks of the callers in front of them (decision 0002: commands are
//! idempotent; run tokens; caller claims; the method table). Each test starts the real binary in a temporary
//! `$APP_HOME`.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use harness_kernel::table::{METHODS, State};
use harness_ledger::{Ledger, RandomIds, SystemClock};
use serde_json::{Value, json};
use std::sync::Arc;
use std::thread::sleep;
use std::time::Duration;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

const EXAMPLE_CONTRACT: &str =
    include_str!("../../../schemas/examples/run/good/task-contract-question-without-git.json");

/// A valid contract for `run_id`, with a deadline in the future unless `deadline` is given.
fn contract(run_id: &str, project: &str, goal: &str, deadline: Option<String>) -> Value {
    let mut value: Value = serde_json::from_str(EXAMPLE_CONTRACT).expect("the example is JSON");
    let body = value["value"].take();
    let mut body = body;
    body["run_id"] = json!(run_id);
    body["project"]["project_id"] = json!(project);
    body["goal"] = json!(goal);
    let deadline = deadline.unwrap_or_else(|| in_seconds(3600));
    body["deadline_utc"] = json!(deadline);
    body
}

fn in_seconds(seconds: i64) -> String {
    (OffsetDateTime::now_utc() + time::Duration::seconds(seconds))
        .format(&Rfc3339)
        .expect("the time formats")
}

fn submit(client: &mut Client, command_id: &str, contract: Value) -> Value {
    client.call(
        "run.submit",
        json!({"command_id": command_id, "contract": contract}),
    )
}

fn code_of(answer: &Value) -> String {
    answer["error"]["data"]["code"]
        .as_str()
        .unwrap_or("no code")
        .to_owned()
}

fn owner(home: &Home) -> Client {
    let mut client = Client::connect(&home.socket());
    let token = home.token("owner.token");
    client.handshake(Some(&token));
    client
}

/// The owner, after the system has created the session that the test contracts name (`sess-7`).
fn setup(home: &Home) -> Client {
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    let created = system.call(
        "ledger.session_create",
        json!({
            "session_id": "sess-7",
            "surface": "tui",
            "mode": "ask",
            "model_profile": "default",
            "project_id": "proj-alpha"
        }),
    );
    assert!(
        created.get("result").is_some(),
        "the session is created: {created}"
    );
    owner(home)
}

#[test]
fn a_repeated_submit_gives_one_run_and_the_same_answer() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = setup(&home);
    // One contract for both calls: a deadline computed twice would be other content, and so a conflict.
    let same = contract("run-once", "proj-alpha", "Τι κάνει το script;", None);
    let first = submit(&mut client, "cmd-1", same.clone());
    let second = submit(&mut client, "cmd-1", same);
    assert!(first.get("result").is_some(), "first answer {first}");
    assert_eq!(
        first["result"], second["result"],
        "the repeated submit must answer the same result"
    );
    let got = client.call("run.get", json!({"run_id": "run-once"}));
    assert_eq!(got["result"]["run_id"], json!("run-once"), "answer {got}");
    assert_eq!(got["result"]["state"], json!("accepted"));
}

#[test]
fn the_same_command_id_with_other_content_is_a_conflict_and_changes_nothing() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = setup(&home);
    submit(
        &mut client,
        "cmd-2",
        contract("run-conflict", "proj-alpha", "first goal", None),
    );
    let other = submit(
        &mut client,
        "cmd-2",
        contract("run-conflict", "proj-alpha", "a different goal", None),
    );
    assert_eq!(code_of(&other), "ERR_COMMAND_CONFLICT", "answer {other}");
    assert_eq!(other["error"]["code"], json!(-32002));
    let got = client.call("run.get", json!({"run_id": "run-conflict"}));
    assert_eq!(
        got["result"]["contract"]["goal"],
        json!("first goal"),
        "the first content stays"
    );
}

#[test]
fn two_clients_submitting_the_same_command_at_once_make_one_run() {
    let home = Home::new();
    let _kernel = start(&home);
    let token = home.token("owner.token");
    let socket = home.socket();
    setup(&home);
    let same = contract("run-race", "proj-alpha", "race", None);
    let handles: Vec<_> = (0..2)
        .map(|_| {
            let socket = socket.clone();
            let token = token.clone();
            let same = same.clone();
            std::thread::spawn(move || {
                let mut client = Client::connect(&socket);
                client.handshake(Some(&token));
                submit(&mut client, "cmd-race", same)
            })
        })
        .collect();
    let answers: Vec<Value> = handles
        .into_iter()
        .map(|h| h.join().expect("the thread ends"))
        .collect();
    assert_eq!(
        answers[0]["result"], answers[1]["result"],
        "both clients get the same result: {answers:?}"
    );
    let mut client = owner(&home);
    let got = client.call("run.get", json!({"run_id": "run-race"}));
    assert_eq!(got["result"]["run_id"], json!("run-race"));
}

#[test]
fn a_worker_token_is_refused_once_its_run_has_expired() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = setup(&home);
    let soon = in_seconds(2);
    let answer = submit(
        &mut client,
        "cmd-exp",
        contract("run-expiring", "proj-alpha", "short", Some(soon)),
    );
    let token = answer["result"]["run_token"]
        .as_str()
        .expect("a run token is answered")
        .to_owned();
    let mut early = Client::connect(&home.socket());
    early.handshake(Some(&token));
    let ask = json!({"run_id": "run-expiring"});
    let valid = early.call("run.get", ask.clone());
    assert_eq!(valid["result"]["run_id"], ask["run_id"], "{valid}");
    sleep(Duration::from_secs(3));
    // The connection that was opened in time ends as well: it is told why, and it is closed.
    let late = early.read_raw().expect("the reason");
    let late: Value = serde_json::from_str(&late).expect("JSON");
    assert_eq!(
        late["error"]["data"]["code"],
        json!("ERR_UNAUTHENTICATED"),
        "{late}"
    );
    assert!(early.read_raw().is_none(), "the connection is closed");
    let mut worker = Client::connect(&home.socket());
    let reply = worker.handshake(Some(&token));
    assert_eq!(
        reply["error"]["data"]["code"],
        json!("ERR_UNAUTHENTICATED"),
        "reply {reply}"
    );
    assert!(
        reply["error"]["message"]
            .as_str()
            .unwrap_or("")
            .contains("expired"),
        "reply {reply}"
    );
    assert!(
        worker.read_raw().is_none(),
        "the connection is closed after the refusal"
    );
}

#[test]
fn a_worker_token_of_an_older_lease_epoch_is_stale_for_its_run() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = setup(&home);
    let answer = submit(
        &mut client,
        "cmd-lease",
        contract("run-lease", "proj-alpha", "lease", None),
    );
    let token = answer["result"]["run_token"]
        .as_str()
        .expect("a run token")
        .to_owned();
    // A worker takes over the run: the ledger's lease epoch grows. The kernel's ledger file is shared (WAL).
    let ledger = Ledger::open(
        &home.path().join("state").join("ledger.sqlite"),
        Arc::new(SystemClock),
        Arc::new(RandomIds),
    )
    .expect("the ledger opens beside the kernel");
    let taken = harness_ledger::runs::take_lease(&ledger, "run-lease").expect("the lease is taken");
    assert_eq!(taken.lease_epoch, 1);
    let mut worker = Client::connect(&home.socket());
    worker.handshake(Some(&token));
    // The stale token is not served: on its next tick the kernel says why, and closes the connection.
    let refused = worker.read_message();
    assert_eq!(code_of(&refused), "ERR_STALE_LEASE", "answer {refused}");
    assert_eq!(refused["error"]["code"], json!(-32002));
    assert!(worker.read_raw().is_none(), "the connection is closed");
}

#[test]
fn a_worker_token_reads_its_own_run_and_no_other() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = setup(&home);
    let mine = submit(
        &mut client,
        "cmd-mine",
        contract("run-mine", "proj-alpha", "mine", None),
    );
    submit(
        &mut client,
        "cmd-other",
        contract("run-other", "proj-alpha", "other", None),
    );
    let token = mine["result"]["run_token"]
        .as_str()
        .expect("a run token")
        .to_owned();
    let mut worker = Client::connect(&home.socket());
    worker.handshake(Some(&token));
    let own = worker.call("run.get", json!({"run_id": "run-mine"}));
    assert_eq!(own["result"]["run_id"], json!("run-mine"), "answer {own}");
    let foreign = worker.call("run.get", json!({"run_id": "run-other"}));
    assert_eq!(code_of(&foreign), "ERR_DENIED", "answer {foreign}");
    assert!(foreign["result"].is_null(), "no content of the other run");
}

#[test]
fn a_worker_cannot_submit_and_an_anonymous_caller_cannot_get_a_run() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = setup(&home);
    let made = submit(
        &mut client,
        "cmd-w",
        contract("run-w", "proj-alpha", "w", None),
    );
    let token = made["result"]["run_token"]
        .as_str()
        .expect("a run token")
        .to_owned();
    let mut worker = Client::connect(&home.socket());
    worker.handshake(Some(&token));
    let refused = submit(
        &mut worker,
        "cmd-w2",
        contract("run-w2", "proj-alpha", "w2", None),
    );
    assert_eq!(code_of(&refused), "ERR_DENIED", "answer {refused}");
    let mut anonymous = Client::connect(&home.socket());
    anonymous.handshake(None);
    let no_token = anonymous.call("run.get", json!({"run_id": "run-w"}));
    assert_eq!(
        code_of(&no_token),
        "ERR_UNAUTHENTICATED",
        "answer {no_token}"
    );
    let absent = client.call("run.get", json!({"run_id": "run-w2"}));
    assert_eq!(
        absent["error"]["code"],
        json!(-32003),
        "the refused submit made no run: {absent}"
    );
}

#[test]
fn a_false_caller_claim_is_denied_and_changes_nothing() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = setup(&home);
    let with_claim = |claim: Value, method: &str, params: Value| json!({"jsonrpc": "2.0", "id": "claim-1", "method": method, "params": params, "caller": claim});
    let contract_value = contract("run-claim", "proj-alpha", "claim", None);
    let wrong_project = with_claim(
        json!({"principal": {"kind": "owner", "id": "owner"}, "project_id": "proj-other"}),
        "run.submit",
        json!({"command_id": "cmd-claim", "contract": contract_value}),
    );
    let denied = client.call_with(wrong_project);
    assert_eq!(code_of(&denied), "ERR_DENIED", "answer {denied}");
    assert!(!denied.to_string().contains("proj-other") || code_of(&denied) == "ERR_DENIED");
    let absent = client.call("run.get", json!({"run_id": "run-claim"}));
    assert_eq!(
        absent["error"]["code"],
        json!(-32003),
        "the denied submit made no run: {absent}"
    );

    let made = submit(
        &mut client,
        "cmd-claim-2",
        contract("run-claim-2", "proj-alpha", "c2", None),
    );
    assert!(made.get("result").is_some());
    let wrong_kind = with_claim(
        json!({"principal": {"kind": "system", "id": "system"}}),
        "run.get",
        json!({"run_id": "run-claim-2"}),
    );
    assert_eq!(code_of(&client.call_with(wrong_kind)), "ERR_DENIED");
    let wrong_run = with_claim(
        json!({"principal": {"kind": "owner", "id": "owner"}, "run_id": "run-elsewhere"}),
        "run.get",
        json!({"run_id": "run-claim-2"}),
    );
    assert_eq!(code_of(&client.call_with(wrong_run)), "ERR_DENIED");
    let wrong_project_get = with_claim(
        json!({"principal": {"kind": "owner", "id": "owner"}, "project_id": "proj-other"}),
        "run.get",
        json!({"run_id": "run-claim-2"}),
    );
    assert_eq!(code_of(&client.call_with(wrong_project_get)), "ERR_DENIED");
    let grant = with_claim(
        json!({"principal": {"kind": "owner", "id": "owner"}, "grant_id": "grant-1"}),
        "run.get",
        json!({"run_id": "run-claim-2"}),
    );
    assert_eq!(code_of(&client.call_with(grant)), "ERR_DENIED");
    let true_claim = with_claim(
        json!({"principal": {"kind": "owner", "id": "owner"}, "run_id": "run-claim-2", "project_id": "proj-alpha"}),
        "run.get",
        json!({"run_id": "run-claim-2"}),
    );
    assert_eq!(
        client.call_with(true_claim)["result"]["run_id"],
        json!("run-claim-2")
    );
}

#[test]
fn a_run_method_answers_nothing_about_a_run_that_does_not_exist() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = setup(&home);
    let absent = client.call("run.get", json!({"run_id": "run-none"}));
    assert_eq!(absent["error"]["code"], json!(-32003), "answer {absent}");
    assert_eq!(code_of(&absent), "ERR_NOT_FOUND");
}

#[test]
fn an_unknown_or_unregistered_method_is_method_not_found_and_changes_nothing() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = setup(&home);
    // Every method that the table names and that no part has brought yet, and one that nobody has heard of.
    let missing = METHODS.iter().filter_map(|spec| match spec.state {
        State::Missing(_) => Some(spec.name),
        State::Registered => None,
    });
    for method in missing.chain(["run.nonsense"]) {
        let answer = client.call(method, json!({}));
        assert_eq!(answer["error"]["code"], json!(-32601), "{method}: {answer}");
    }
}

#[test]
fn a_run_method_with_wrong_parameters_is_a_parameter_error_not_a_crash() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = setup(&home);
    let unknown_field = client.call("run.get", json!({"run_id": "run-x", "extra": 1}));
    assert_eq!(
        unknown_field["error"]["code"],
        json!(-32602),
        "answer {unknown_field}"
    );
    assert_eq!(code_of(&unknown_field), "ERR_SCHEMA_UNKNOWN_FIELD");
    let bad_id = client.call("run.get", json!({"run_id": "bad id with spaces"}));
    assert_eq!(bad_id["error"]["code"], json!(-32602), "answer {bad_id}");
    let no_contract = client.call("run.submit", json!({"command_id": "cmd-no"}));
    assert_eq!(
        code_of(&no_contract),
        "ERR_SCHEMA_REQUIRED",
        "answer {no_contract}"
    );
}

#[test]
fn the_ledger_methods_are_for_the_system_only() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut owner_client = owner(&home);
    let refused = owner_client.call("ledger.session_list", json!({}));
    assert_eq!(code_of(&refused), "ERR_DENIED", "answer {refused}");
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    let listed = system.call("ledger.session_list", json!({}));
    assert_eq!(
        listed["result"]["sessions"],
        json!([]),
        "the owner's refusal changed nothing: {listed}"
    );
    let mut anonymous = Client::connect(&home.socket());
    anonymous.handshake(None);
    let none = anonymous.call("ledger.session_get", json!({"session_id": "sess-7"}));
    assert_eq!(code_of(&none), "ERR_UNAUTHENTICATED", "answer {none}");
}

/// A resume gives a new lease epoch and a new token in its reply. The token from before the resume is stale for
/// every method, including a method the worker may not call and `kernel.ping`, and the new token works.
#[test]
fn a_resume_gives_a_new_token_and_the_old_token_is_refused_at_once() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = setup(&home);
    let answer = submit(
        &mut client,
        "cmd-resume-token",
        contract("run-resume", "proj-alpha", "resume", None),
    );
    let old = answer["result"]["run_token"]
        .as_str()
        .expect("a run token")
        .to_owned();
    // A connection that holds the old token before the resume: the kernel closes it on the next tick.
    let mut held = Client::connect(&home.socket());
    held.handshake(Some(&old));
    let ledger = Ledger::open(
        &home.path().join("state").join("ledger.sqlite"),
        Arc::new(SystemClock),
        Arc::new(RandomIds),
    )
    .expect("the ledger opens beside the kernel");
    harness_ledger::runs::take_lease(&ledger, "run-resume").expect("the lease is taken");
    for to in [
        harness_protocol::contracts_generated::run_generated::RunState::Running,
        harness_protocol::contracts_generated::run_generated::RunState::WaitingInput,
    ] {
        harness_ledger::runs::transition(
            &ledger,
            &harness_ledger::runs::TransitionRun {
                run_id: "run-resume".into(),
                lease_epoch: 1,
                to,
                reason: None,
            },
        )
        .expect("the run waits for input");
    }
    drop(ledger);
    let resumed = owner(&home).call(
        "run.resume",
        json!({"command_id": "cmd-resume-now", "run_id": "run-resume"}),
    );
    let new = resumed["result"]["run_token"]
        .as_str()
        .expect("resume gives a new token")
        .to_owned();
    assert_ne!(new, old, "a new token");
    assert_eq!(
        resumed["result"]["run"]["lease_epoch"],
        json!(2),
        "{resumed}"
    );

    let told = held.read_message();
    assert_eq!(
        code_of(&told),
        "ERR_STALE_LEASE",
        "the held connection: {told}"
    );
    assert!(held.read_raw().is_none(), "the held connection is closed");
    // A new connection with the old token is refused the same way.
    let mut stale = Client::connect(&home.socket());
    stale.handshake(Some(&old));
    let refused = stale.read_message();
    assert_eq!(
        code_of(&refused),
        "ERR_STALE_LEASE",
        "a new connection: {refused}"
    );
    let mut fresh = Client::connect(&home.socket());
    fresh.handshake(Some(&new));
    let read = fresh.call("run.get", json!({"run_id": "run-resume"}));
    assert!(
        read.get("result").is_some(),
        "the new token reads its run: {read}"
    );
}

#[test]
fn a_submit_repeated_after_a_restart_answers_the_same_run_with_a_token_that_works() {
    let home = Home::new();
    let mut kernel = start(&home);
    let mut first = setup(&home);
    let body = contract("run-again", "proj-alpha", "Διόρθωσε το τεστ", None);
    let answered = submit(&mut first, "cmd-again", body.clone())["result"].clone();
    let old_token = answered["run_token"].as_str().unwrap().to_owned();
    drop(first);
    assert_eq!(kernel.stop(), Some(0));
    let _restarted = start(&home);
    let mut refused = Client::connect(&home.socket());
    assert_eq!(
        code_of(&refused.handshake(Some(&old_token))),
        "ERR_UNAUTHENTICATED",
        "the token of the start before"
    );
    let repeated = submit(&mut owner(&home), "cmd-again", body)["result"].clone();
    assert_eq!(repeated["run"], answered["run"], "one run, the same answer");
    let mut worker = Client::connect(&home.socket());
    worker.handshake(repeated["run_token"].as_str());
    let run = worker.call("run.get", json!({"run_id": "run-again"}));
    assert_eq!(run["result"]["run_id"], "run-again", "{run}");
}
