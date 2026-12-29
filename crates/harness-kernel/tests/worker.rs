//! What the worker of a run writes over the socket, and who may write it (decision 0002, "What a worker writes").
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::work::{
    begins_write, code_of, contract, moves, ok, receipt, submitted, system, token_of, until_lost,
    with_effect, worker,
};
use common::{Client, Home, start};
use serde_json::{Value, json};

#[test]
fn a_worker_takes_its_run_from_the_first_event_to_the_receipt() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let token = submitted(&mut system, "run-1");
    let mut worker = worker(&home, &token);
    let effect = with_effect(&mut worker, "run-1", "σημειώσεις/ιδέα.md");
    let named = json!({"run_id": "run-1", "effect_id": effect});
    let sent = ok(worker.call("run.dispatch_effect", named.clone()));
    assert_eq!(sent["state"], json!("dispatched"));
    let mut outcome = named;
    outcome["outcome"] = json!("confirmed");
    let done = ok(worker.call("run.settle_effect", outcome));
    assert_eq!(done["state"], json!("confirmed"));
    assert_eq!(done["target"], json!("σημειώσεις/ιδέα.md"));
    ok(worker.call("run.append_event", moves("run-1", "verifying")));
    let ended = ok(worker.call(
        "run.finish",
        json!({"command_id": "fin", "run_id": "run-1", "receipt": receipt("run-1", "succeeded", None, "passed")}),
    ));
    assert_eq!(ended["run"]["state"], json!("succeeded"));
    let events = ok(system.call("run.events", json!({"run_id": "run-1"})));
    let told: Vec<&Value> = events["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|event| &event["payload"]["state"])
        .collect();
    assert_eq!(
        told,
        [
            &json!("running"),
            &Value::Null,
            &json!("verifying"),
            &Value::Null
        ],
        "a follower hears of each state"
    );
}

#[test]
fn only_the_worker_of_a_run_writes_about_it_and_no_worker_takes_a_run() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let token = submitted(&mut system, "run-1");
    submitted(&mut system, "run-2");
    let mut mine = worker(&home, &token);
    let effect = with_effect(&mut mine, "run-1", "a.txt");
    let writes = |run_id: &str| -> Vec<(&'static str, Value)> {
        vec![
            ("run.append_event", moves(run_id, "running")),
            (
                "run.dispatch_effect",
                json!({"run_id": run_id, "effect_id": effect}),
            ),
            (
                "run.settle_effect",
                json!({"run_id": run_id, "effect_id": effect, "outcome": "confirmed"}),
            ),
            (
                "run.finish",
                json!({"command_id": "f", "run_id": run_id, "receipt": receipt(run_id, "failed", Some("x"), "failed")}),
            ),
        ]
    };
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    let mut nobody = Client::connect(&home.socket());
    nobody.handshake(None);
    for (method, params) in writes("run-1") {
        assert_eq!(code_of(&system.call(method, params.clone())), "ERR_DENIED");
        assert_eq!(code_of(&owner.call(method, params.clone())), "ERR_DENIED");
        assert_eq!(code_of(&nobody.call(method, params)), "ERR_UNAUTHENTICATED");
    }
    for (method, params) in writes("run-2") {
        assert_eq!(
            code_of(&mine.call(method, params)),
            "ERR_DENIED",
            "{method}"
        );
    }
    for method in ["run.take_over", "run.close"] {
        let params = json!({"command_id": "t", "run_id": "run-1"});
        assert_eq!(code_of(&mine.call(method, params.clone())), "ERR_DENIED");
        assert_eq!(code_of(&nobody.call(method, params)), "ERR_UNAUTHENTICATED");
    }
    // The handlers refuse other callers as well, so the table is looked at by itself.
    for (method, _) in writes("run-1") {
        let spec = harness_kernel::table::find(method).expect("the row");
        assert_eq!(spec.who, [harness_kernel::table::Who::Worker], "{method}");
    }
    let review = ok(system.call("run.review", json!({"run_id": "run-1"})));
    assert_eq!(review["effects"][0]["state"], json!("prepared"));
    assert_eq!(review["run"]["state"], json!("running"));
}

/// Nobody has to look for what was never begun: the run stays at work, and no follower hears that something is not known.
#[test]
fn an_act_that_was_never_begun_is_closed_and_the_run_goes_on() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let token = submitted(&mut system, "run-1");
    let mut worker = worker(&home, &token);
    let first = with_effect(&mut worker, "run-1", "a.txt");
    let named = json!({"run_id": "run-1", "effect_id": first});
    ok(worker.call("run.dispatch_effect", named.clone()));
    let mut outcome = named;
    outcome["outcome"] = json!("not_applied");
    let done = ok(worker.call("run.settle_effect", outcome.clone()));
    assert_eq!(done["state"], json!("reconciled"));
    let review = ok(system.call("run.review", json!({"run_id": "run-1"})));
    assert_eq!(review["run"]["state"], json!("running"));
    // The next change may go out at once.
    let next = ok(worker.call("run.append_event", begins_write("run-1", "b.txt")));
    let mut sent = json!({"run_id": "run-1", "effect_id": next["effect_ids"][0]});
    ok(worker.call("run.dispatch_effect", sent.clone()));
    // Once somebody has said that nobody knows, only a look says more.
    sent["outcome"] = json!("unknown");
    ok(worker.call("run.settle_effect", sent.clone()));
    sent["outcome"] = json!("not_applied");
    let late = worker.call("run.settle_effect", sent);
    assert_eq!(code_of(&late), "ERR_INVALID_TRANSITION", "{late}");
    let events = ok(system.call("run.events", json!({"run_id": "run-1"})));
    let states: Vec<&Value> = events["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|event| &event["payload"]["state"])
        .filter(|state| !state.is_null())
        .collect();
    assert_eq!(states, [&json!("running"), &json!("reconciling")]);
}

/// Both runs have lease epoch 0, so only the run tells their effects and receipts apart.
#[test]
fn a_worker_reaches_no_effect_and_no_end_of_another_run_through_its_own_name() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let first = submitted(&mut system, "run-1");
    let second = submitted(&mut system, "run-2");
    let mut first = worker(&home, &first);
    let mut second = worker(&home, &second);
    let effect = with_effect(&mut first, "run-1", "a.txt");
    let foreign = second.call(
        "run.dispatch_effect",
        json!({"run_id": "run-2", "effect_id": effect}),
    );
    assert_eq!(code_of(&foreign), "ERR_NOT_FOUND", "{foreign}");
    ok(first.call(
        "run.dispatch_effect",
        json!({"run_id": "run-1", "effect_id": effect}),
    ));
    for outcome in ["confirmed", "unknown"] {
        let foreign = second.call(
            "run.settle_effect",
            json!({"run_id": "run-2", "effect_id": effect, "outcome": outcome}),
        );
        assert_eq!(code_of(&foreign), "ERR_NOT_FOUND", "{foreign}");
    }
    let foreign = second.call(
        "run.finish",
        json!({"command_id": "f", "run_id": "run-2", "receipt": receipt("run-1", "failed", Some("x"), "failed")}),
    );
    assert_eq!(code_of(&foreign), "ERR_CONTRACT_RULE", "{foreign}");
    assert!(foreign.to_string().contains("/receipt/run_id"), "{foreign}");
    let run = ok(system.call("run.get", json!({"run_id": "run-1"})));
    assert_eq!(run["state"], json!("running"));
}

#[test]
fn an_event_that_a_worker_may_not_write_is_refused_and_leaves_nothing() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let token = submitted(&mut system, "run-1");
    let mut worker = worker(&home, &token);
    ok(worker.call("run.append_event", moves("run-1", "running")));
    let status =
        |payload: Value| json!({"run_id": "run-1", "event_type": "status", "payload": payload});
    let mut approved = begins_write("run-1", "a.txt");
    approved["effects"][0]["approval_id"] = json!("approval-nobody-gave");
    let mut epoch = status(json!({}));
    epoch["lease_epoch"] = json!(7);
    let mut done = status(json!({}));
    done["event_type"] = json!("done");
    let mut text = status(json!({"text": "Γεια"}));
    text["event_type"] = json!("token_delta");
    let mut ends = status(json!({}));
    ends["next_state"] = json!("succeeded");
    let cases = [
        (approved, "ERR_SCHEMA_UNKNOWN_FIELD", "approval_id"),
        (epoch, "ERR_SCHEMA_UNKNOWN_FIELD", "lease_epoch"),
        (done, "ERR_CONTRACT_RULE", "/event_type"),
        (text, "ERR_CONTRACT_RULE", "/event_type"),
        (ends, "ERR_CONTRACT_RULE", "/next_state"),
        (
            status(json!({"terminal_state": "succeeded"})),
            "ERR_CONTRACT_RULE",
            "/payload/terminal_state",
        ),
        (
            status(json!("not an object")),
            "ERR_SCHEMA_TYPE",
            "/payload",
        ),
        (
            status(json!({"text": "α".repeat(40_000)})),
            "ERR_SCHEMA_LENGTH",
            "/payload",
        ),
    ];
    for (params, code, names) in cases {
        let answer = worker.call("run.append_event", params);
        assert_eq!(code_of(&answer), code, "{answer}");
        assert!(answer.to_string().contains(names), "{names}: {answer}");
    }
    let review = ok(system.call("run.review", json!({"run_id": "run-1"})));
    assert_eq!(review["effects"], json!([]));
    assert_eq!(review["run"]["last_seq"], json!(1));
}

#[test]
fn a_repeated_command_of_a_worker_answers_the_first_time() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let token = submitted(&mut system, "run-1");
    let mut worker = worker(&home, &token);
    ok(worker.call("run.append_event", moves("run-1", "running")));
    let mut begin = begins_write("run-1", "a.txt");
    begin["command_id"] = json!("cmd-begin");
    let first = ok(worker.call("run.append_event", begin.clone()));
    assert_eq!(first, ok(worker.call("run.append_event", begin.clone())));
    begin["payload"]["tool"] = json!("other");
    let other = worker.call("run.append_event", begin);
    assert_eq!(code_of(&other), "ERR_COMMAND_CONFLICT");
    let send =
        json!({"command_id": "cmd-send", "run_id": "run-1", "effect_id": first["effect_ids"][0]});
    let sent = ok(worker.call("run.dispatch_effect", send.clone()));
    assert_eq!(sent, ok(worker.call("run.dispatch_effect", send)));
    let again = json!({"run_id": "run-1", "effect_id": first["effect_ids"][0]});
    let again = worker.call("run.dispatch_effect", again);
    assert_eq!(code_of(&again), "ERR_INVALID_TRANSITION", "another command");
    let review = ok(system.call("run.review", json!({"run_id": "run-1"})));
    assert_eq!(review["effects"].as_array().unwrap().len(), 1);
}

#[test]
fn a_run_cannot_succeed_while_a_required_check_is_missing_or_an_effect_is_open() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let token = submitted(&mut system, "run-1");
    let mut worker = worker(&home, &token);
    let effect = with_effect(&mut worker, "run-1", "a.txt");
    ok(worker.call("run.append_event", moves("run-1", "verifying")));
    let mut finish = |command: &str, receipt: Value| {
        worker.call(
            "run.finish",
            json!({"command_id": command, "run_id": "run-1", "receipt": receipt}),
        )
    };
    for outcome in ["missing", "skipped", "failed"] {
        let answer = finish(outcome, receipt("run-1", "succeeded", None, outcome));
        assert_eq!(code_of(&answer), "ERR_CONTRACT_RULE", "{answer}");
    }
    let open = finish("open", receipt("run-1", "succeeded", None, "passed"));
    assert_eq!(code_of(&open), "ERR_RECONCILE_REQUIRED", "{open}");
    let hidden = finish("hidden", receipt("run-1", "failed", Some("x"), "failed"));
    assert_eq!(code_of(&hidden), "ERR_CONTRACT_RULE", "{hidden}");
    let mut told = receipt("run-1", "failed", Some("tests_failed"), "failed");
    told["outstanding_effects"] = json!([{
        "effect_id": effect, "run_id": "run-1", "kind": "file_write", "target": "a.txt", "state": "prepared"
    }]);
    let ended = ok(finish("told", told));
    assert_eq!(ended["run"]["state"], json!("failed"));
}

/// An error names what the caller asked for, and never whether somebody else has it.
#[test]
fn an_error_does_not_tell_what_another_run_or_session_has() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let first = submitted(&mut system, "run-1");
    let mut first = worker(&home, &first);
    let effect = with_effect(&mut first, "run-1", "a.txt");
    let said = json!({"run_id": "run-1", "event_type": "status", "payload": {},
        "message": {"entry": {"turn_index": 1, "role": "user", "body": "μυστικό"}}});
    let entry = ok(first.call("run.append_event", said))["entry_id"].clone();

    ok(system.call(
        "ledger.session_create",
        json!({"session_id": "sess-8", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-beta"}),
    ));
    let mut foreign = contract("run-2");
    foreign["session_id"] = json!("sess-8");
    foreign["project"]["project_id"] = json!("proj-beta");
    let made = system.call(
        "run.submit",
        json!({"command_id": "submit-2", "contract": foreign}),
    );
    let mut second = worker(&home, &token_of(&made));

    let asks = [
        ("run.dispatch_effect", effect.clone()),
        ("run.settle_effect", effect),
        ("run.append_event", entry.as_str().unwrap().to_owned()),
    ];
    let mut told = |method: &str, id: &str| {
        let params = match method {
            "run.dispatch_effect" => json!({"run_id": "run-2", "effect_id": id}),
            "run.settle_effect" => {
                json!({"run_id": "run-2", "effect_id": id, "outcome": "confirmed"})
            }
            _ => json!({"run_id": "run-2", "event_type": "status", "payload": {},
                "message": {"entry": {"parent_entry_id": id, "turn_index": 1, "role": "user", "body": "x"}}}),
        };
        second.call(method, params)["error"]
            .to_string()
            .replace(id, "<id>")
    };
    for (method, theirs) in asks {
        let nobody = told(method, "nobody-has-this");
        assert!(nobody.contains("ERR_NOT_FOUND"), "{method}: {nobody}");
        assert_eq!(told(method, &theirs), nobody, "{method}");
    }
}

/// The session is where the messages of a run go, so a run enters only a session of its own project.
#[test]
fn a_run_of_one_project_does_not_enter_a_session_of_another() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    submitted(&mut system, "run-1");
    let mut submit = |command: &str, session: &str| {
        let mut foreign = contract("run-2");
        foreign["session_id"] = json!(session);
        foreign["project"]["project_id"] = json!("proj-beta");
        let answer = system.call(
            "run.submit",
            json!({"command_id": command, "contract": foreign}),
        );
        answer["error"].to_string().replace(session, "<session>")
    };
    let nobody = submit("submit-2", "sess-of-nobody");
    assert!(nobody.contains("ERR_NOT_FOUND"), "{nobody}");
    assert_eq!(submit("submit-3", "sess-7"), nobody);
}

/// Every method of a worker, and both that give or end a lost run: a repeat answers the first time, and another request under the
/// same command is refused and changes nothing.
#[test]
fn every_command_about_a_run_is_repeated_or_refused() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    // The longest name that a run can have: the name of its worker in the command log is longer still.
    let run = "r".repeat(128);
    submitted(&mut system, "run-1");
    let submit = json!({"command_id": "submit", "contract": contract(&run)});
    let mut mine = worker(&home, &token_of(&system.call("run.submit", submit)));
    let sent = with_effect(&mut mine, &run, "a.txt");
    let about = |more: Value| {
        let mut params = json!({"run_id": run});
        for (member, value) in more.as_object().unwrap() {
            params[member] = value.clone();
        }
        params
    };
    let mut twice = |client: &mut Client, method: &str, first: Value, other: Value| {
        let with = |mut params: Value| {
            params["command_id"] = json!(format!("cmd-{method}"));
            params
        };
        let answer = until_lost(|| client.call(method, with(first.clone())));
        assert!(answer.get("result").is_some(), "{method}: {answer}");
        let again = client.call(method, with(first));
        assert_eq!(again["result"], answer["result"], "{method}");
        let before = ok(system.call("run.review", json!({"run_id": run})));
        let refused = client.call(method, with(other));
        assert_eq!(code_of(&refused), "ERR_COMMAND_CONFLICT", "{method}");
        let after = ok(system.call("run.review", json!({"run_id": run})));
        assert_eq!(before, after, "{method}");
    };
    let named = |effect: &str| about(json!({"effect_id": effect}));
    let outcome = |told: &str| about(json!({"effect_id": sent, "outcome": told}));
    let ends =
        |reason: &str| about(json!({"receipt": receipt(&run, "failed", Some(reason), "failed")}));
    twice(
        &mut mine,
        "run.append_event",
        moves(&run, "verifying"),
        moves(&run, "running"),
    );
    twice(
        &mut mine,
        "run.dispatch_effect",
        named(&sent),
        named("effect-other"),
    );
    twice(
        &mut mine,
        "run.settle_effect",
        outcome("confirmed"),
        outcome("unknown"),
    );
    twice(&mut mine, "run.finish", ends("tests_failed"), ends("other"));
}

#[test]
fn a_command_that_gives_or_ends_a_lost_run_is_repeated_or_refused() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    for run in ["run-1", "run-2"] {
        submitted(&mut system, run);
    }
    for method in ["run.take_over", "run.close"] {
        let about = |run: &str| json!({"run_id": run, "command_id": method});
        let answer = ok(until_lost(|| system.call(method, about("run-1"))));
        assert_eq!(ok(system.call(method, about("run-1"))), answer, "{method}");
        let refused = system.call(method, about("run-2"));
        assert_eq!(code_of(&refused), "ERR_COMMAND_CONFLICT", "{method}");
    }
    let second = ok(system.call("run.get", json!({"run_id": "run-2"})));
    assert_eq!(
        (&second["state"], &second["lease_epoch"]),
        (&json!("accepted"), &json!(0))
    );
}
