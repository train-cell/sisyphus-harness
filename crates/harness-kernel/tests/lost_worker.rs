//! Taking over or closing the run of a lost worker, over the socket and with the real kernel (decision 0002, "A lost
//! worker"). A worker is lost when its last connection has ended and it does not come back.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::kills::{assert_proof, doomed_at, killed_at_a_fault_point, wait_death};
use common::work::{
    code_of, contract, moves, ok, receipt, submitted, system, token_of, with_effect, worker,
};
use common::{Client, Home, start, wait_for_socket};
use harness_kernel::workers::GRACE;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

fn take_over(client: &mut Client, command: &str, run_id: &str) -> Value {
    client.call(
        "run.take_over",
        json!({"command_id": command, "run_id": run_id}),
    )
}

/// Calls until the kernel counts the worker as lost. A slow computer only makes this longer.
fn until_lost(mut call: impl FnMut() -> Value) -> Value {
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        let answer = call();
        if code_of(&answer) != "ERR_WORKER_ALIVE" {
            return answer;
        }
        assert!(Instant::now() < deadline, "the worker never counts as lost");
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[test]
fn a_silent_worker_with_a_connection_keeps_its_run_and_a_lost_one_loses_it() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let token = submitted(&mut system, "run-1");
    let mut old = worker(&home, &token);
    let effect = with_effect(&mut old, "run-1", "α.txt");
    ok(old.call(
        "run.dispatch_effect",
        json!({"command_id": "send-1", "run_id": "run-1", "effect_id": effect}),
    ));
    // Longer than the grace: silence is not death.
    std::thread::sleep(GRACE + Duration::from_secs(1));
    let refused = take_over(&mut system, "take", "run-1");
    assert_eq!(code_of(&refused), "ERR_WORKER_ALIVE", "{refused}");
    let refused = system.call(
        "run.close",
        json!({"command_id": "close", "run_id": "run-1"}),
    );
    assert_eq!(code_of(&refused), "ERR_WORKER_ALIVE", "{refused}");

    drop(old);
    let taken = ok(until_lost(|| take_over(&mut system, "take", "run-1")));
    assert_eq!(taken["run"]["lease_epoch"], json!(1));
    assert_eq!(taken["run"]["state"], json!("reconciling"));
    let again = ok(take_over(&mut system, "take", "run-1"));
    assert_eq!(
        again, taken,
        "a repeat gives the same token and no third lease"
    );

    // The first worker lives after all, and it is told that it has lost the run.
    let mut late = Client::connect(&home.socket());
    late.handshake(Some(&token));
    let told = late.read_message();
    assert_eq!(code_of(&told), "ERR_STALE_LEASE", "{told}");

    // The new worker uses the same command ID for the same effect. It must not hear the old "dispatched".
    let mut new = worker(&home, &token_of(&json!({"result": taken})));
    let resent = new.call(
        "run.dispatch_effect",
        json!({"command_id": "send-1", "run_id": "run-1", "effect_id": effect}),
    );
    assert_eq!(code_of(&resent), "ERR_INVALID_TRANSITION", "{resent}");
    let early = new.call("run.append_event", moves("run-1", "running"));
    assert_eq!(code_of(&early), "ERR_RECONCILE_REQUIRED", "{early}");
    ok(system.call(
        "run.reconcile",
        json!({"run_id": "run-1", "effect_id": effect}),
    ));
    ok(new.call("run.append_event", moves("run-1", "running")));
}

/// The grace gives a new worker time to connect, and a take-over is itself a sign of life: two callers at the same time
/// do not take the run from each other.
#[test]
fn a_run_that_was_just_given_away_is_not_taken_again() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    // A computer that needs longer than the grace for two calls cannot show the refusal, and it is not the kernel's fault.
    let refused = |answer: Value, given: Instant| {
        assert!(
            code_of(&answer) == "ERR_WORKER_ALIVE" || given.elapsed() >= GRACE,
            "{answer}"
        );
    };
    let given = Instant::now();
    submitted(&mut system, "run-1");
    refused(take_over(&mut system, "take-1", "run-1"), given);
    let mut given = Instant::now();
    ok(until_lost(|| {
        given = Instant::now();
        take_over(&mut system, "take-2", "run-1")
    }));
    refused(take_over(&mut system, "take-3", "run-1"), given);
}

#[test]
fn a_crashed_run_is_closed_with_a_receipt_that_names_what_is_unknown() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let token = submitted(&mut system, "run-1");
    let mut old = worker(&home, &token);
    let effect = with_effect(&mut old, "run-1", "α.txt");
    drop(old);
    let close = json!({"command_id": "close", "run_id": "run-1"});
    let ended = ok(until_lost(|| system.call("run.close", close.clone())));
    let receipt = &ended["run"]["receipt"];
    assert_eq!(receipt["terminal_state"], json!("failed"));
    assert_eq!(receipt["state_reason"], json!("crashed"));
    assert_eq!(
        receipt["outstanding_effects"][0]["effect_id"],
        json!(effect)
    );
    assert_eq!(receipt["outstanding_effects"][0]["state"], json!("unknown"));
    assert_eq!(ended, ok(system.call("run.close", close)));
}

/// Gate M1: a kernel that dies right after the mark "dispatched" has told nobody, so the worker has not acted. The effect
/// is unknown after the start, and nothing sends it again: not its old worker, not a new one, not a repeated command.
#[test]
fn a_kill_right_after_a_dispatch_leaves_an_unknown_effect_that_is_never_sent_again() {
    let home = Home::new();
    let point = "kernel.effect.after_dispatch";
    let (mut doomed, marker) = doomed_at(&home, point);
    wait_for_socket(&home.socket());
    let mut first = system(&home);
    let token = submitted(&mut first, "run-1");
    let mut old = worker(&home, &token);
    let effect = with_effect(&mut old, "run-1", "μήνυμα.txt");
    let send = json!({"command_id": "send-1", "run_id": "run-1", "effect_id": effect});
    old.send_raw(
        &json!({"jsonrpc": "2.0", "id": "armed", "method": "run.dispatch_effect", "params": send})
            .to_string(),
    );
    assert!(old.read_raw().is_none(), "no answer from a killed kernel");
    assert!(killed_at_a_fault_point(wait_death(&mut doomed)));
    assert_proof(&marker, point, doomed.child.id());

    let _kernel = start(&home);
    let mut system = system(&home);
    let review = ok(system.call("run.review", json!({"run_id": "run-1"})));
    assert_eq!(review["effects"][0]["state"], json!("unknown"));
    assert_eq!(review["run"]["state"], json!("reconciling"));

    // The old worker repeats its command, as a client does after a lost connection. Its token died with the kernel.
    let mut repeat = Client::connect(&home.socket());
    let refused = repeat.handshake(Some(&token));
    assert_eq!(code_of(&refused), "ERR_UNAUTHENTICATED", "{refused}");

    // The run cannot go on before somebody has looked at what happened.
    let resume = json!({"command_id": "resume-1", "run_id": "run-1"});
    let refused = system.call("run.resume", resume.clone());
    assert_eq!(code_of(&refused), "ERR_RECONCILE_REQUIRED", "{refused}");
    ok(system.call(
        "run.reconcile",
        json!({"run_id": "run-1", "effect_id": effect}),
    ));
    let resumed = system.call("run.resume", resume);
    let mut new = worker(&home, &token_of(&resumed));
    ok(new.call("run.append_event", moves("run-1", "running")));
    let resent = new.call("run.dispatch_effect", send);
    assert_eq!(code_of(&resent), "ERR_INVALID_TRANSITION", "{resent}");
    let effects = ok(system.call("run.review", json!({"run_id": "run-1"})));
    assert_eq!(effects["effects"].as_array().unwrap().len(), 1);
    assert_eq!(effects["effects"][0]["state"], json!("reconciled"));
}

/// The same kill, and nobody has to look by hand: a worker of the new start gets the run while its effect is open, looks,
/// and goes on. As long as it lives, neither a resume nor a close takes the run from it.
#[test]
fn a_run_that_reconciles_after_a_restart_is_given_to_a_worker_that_looks() {
    let home = Home::new();
    let mut kernel = start(&home);
    let mut first = system(&home);
    let token = submitted(&mut first, "run-1");
    let mut old = worker(&home, &token);
    let effect = with_effect(&mut old, "run-1", "μήνυμα.txt");
    let send = json!({"command_id": "send-1", "run_id": "run-1", "effect_id": effect});
    ok(old.call("run.dispatch_effect", send.clone()));
    kernel.stop();

    let _kernel = start(&home);
    let mut system = system(&home);
    let taken = take_over(&mut system, "take", "run-1");
    assert_eq!(ok(taken.clone())["run"]["state"], json!("reconciling"));
    let mut new = worker(&home, &token_of(&taken));
    let resent = new.call("run.dispatch_effect", send);
    assert_eq!(code_of(&resent), "ERR_INVALID_TRANSITION", "{resent}");
    ok(system.call(
        "run.reconcile",
        json!({"run_id": "run-1", "effect_id": effect}),
    ));
    for method in ["run.resume", "run.close"] {
        let refused = system.call(method, json!({"command_id": method, "run_id": "run-1"}));
        assert_eq!(code_of(&refused), "ERR_WORKER_ALIVE", "{method}: {refused}");
    }
    ok(new.call("run.append_event", moves("run-1", "running")));
}

/// After a restart no worker of the earlier start can hold a run, because every run token died with that kernel.
#[test]
fn a_run_of_an_earlier_start_is_taken_over_at_once() {
    let home = Home::new();
    let mut kernel = start(&home);
    let mut before = system(&home);
    let token = submitted(&mut before, "run-1");
    let mut old = worker(&home, &token);
    ok(old.call("run.append_event", moves("run-1", "running")));
    kernel.stop();
    let _kernel = start(&home);
    let mut system = system(&home);
    let taken = take_over(&mut system, "take", "run-1");
    assert_eq!(ok(taken.clone())["run"]["state"], json!("running"));
    let mut new = worker(&home, &token_of(&taken));
    ok(new.call("run.append_event", moves("run-1", "verifying")));
    ok(new.call(
        "run.finish",
        json!({"command_id": "fin", "run_id": "run-1", "receipt": receipt("run-1", "succeeded", None, "passed")}),
    ));
    let refused = system.call(
        "run.submit",
        json!({"command_id": "again", "contract": contract("run-1")}),
    );
    assert_eq!(
        code_of(&refused),
        "ERR_COMMAND_CONFLICT",
        "one run, one end"
    );
}
