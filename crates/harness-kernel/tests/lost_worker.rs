//! Taking over or closing the run of a lost worker, over the socket and with the real kernel (decision 0002, "A lost
//! worker"). A worker is lost when its last connection has ended and it does not come back.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::in_process::{RUN as FOLLOWED, World};
use common::kills::{assert_proof, doomed_at, killed_at_a_fault_point, wait_death};
use common::work::{
    begins_write, code_of, contract, moves, ok, receipt, submitted, system, token_of, until_lost,
    with_effect, worker,
};
use common::{Client, Home, start, wait_for_socket};
use harness_kernel::workers::{GRACE, abandon_ended};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::runs::{self, CommandKey, SubmitRun};
use harness_protocol::contracts_generated::run_generated::EffectState;
use serde_json::{Value, json};
use std::sync::Barrier;
use std::time::{Duration, Instant};

fn take_over(client: &mut Client, command: &str, run_id: &str) -> Value {
    client.call(
        "run.take_over",
        json!({"command_id": command, "run_id": run_id}),
    )
}

/// What the list and the view of one run say about its worker. They have to say the same.
fn is_told_as_lost(client: &mut Client, run_id: &str) -> bool {
    let listed = ok(client.call("run.list", json!({})));
    let of_list = listed["runs"].as_array().unwrap().iter();
    let of_list = of_list.clone().find(|run| run["run_id"] == run_id).unwrap()["is_lost"].clone();
    let one = ok(client.call("run.review", json!({"run_id": run_id})));
    assert_eq!(of_list, one["is_lost"], "{run_id}: {listed}");
    of_list.as_bool().unwrap()
}

#[test]
fn a_run_whose_program_is_gone_is_told_as_lost_and_no_other() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let gone = worker(&home, &submitted(&mut system, "run-gone"));
    let mut at_work = worker(&home, &submitted(&mut system, "run-at-work"));
    let mut waits = worker(&home, &submitted(&mut system, "run-waits"));
    let mut ended = worker(&home, &submitted(&mut system, "run-ended"));
    ok(waits.call("run.append_event", moves("run-waits", "running")));
    ok(waits.call("run.append_event", moves("run-waits", "waiting_input")));
    ok(ended.call("run.append_event", moves("run-ended", "running")));
    ok(system.call(
        "run.cancel",
        json!({"run_id": "run-ended", "command_id": "end", "reason": "user_cancelled"}),
    ));
    let all = ["run-gone", "run-at-work", "run-waits", "run-ended"];
    for run_id in all {
        assert!(
            !is_told_as_lost(&mut system, run_id),
            "{run_id} has just begun"
        );
    }

    drop((gone, waits, ended));
    assert!(
        !is_told_as_lost(&mut system, "run-gone"),
        "a program can lose its connection and come back at once"
    );
    std::thread::sleep(GRACE + Duration::from_secs(1));
    let lost = all.map(|run_id| is_told_as_lost(&mut system, run_id));
    assert_eq!(lost, [true, false, false, false]);
    // The kernel would give away exactly the one that it tells as lost.
    let refused = take_over(&mut system, "take-1", "run-at-work");
    assert_eq!(code_of(&refused), "ERR_WORKER_ALIVE", "{refused}");
    let taken = ok(take_over(&mut system, "take-2", "run-gone"));
    assert!(
        !is_told_as_lost(&mut system, "run-gone"),
        "somebody has it again"
    );

    // The program of the lease before is still there, or comes back. That says nothing about the new one.
    let new = worker(&home, &token_of(&json!({"result": taken})));
    drop(new);
    std::thread::sleep(GRACE + Duration::from_secs(1));
    assert!(is_told_as_lost(&mut system, "run-gone"));
    ok(at_work.call("run.append_event", moves("run-at-work", "running")));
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

/// The same worker process as before the start: it asks for its run again, as after any lost connection, and repeats the
/// command that it had no answer to. It must not hear "dispatched" for an effect that the ledger calls unknown.
#[test]
fn a_repeat_after_a_start_does_not_say_dispatched_for_an_effect_that_is_unknown() {
    let home = Home::new();
    let mut kernel = start(&home);
    let mut first = system(&home);
    let old = submitted(&mut first, "run-1");
    let submit = json!({"command_id": "submit-again", "contract": contract("run-2")});
    let token = token_of(&first.call("run.submit", submit.clone()));
    drop(old);
    let mut before = worker(&home, &token);
    let effect = with_effect(&mut before, "run-2", "μήνυμα.txt");
    let send = json!({"command_id": "send-1", "run_id": "run-2", "effect_id": effect});
    ok(before.call("run.dispatch_effect", send));
    kernel.stop();

    let _kernel = start(&home);
    let mut system = system(&home);
    let token = token_of(&system.call("run.submit", submit));
    let mut again = Client::connect(&home.socket());
    again.handshake(Some(&token));
    // The kernel tells a worker without a lease so, and closes. It gets no answer to the repeat.
    let told = again.read_raw().unwrap_or_default();
    assert!(told.contains("ERR_STALE_LEASE"), "{told}");
    let taken = ok(take_over(&mut system, "take", "run-2"));
    assert_eq!(taken["run"]["state"], json!("reconciling"));
}

/// A run that waits is still held by the worker that waits.
#[test]
fn a_living_worker_that_waits_keeps_its_run() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let token = submitted(&mut system, "run-1");
    let mut old = worker(&home, &token);
    ok(old.call("run.append_event", moves("run-1", "running")));
    ok(old.call("run.append_event", moves("run-1", "waiting_input")));
    let resume = json!({"command_id": "resume", "run_id": "run-1"});
    let refused = system.call("run.resume", resume.clone());
    assert_eq!(code_of(&refused), "ERR_WORKER_ALIVE", "{refused}");
    ok(old.call("run.append_event", moves("run-1", "running")));
    ok(old.call("run.append_event", moves("run-1", "waiting_input")));
    drop(old);
    let resumed = ok(until_lost(|| system.call("run.resume", resume.clone())));
    assert_eq!(resumed["run"]["lease_epoch"], json!(1));
}

fn state_of(system: &mut Client, run_id: &str, effect: &str) -> Value {
    let review = ok(system.call("run.review", json!({"run_id": run_id})));
    let effects = review["effects"].as_array().expect("the effects");
    let found = effects.iter().find(|one| one["effect_id"] == json!(effect));
    found.expect("the effect")["state"].clone()
}

/// A person who cancels a run does not have to start the kernel again to say what became of its effects.
#[test]
fn the_effects_of_a_cancelled_run_wait_for_its_worker_and_for_a_person_once_it_is_lost() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let token = submitted(&mut system, "run-1");
    let mut old = worker(&home, &token);
    let first = with_effect(&mut old, "run-1", "α.txt");
    let started = ok(old.call("run.append_event", begins_write("run-1", "β.txt")));
    let second = started["effect_ids"][0]
        .as_str()
        .expect("the effect")
        .to_owned();
    for effect in [&first, &second] {
        ok(old.call(
            "run.dispatch_effect",
            json!({"command_id": format!("send-{effect}"), "run_id": "run-1", "effect_id": effect}),
        ));
    }
    let cancel = |run: &str| json!({"command_id": format!("cancel-{run}"), "run_id": run});
    ok(system.call("run.cancel", cancel("run-1")));
    // Its worker lives, however silent it is, and knows best what it has done.
    std::thread::sleep(GRACE + Duration::from_secs(1));
    assert_eq!(state_of(&mut system, "run-1", &second), json!("dispatched"));
    ok(old.call(
        "run.settle_effect",
        json!({"command_id": "done", "run_id": "run-1", "effect_id": first, "outcome": "confirmed"}),
    ));

    drop(old);
    let deadline = Instant::now() + Duration::from_secs(60);
    while state_of(&mut system, "run-1", &second) != json!("unknown") {
        assert!(Instant::now() < deadline, "the effect stays with nobody");
        std::thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(state_of(&mut system, "run-1", &first), json!("confirmed"));
    let looked = json!({"run_id": "run-1", "effect_id": second});
    assert_eq!(
        ok(system.call("run.reconcile", looked))["state"],
        json!("reconciled")
    );
    let run = ok(system.call("run.get", json!({"run_id": "run-1"})));
    assert_eq!(run["state"], json!("cancelled"));

    // A run whose worker is lost already when somebody cancels it has nobody to wait for.
    let mut old = worker(&home, &submitted(&mut system, "run-2"));
    let effect = with_effect(&mut old, "run-2", "γ.txt");
    drop(old);
    std::thread::sleep(GRACE + Duration::from_secs(1));
    ok(system.call("run.cancel", cancel("run-2")));
    assert_eq!(state_of(&mut system, "run-2", &effect), json!("unknown"));
}

/// The kernel has seen that the worker of a cancelled run is lost, and in this moment it comes back. It goes again without a word, and
/// then its effects still have to come to somebody.
#[test]
fn a_worker_that_comes_back_for_a_moment_does_not_leave_its_effects_with_nobody() {
    let world = World::new();
    let app = &world.app;
    let effect = NewEffect {
        kind: "file_write".into(),
        target: "α.txt".into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    };
    let sent = effects::prepare(&app.ledger, FOLLOWED, 0, &effect).unwrap();
    effects::dispatch(&app.ledger, &sent.effect_id, 0).unwrap();
    let state = || effects::get(&app.ledger, &sent.effect_id).unwrap().state;
    let worker = world.worker();
    world.cancel();
    drop(worker);
    std::thread::sleep(GRACE + Duration::from_millis(500));

    let giving = app.workers.giving();
    let back = std::thread::scope(|scope| {
        let look = scope.spawn(|| abandon_ended(app));
        // It has seen a lost worker, and waits for its turn to say so.
        std::thread::sleep(Duration::from_millis(500));
        assert!(!look.is_finished());
        let back = world.worker();
        drop(giving);
        look.join().unwrap();
        back
    });
    assert_eq!(state(), EffectState::Dispatched, "its worker is there");
    drop(back);
    abandon_ended(app);
    assert_eq!(state(), EffectState::Dispatched, "it may come back again");
    std::thread::sleep(GRACE + Duration::from_millis(500));
    abandon_ended(app);
    assert_eq!(state(), EffectState::Unknown);
}

/// A run of this ledger that no worker of this start has ever held.
fn abandoned(world: &World, run_id: &str) {
    let request = SubmitRun {
        key: CommandKey {
            principal: "owner".into(),
            command_id: format!("submit-{run_id}"),
        },
        contract: harness_protocol::decode::decode(&contract(run_id)).expect("a contract"),
        parent_run_id: None,
    };
    runs::submit(&world.app.ledger, request).expect("the run");
}

fn asks(world: &World, method: &str, params: Value) -> Value {
    let request = json!({"jsonrpc": "2.0", "id": "req-1", "method": method, "params": params});
    world
        .session("system.token")
        .handle(request.to_string().as_bytes())
        .message
}

/// Between the commit of a take-over and the sign of life of its new lease there is a moment in which the run looks lost.
#[test]
fn of_many_callers_at_the_same_moment_one_gets_the_run() {
    const CALLERS: usize = 4;
    let world = World::new();
    for round in 0..100 {
        let run = format!("run-{round}");
        abandoned(&world, &run);
        let together = Barrier::new(CALLERS);
        let answers: Vec<Value> = std::thread::scope(|scope| {
            let callers: Vec<_> = (0..CALLERS)
                .map(|caller| {
                    let (world, run, together) = (&world, &run, &together);
                    scope.spawn(move || {
                        let params =
                            json!({"command_id": format!("take-{run}-{caller}"), "run_id": run});
                        together.wait();
                        asks(world, "run.take_over", params)
                    })
                })
                .collect();
            callers
                .into_iter()
                .map(|caller| caller.join().expect("a caller"))
                .collect()
        });
        let given = answers
            .iter()
            .filter(|answer| answer.get("result").is_some());
        assert_eq!(given.count(), 1, "{run}: {answers:?}");
        let lease = runs::get(&world.app.ledger, &run).unwrap().lease_epoch;
        assert_eq!(lease, 1, "{run}");
    }
}

/// The same rule without luck: while one caller gives a run away, no other call decides who holds it.
#[test]
fn a_run_is_given_away_or_closed_by_one_call_at_a_time() {
    let world = World::new();
    abandoned(&world, "run-lost");
    abandoned(&world, "run-closed");
    abandoned(&world, "run-waits");
    let waits = harness_ledger::runs::TransitionRun {
        run_id: "run-waits".into(),
        lease_epoch: 0,
        to: harness_protocol::contracts_generated::run_generated::RunState::Running,
        reason: None,
    };
    runs::transition(&world.app.ledger, &waits).unwrap();
    let to = harness_protocol::contracts_generated::run_generated::RunState::Paused;
    runs::transition(
        &world.app.ledger,
        &harness_ledger::runs::TransitionRun { to, ..waits },
    )
    .unwrap();
    let calls = [
        (
            "run.take_over",
            json!({"command_id": "a", "run_id": "run-lost"}),
        ),
        (
            "run.close",
            json!({"command_id": "b", "run_id": "run-closed"}),
        ),
        (
            "run.resume",
            json!({"command_id": "c", "run_id": "run-waits"}),
        ),
        (
            "run.submit",
            json!({"command_id": "d", "contract": contract("run-new")}),
        ),
    ];
    for (method, params) in calls {
        std::thread::scope(|scope| {
            let giving = world.app.workers.giving();
            let caller = scope.spawn(|| asks(&world, method, params));
            std::thread::sleep(Duration::from_millis(150));
            assert!(!caller.is_finished(), "{method} does not wait");
            drop(giving);
            let answer = caller.join().expect("the caller");
            assert!(answer.get("result").is_some(), "{method}: {answer}");
        });
    }
}

/// Whoever only looks waits as well, but only when a run looks lost: otherwise the list says of a run that begins in this moment that its
/// program has ended.
#[test]
fn a_run_that_is_being_given_to_somebody_is_not_told_as_lost() {
    let world = World::new();
    let looks = [
        ("run.list", json!({"limit": 5}), "/result/runs/0/is_lost"),
        (
            "run.review",
            json!({"run_id": "run-begins"}),
            "/result/is_lost",
        ),
    ];
    let giving = world.app.workers.giving();
    abandoned(&world, "run-begins");
    std::thread::scope(|scope| {
        let looking = looks.clone().map(|(method, params, place)| {
            let world = &world;
            let ask = move || asks(world, method, params).pointer(place).cloned();
            (method, scope.spawn(ask))
        });
        // The lease stands in the ledger, and its sign of life comes now.
        std::thread::sleep(Duration::from_millis(300));
        world.app.workers.expect("run-begins", 0, Instant::now());
        drop(giving);
        for (method, look) in looking {
            assert_eq!(look.join().unwrap(), Some(json!(false)), "{method}");
        }
    });

    // With nothing that looks lost there is nothing to wait for.
    for (method, params, place) in looks {
        std::thread::scope(|scope| {
            let giving = world.app.workers.giving();
            let look = scope.spawn(|| asks(&world, method, params));
            let until = Instant::now() + Duration::from_secs(3);
            while !look.is_finished() && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(10));
            }
            let waited = !look.is_finished();
            drop(giving);
            let answer = look.join().unwrap();
            assert!(!waited, "{method} waits for somebody else");
            assert_eq!(answer.pointer(place), Some(&json!(false)), "{answer}");
        });
    }
}

/// After a new start of the kernel no worker of before can go on: its token is worth nothing. So its runs are told as lost at once, and the
/// kernel gives them away.
#[test]
fn a_new_start_of_the_kernel_tells_the_open_runs_as_lost_and_gives_them_away() {
    let home = Home::new();
    let first = start(&home);
    let mut before = system(&home);
    let mut old = worker(&home, &submitted(&mut before, "run-open"));
    ok(old.call("run.append_event", moves("run-open", "running")));
    let mut waits = worker(&home, &submitted(&mut before, "run-waits"));
    ok(waits.call("run.append_event", moves("run-waits", "running")));
    ok(waits.call("run.append_event", moves("run-waits", "waiting_input")));
    assert!(!is_told_as_lost(&mut before, "run-open"));
    drop(first);

    let _again = start(&home);
    let mut after = system(&home);
    assert!(is_told_as_lost(&mut after, "run-open"));
    assert!(
        !is_told_as_lost(&mut after, "run-waits"),
        "it waits for its person and needs no program"
    );
    ok(take_over(&mut after, "take", "run-open"));
    assert!(!is_told_as_lost(&mut after, "run-open"));
}
