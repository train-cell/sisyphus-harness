//! Paired devices over the socket (plan Appendix A and B): a phone gets its token once, answers only the questions that wait for it, and is
//! gone at once when it is removed.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::devices::{answer_of, connect, pair};
use common::in_process::{World, call};
use common::machine::{
    ask, assert_unchanged, decision, ok, project, refused, run_in, shell, start_calm, state,
};
use common::{Client, Home};
use serde_json::{Value, json};

const RUN: &str = "run-1";

fn ask_device(system: &mut Client, id: &str, lease: i64, text: &str, device: &str) -> Value {
    let wish = json!({"command_id": id, "run_id": RUN, "lease_epoch": lease, "request": shell(text), "device_id": device});
    ok(system, "trust.approval_create", wish)
}

#[test]
fn a_device_is_paired_with_an_invitation_of_the_owner_that_works_once() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let before = state(&home);
    assert_eq!(
        refused(&mut system, "trust.device_pair", json!({})),
        "ERR_DENIED"
    );
    for wrong in [
        json!({"invitation": "x"}),
        json!({"name": "κινητό"}),
        json!({"invitation": "x", "name": "κινητό"}),
    ] {
        let answer = system.call("trust.device_pair", wrong);
        assert!(answer.get("error").is_some(), "{answer}");
    }
    assert_unchanged(&home, &before);
    let invited = ok(&mut home.owner(), "trust.device_pair", json!({}));
    let with = json!({"invitation": invited["invitation"]["code"], "name": "Κινητό"});
    let paired = ok(&mut system, "trust.device_pair", with.clone());
    assert_eq!(
        refused(&mut system, "trust.device_pair", with),
        "ERR_NOT_FOUND"
    );
    let token = paired["device_token"].as_str().unwrap();
    let known = ok(
        &mut system,
        "trust.device_verify",
        json!({"device_token": token}),
    );
    assert_eq!(known, paired["device"]);
    for (name, bytes) in state(&home) {
        let is_there = bytes
            .windows(token.len())
            .any(|part| part == token.as_bytes());
        assert!(!is_there, "{name} has the token");
    }
    assert_eq!(
        refused(
            &mut system,
            "trust.device_verify",
            json!({"device_token": "x"})
        ),
        "ERR_NOT_FOUND"
    );
}

/// The token of a program opens the local API. What a token is for is said by the owner who makes it, and never by the name that the holder of
/// an invitation chooses.
#[test]
fn only_the_owner_makes_a_token_for_a_program_and_no_invitation_lets_one_in() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut owner, mut system) = (home.owner(), home.system());
    let invited = ok(&mut owner, "trust.device_pair", json!({}));
    let code = invited["invitation"]["code"].clone();
    // Also not over a connection of the owner: the page that shows the invitation has one.
    for name in ["api:κινητό", "  api:phone "] {
        for client in [&mut system, &mut owner] {
            let phone = json!({"invitation": code, "name": name});
            assert_eq!(
                refused(client, "trust.device_pair", phone),
                "ERR_INVALID_INPUT",
                "{name}"
            );
        }
    }
    let program = json!({"name": "api:επεξεργαστής"});
    assert_eq!(
        refused(&mut system, "trust.device_pair", program.clone()),
        "ERR_DENIED"
    );
    let made = ok(&mut owner, "trust.device_pair", program);
    assert_eq!(made["invitation"], Value::Null);
    assert_eq!(
        (&made["device"]["name"], &made["device"]["acts_for_owner"]),
        (&json!("api:επεξεργαστής"), &json!(false))
    );
    let proof = json!({"device_token": made["device_token"]});
    assert_eq!(
        ok(&mut system, "trust.device_verify", proof),
        made["device"]
    );
    // The invitation on the screen is still good, and a phone still needs one.
    let phone = json!({"invitation": code, "name": "Κινητό api: 2"});
    ok(&mut system, "trust.device_pair", phone);
    assert_eq!(
        refused(&mut owner, "trust.device_pair", json!({"name": "Κινητό"})),
        "ERR_SCHEMA_REQUIRED"
    );
}

#[test]
fn a_device_has_one_time_of_its_pairing_whoever_tells_it() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut owner, mut system) = (home.owner(), home.system());
    for number in 0..40 {
        let invited = ok(&mut owner, "trust.device_pair", json!({}));
        let with = json!({"invitation": invited["invitation"]["code"], "name": format!("Κινητό {number}")});
        let paired = ok(&mut system, "trust.device_pair", with);
        let proof = json!({"device_token": paired["device_token"]});
        let known = ok(&mut system, "trust.device_verify", proof);
        assert_eq!(known, paired["device"]);
    }
}

#[test]
fn a_device_answers_its_own_questions_and_can_do_nothing_else() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &project(&home), "ask");
    let (phone, token) = pair(&home, "Κινητό");
    let (tablet, other) = pair(&home, "Tablet");
    let question = ask_device(&mut system, "cmd-1", lease, "cp a b", &phone);
    let of_owner = ask(&mut system, "cmd-2", RUN, lease, "cp a c");
    let mut device = connect(&home, &token);
    for (method, params) in [
        ("run.review", json!({"run_id": RUN})),
        ("run.cancel", json!({"command_id": "c", "run_id": RUN})),
        ("trust.secret_status", json!({"name": "a"})),
        ("trust.device_pair", json!({})),
        ("trust.device_revoke", json!({"device_id": tablet})),
        ("guards.set_killswitch", json!({"growth_enabled": false})),
        ("kernel.shutdown", json!({})),
    ] {
        assert_eq!(
            refused(&mut device, method, params),
            "ERR_DENIED",
            "{method}"
        );
    }
    ok(&mut device, "kernel.ping", json!({}));
    // Not the question of the owner, not in the name of the owner, and not with the token of another device.
    assert_eq!(
        refused(
            &mut device,
            "trust.approval_resolve",
            answer_of(&phone, &of_owner)
        ),
        "ERR_DENIED"
    );
    let as_owner = decision(&question["approval"]["approval_id"], true, 0);
    assert_eq!(
        refused(&mut device, "trust.approval_resolve", as_owner.clone()),
        "ERR_DENIED"
    );
    let mut wrong = connect(&home, &other);
    assert_eq!(
        refused(
            &mut wrong,
            "trust.approval_resolve",
            answer_of(&tablet, &question)
        ),
        "ERR_DENIED"
    );
    assert_eq!(
        refused(
            &mut wrong,
            "trust.approval_resolve",
            answer_of(&phone, &question)
        ),
        "ERR_DENIED"
    );
    // Somebody else asked for this answer to come from the phone. The owner at the desk is somebody else.
    assert_eq!(
        refused(&mut home.owner(), "trust.approval_resolve", as_owner),
        "ERR_DENIED"
    );
    let done = ok(
        &mut device,
        "trust.approval_resolve",
        answer_of(&phone, &question),
    );
    assert_eq!(done["status"], json!("approved"));
    // The same command asked to two people would have two answers.
    let twice = json!({"command_id": "cmd-3", "run_id": RUN, "lease_epoch": lease, "request": shell("cp a c"), "device_id": phone});
    assert_eq!(
        refused(&mut system, "trust.approval_create", twice),
        "ERR_COMMAND_CONFLICT"
    );
}

#[test]
fn a_removed_device_is_gone_at_once_with_everything_it_said() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &project(&home), "ask");
    let (phone, token) = pair(&home, "Κινητό");
    let answered = ask_device(&mut system, "cmd-1", lease, "cp a b", &phone);
    ask_device(&mut system, "cmd-2", lease, "cp a c", &phone);
    let mut device = connect(&home, &token);
    ok(
        &mut device,
        "trust.approval_resolve",
        answer_of(&phone, &answered),
    );
    let revoke = json!({"command_id": "cmd-r", "device_id": phone});
    let gone = ok(&mut home.owner(), "trust.device_revoke", revoke.clone());
    assert_eq!(gone, json!({"device_id": phone, "ended_approvals": 2}));
    assert_eq!(
        ok(&mut home.owner(), "trust.device_revoke", revoke),
        gone,
        "a repeat"
    );
    // Its open connection is told why and ends, without a call. Its token opens no new one.
    let last = device.next_answer();
    assert_eq!(last["error"]["data"]["code"], json!("ERR_UNAUTHENTICATED"));
    assert_eq!(last["id"], Value::Null);
    assert!(device.read_raw().is_none(), "the connection is closed");
    let answer = Client::connect(&home.socket()).handshake(Some(&token));
    assert_eq!(
        answer["error"]["data"]["code"],
        json!("ERR_UNAUTHENTICATED")
    );
    assert_eq!(
        refused(
            &mut system,
            "trust.device_verify",
            json!({"device_token": token})
        ),
        "ERR_NOT_FOUND"
    );
    // The yes that it gave is worth nothing any more.
    let run = json!({"command_id": "cmd-run", "run_id": RUN, "lease_epoch": lease, "request": shell("cp a b"),
                     "approval_id": answered["approval"]["approval_id"]});
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", run),
        "ERR_DENIED"
    );
    let again = json!({"command_id": "cmd-4", "run_id": RUN, "lease_epoch": lease, "request": shell("cp a d"), "device_id": phone});
    assert_eq!(
        refused(&mut system, "trust.approval_create", again),
        "ERR_NOT_FOUND"
    );
}

/// A call can come before the kernel has looked at the connection again. Without a socket nothing else looks.
#[test]
fn a_call_of_a_removed_device_changes_nothing_and_ends_its_connection() {
    let world = World::new();
    let (mut owner, mut system) = (world.session("owner.token"), world.session("system.token"));
    let invited = call(&mut owner, "trust.device_pair", json!({}));
    let paired = call(
        &mut system,
        "trust.device_pair",
        json!({"invitation": invited["invitation"]["code"], "name": "Κινητό"}),
    );
    let mut device = world.with_token(paired["device_token"].as_str().unwrap());
    call(&mut device, "kernel.ping", json!({}));
    let id = &paired["device"]["device_id"];
    call(&mut owner, "trust.device_revoke", json!({"device_id": id}));
    let line = json!({"jsonrpc": "2.0", "id": "late", "method": "kernel.ping", "params": {}});
    let late = device.handle(line.to_string().as_bytes());
    let code = &late.message["error"]["data"]["code"];
    assert_eq!(code, &json!("ERR_UNAUTHENTICATED"));
    assert!(late.close);
}

#[test]
fn a_device_is_removed_even_when_the_key_of_the_approvals_cannot_be_read() {
    let home = Home::new();
    let mut kernel = common::machine::start_with_vault(&home, &[]);
    let (phone, token) = pair(&home, "Κινητό");
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &project(&home), "ask");
    ask_device(&mut system, "cmd-1", lease, "cp a b", &phone);
    kernel.stop();
    let vault = home.path().join("secrets/vault.enc");
    let mut bytes = std::fs::read(&vault).unwrap();
    let last = bytes.len() - 1;
    bytes[last] ^= 1;
    std::fs::write(&vault, bytes).unwrap();
    let _kernel = common::machine::start_with_vault(&home, &[]);
    let answer = home
        .owner()
        .call("trust.device_revoke", json!({"device_id": phone}));
    assert!(
        answer.get("error").is_some(),
        "the approvals could not be ended: {answer}"
    );
    let answer = Client::connect(&home.socket()).handshake(Some(&token));
    assert_eq!(
        answer["error"]["data"]["code"],
        json!("ERR_UNAUTHENTICATED")
    );
    // The review still answers and says why it shows no question.
    let review = ok(&mut home.system(), "run.review", json!({"run_id": RUN}));
    assert_eq!(review["approvals"]["questions"], json!([]));
    assert!(review["approvals"]["fault"].is_string(), "{review}");
}
