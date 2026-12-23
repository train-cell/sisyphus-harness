//! The end of commands in the sandbox: by a stop, a cancel, the end of the kernel, and when their outcome cannot be written down.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::machine::{contract, decision, ok, project, refused, run_in, session, start_calm};
use common::sandbox::{RUN, approved, effects, wait_for, wish};
use common::work::{moves, until_lost, worker};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

/// Runs a command that writes `began` and then goes on for a long time, while `stop` ends it.
fn stopped_by(stop: impl FnOnce(&Home)) -> (Home, common::Kernel, Value) {
    let home = Home::new();
    let kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let command = "touch began; sleep 50; touch ended";
    let approval = approved(&home, "cmd-q", lease, command);
    let mut request = wish("cmd-1", lease, command);
    request["approval_id"] = approval;
    let answer = std::thread::scope(|scope| {
        let request = &request;
        let running = scope.spawn(move || {
            system.wait_up_to(Duration::from_secs(90));
            system.call("trust.run_sandboxed", request.clone())
        });
        wait_for(&root.join("began"));
        // The same command from another connection does not start a second time.
        assert_eq!(
            refused(&mut home.system(), "trust.run_sandboxed", request.clone()),
            "ERR_PAUSED"
        );
        stop(&home);
        running.join().unwrap()
    });
    assert!(!root.join("ended").exists());
    (home, kernel, answer)
}

#[test]
fn a_stop_ends_the_commands_of_a_run_and_a_repeat_of_it_stops_nothing_new() {
    let stop = json!({"command_id": "cmd-stop", "run_id": RUN});
    let (home, _kernel, answer) = stopped_by(|home| {
        let stopped = ok(&mut home.owner(), "trust.kill_sandbox", stop.clone());
        assert_eq!(stopped["stopped"], json!(1));
    });
    let mut system = home.system();
    assert_eq!(answer["result"]["end"], json!("stopped"), "{answer}");
    assert_eq!(effects(&mut system)[0]["state"], json!("confirmed"));
    assert_eq!(
        ok(&mut home.owner(), "trust.kill_sandbox", stop)["stopped"],
        json!(1),
        "a repeat"
    );
    let none = ok(
        &mut system,
        "trust.kill_sandbox",
        json!({"command_id": "cmd-stop", "run_id": RUN}),
    );
    assert_eq!(none["stopped"], json!(0), "nothing runs any more");
    assert_eq!(
        refused(
            &mut system,
            "trust.kill_sandbox",
            json!({"run_id": "run-unknown"})
        ),
        "ERR_NOT_FOUND"
    );
}

#[test]
fn a_cancelled_run_has_no_command_that_goes_on() {
    let (home, _kernel, answer) = stopped_by(|home| {
        // No worker of this run has ever connected, so it is lost. Its command is not: it still says how it ended.
        std::thread::sleep(harness_kernel::workers::GRACE);
        ok(
            &mut home.owner(),
            "run.cancel",
            json!({"command_id": "cmd-c", "run_id": RUN}),
        );
    });
    assert_eq!(answer["result"]["end"], json!("stopped"), "{answer}");
    let mut system = home.system();
    assert_eq!(effects(&mut system)[0]["state"], json!("confirmed"));
    let lease = 0;
    let late = system.call("trust.run_sandboxed", wish("cmd-late", lease, "ls"));
    assert!(late.get("error").is_some(), "{late}");
}

/// The run of a lost worker is closed, or given to another one. What the lost one had started wrote into the project for up to an hour
/// more, beside the new worker or in a run that had ended.
#[test]
fn a_command_of_a_lost_worker_ends_when_its_run_is_closed_or_given_away() {
    let command = "touch began; sleep 50; touch ended";
    for (method, state) in [
        ("run.close", "running"),
        ("run.take_over", "running"),
        ("run.resume", "waiting_input"),
    ] {
        let home = Home::new();
        let _kernel = start_calm(&home);
        let mut system = home.system();
        let root = project(&home);
        session(&mut system, "sess-1", "tui");
        let contract = contract(RUN, "sess-1", root.to_str().unwrap(), json!({}));
        let request = json!({"command_id": "cmd-run", "contract": contract});
        let made = ok(&mut system, "run.submit", request);
        let mut lost = worker(&home, made["run_token"].as_str().unwrap());
        ok(&mut lost, "run.append_event", moves(RUN, "running"));
        let mut request = wish("cmd-1", 0, command);
        request["approval_id"] = approved(&home, "cmd-q", 0, command);
        std::thread::scope(|scope| {
            let running = scope.spawn(|| {
                let mut client = home.system();
                client.wait_up_to(Duration::from_secs(90));
                client.call("trust.run_sandboxed", request)
            });
            wait_for(&root.join("began"));
            if state != "running" {
                ok(&mut lost, "run.append_event", moves(RUN, state));
            }
            drop(lost);
            let given = json!({"command_id": "cmd-given", "run_id": RUN});
            let answer = until_lost(|| system.call(method, given.clone()));
            assert!(answer.get("result").is_some(), "{method}: {answer}");
            let since = Instant::now();
            let answer = running.join().unwrap();
            assert!(since.elapsed() < Duration::from_secs(30), "{method}");
            assert_eq!(answer["error"]["data"]["code"], json!("ERR_STALE_LEASE"));
        });
        assert!(!root.join("ended").exists(), "{method}");
        // The lease has ended, so nobody can say what came of the command, and a person looks.
        assert_eq!(
            effects(&mut system)[0]["state"],
            json!("unknown"),
            "{method}"
        );
    }
}

/// The answer of `run.take_over` can get lost. Whoever asks again has commands of its own by then.
#[test]
fn a_repeat_of_a_take_over_stops_nothing_of_the_new_worker() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    run_in(&mut system, RUN, &root, "ask");
    let take = json!({"command_id": "cmd-take", "run_id": RUN});
    let taken = until_lost(|| system.call("run.take_over", take.clone()));
    let lease = taken["result"]["run"]["lease_epoch"].as_i64().unwrap();
    let command = "touch began; while [ ! -e go ]; do sleep 0.1; done";
    let mut request = wish("cmd-1", lease, command);
    request["approval_id"] = approved(&home, "cmd-q", lease, command);
    let answer = std::thread::scope(|scope| {
        let running = scope.spawn(|| {
            let mut client = home.system();
            client.wait_up_to(Duration::from_secs(90));
            client.call("trust.run_sandboxed", request)
        });
        wait_for(&root.join("began"));
        let again = ok(&mut system, "run.take_over", take);
        assert_eq!(again["run"]["lease_epoch"], json!(lease));
        std::fs::write(root.join("go"), "").unwrap();
        running.join().unwrap()
    });
    assert_eq!(answer["result"]["end"], json!("exited"), "{answer}");
}

#[test]
fn a_kernel_that_stops_leaves_no_command_behind() {
    let (home, mut kernel, answer) = stopped_by(|home| {
        ok(&mut home.owner(), "kernel.shutdown", json!({}));
    });
    assert!(kernel.child.wait().unwrap().success());
    // The connection may end before the answer is sent. The next kernel knows it.
    if answer.get("result").is_some() {
        assert_eq!(answer["result"]["end"], json!("stopped"));
    }
    let _kernel = start_calm(&home);
    assert_eq!(effects(&mut home.system())[0]["state"], json!("confirmed"));
}

#[test]
fn a_stop_of_one_run_leaves_the_commands_of_another() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let other = run_in(&mut system, "run-other", &root, "ask");
    let command = "touch other; while [ ! -e go ]; do sleep 0.1; done";
    let mut request = wish("cmd-q", other, command);
    request["run_id"] = json!("run-other");
    let question = ok(&mut system, "trust.approval_create", request.clone());
    let approval = question["approval"]["approval_id"].clone();
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        decision(&approval, true, 0),
    );
    request["approval_id"] = approval;
    request["command_id"] = json!("cmd-1");
    run_in(&mut system, RUN, &root, "ask");
    let answer = std::thread::scope(|scope| {
        let running = scope.spawn(|| {
            let mut client = home.system();
            client.wait_up_to(Duration::from_secs(90));
            client.call("trust.run_sandboxed", request)
        });
        wait_for(&root.join("other"));
        let stopped = ok(&mut system, "trust.kill_sandbox", json!({"run_id": RUN}));
        assert_eq!(stopped["stopped"], json!(0));
        std::fs::write(root.join("go"), "").unwrap();
        running.join().unwrap()
    });
    assert_eq!(answer["result"]["end"], json!("exited"), "{answer}");
}

/// Another program holds the ledger while the command ends, so nobody can write down what became of it. A repeat must not run it again.
#[test]
fn a_command_whose_outcome_could_not_be_written_down_is_for_a_person() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let command = "echo once >> count.txt; while [ ! -e go ]; do sleep 0.1; done";
    let mut request = wish("cmd-1", lease, command);
    request["approval_id"] = approved(&home, "cmd-q", lease, command);
    let answer = std::thread::scope(|scope| {
        let running = scope.spawn(|| {
            let mut client = home.system();
            client.wait_up_to(Duration::from_secs(90));
            client.call("trust.run_sandboxed", request.clone())
        });
        wait_for(&root.join("count.txt"));
        let other = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        std::fs::write(root.join("go"), "").unwrap();
        let answer = running.join().unwrap();
        other.execute_batch("ROLLBACK").unwrap();
        answer
    });
    assert!(answer.get("error").is_some(), "{answer}");
    for _ in 0..2 {
        assert_eq!(
            refused(&mut system, "trust.run_sandboxed", request.clone()),
            "ERR_NEEDS_REVIEW"
        );
    }
    let count = std::fs::read_to_string(root.join("count.txt")).unwrap();
    assert_eq!(count, "once\n");
    assert_ne!(effects(&mut system)[0]["state"], json!("confirmed"));
}
