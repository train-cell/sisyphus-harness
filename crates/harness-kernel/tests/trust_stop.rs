//! The end of commands in the sandbox: by a stop, a cancel, the end of the kernel, and when their outcome cannot be written down.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::machine::{
    contract, copy_of, decision, ok, project, refused, repository, run_in, session, start_calm,
    submit, submitted_in,
};
use common::sandbox::{RUN, approved, effects, wait_for, wish};
use common::work;
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;

/// Runs a command that writes `began` and then goes on for a long time, while `stop` ends it.
fn stopped_by(stop: impl FnOnce(&Home, &str)) -> (Home, common::Kernel, Value) {
    stopped_by_in("touch began; sleep 50; touch ended", |home, token, _| {
        stop(home, token);
    })
}

/// The same with another command. `stop` gets the project too.
fn stopped_by_in(
    command: &str,
    stop: impl FnOnce(&Home, &str, &Path),
) -> (Home, common::Kernel, Value) {
    let home = Home::new();
    let kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let submitted = submitted_in(&mut system, RUN, &root, "ask");
    let lease = submitted["run"]["lease_epoch"].as_i64().unwrap();
    let token = submitted["run_token"].as_str().unwrap();
    let approval = approved(&home, "cmd-q", lease, command);
    let mut request = wish("cmd-1", lease, command);
    request["approval_id"] = approval;
    let answer = std::thread::scope(|scope| {
        let request = &request;
        let running = scope.spawn(move || {
            system.wait_up_to(Duration::from_secs(120));
            system.call("trust.run_sandboxed", request.clone())
        });
        wait_for(&root.join("began"));
        // The same command from another connection does not start a second time.
        assert_eq!(
            refused(&mut home.system(), "trust.run_sandboxed", request.clone()),
            "ERR_PAUSED"
        );
        stop(&home, token, &root);
        running.join().unwrap()
    });
    assert!(!root.join("ended").exists());
    (home, kernel, answer)
}

#[test]
fn a_stop_ends_the_commands_of_a_run_and_a_repeat_of_it_stops_nothing_new() {
    let stop = json!({"command_id": "cmd-stop", "run_id": RUN});
    let (home, _kernel, answer) = stopped_by(|home, _| {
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
    let (home, _kernel, answer) = stopped_by(|home, _| {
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

/// A helper works in a folder of its own. Whoever stops the task means the helper too.
#[test]
fn the_end_of_a_task_stops_the_commands_of_its_helpers() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    repository(&root);
    submitted_in(&mut system, "run-lead", &root, "accept_edits");
    let copy = copy_of(&home, &root, "αντίγραφο");
    session(&mut system, "sess-helper", "tui");
    let caps = json!({"max_tokens": 1000});
    let mut below = contract(RUN, "sess-helper", copy.to_str().unwrap(), caps);
    below["mode"] = json!("worktree");
    let helper = submit(&mut system, below, json!({"parent_run_id": "run-lead"}));
    let mut worker = work::worker(&home, helper["run_token"].as_str().unwrap());
    let command = "touch began; sleep 50; touch ended";
    let mut request = wish("cmd-1", 0, command);
    request["approval_id"] = approved(&home, "cmd-q", 0, command);
    let answer = std::thread::scope(|scope| {
        let running = scope.spawn(|| {
            system.wait_up_to(Duration::from_secs(120));
            system.call("trust.run_sandboxed", request)
        });
        wait_for(&copy.join("began"));
        let cancel = json!({"command_id": "cmd-c", "run_id": "run-lead"});
        ok(&mut home.owner(), "run.cancel", cancel);
        running.join().unwrap()
    });
    assert_eq!(answer["result"]["end"], json!("stopped"), "{answer}");
    assert!(!copy.join("ended").exists());
    let run = ok(&mut home.system(), "run.get", json!({"run_id": RUN}));
    assert_eq!(
        (&run["state"], &run["state_reason"]),
        (&json!("cancelled"), &json!("above_ended"))
    );
    let late = worker.call("run.append_event", work::moves(RUN, "running"));
    assert!(late.get("error").is_some(), "{late}");
}

/// A call of the owner that takes a run from its lost worker.
fn lost(method: &str, home: &Home) {
    let mut owner = home.owner();
    owner.wait_up_to(Duration::from_secs(60));
    let call = json!({"command_id": "cmd-lost", "run_id": RUN});
    work::ok(work::until_lost(|| owner.call(method, call.clone())));
}

fn resumed(home: &Home, token: &str) {
    let mut worker = work::worker(home, token);
    work::ok(worker.call("run.append_event", work::moves(RUN, "running")));
    work::ok(worker.call("run.append_event", work::moves(RUN, "waiting_input")));
    drop(worker);
    lost("run.resume", home);
}

fn finished(home: &Home, token: &str) {
    let mut worker = work::worker(home, token);
    worker.wait_up_to(Duration::from_secs(60));
    work::ok(worker.call("run.append_event", work::moves(RUN, "running")));
    let mut receipt = work::receipt(RUN, "failed", Some("gave_up"), "failed");
    let open = &effects(&mut home.system())[0];
    receipt["outstanding_effects"] = json!([{
        "effect_id": open["effect_id"], "run_id": RUN, "kind": open["kind"], "target": open["target"],
        "state": open["state"], "approval_id": open["approval_id"]
    }]);
    receipt["approvals"] = json!([open["approval_id"]]);
    work::ok(worker.call(
        "run.finish",
        json!({"command_id": "cmd-end", "run_id": RUN, "receipt": receipt}),
    ));
}

type Taking = fn(&Home, &str);
/// The calls after which somebody else works in the project, or nobody.
const TAKING: [(&str, Taking); 4] = [
    ("take_over", |home, _| lost("run.take_over", home)),
    ("close", |home, _| lost("run.close", home)),
    ("resume", resumed),
    ("finish", finished),
];

/// Whoever loses the run must not change the project any more: the next worker looks at what is there, and goes on from it.
#[test]
fn a_run_that_changes_hands_or_ends_has_no_command_that_goes_on() {
    for (method, taking) in TAKING {
        let (_home, _kernel, answer) = stopped_by(taking);
        // Nobody may write down for the old lease how the command ended, so its caller hears an error or that it was stopped.
        let is_told = answer.get("error").is_some() || answer["result"]["end"] == json!("stopped");
        assert!(is_told, "{method}: {answer}");
    }
}

/// The command does not hear the question to end, and goes on until it is killed. The answer comes after that: with it the next worker
/// gets its token and begins.
#[test]
fn the_answer_comes_when_the_old_command_has_ended() {
    let deaf = "trap '' TERM; touch began; i=0; while [ $i -lt 1000 ]; do i=$((i+1)); echo x >> alive; sleep 0.05; done; touch ended";
    std::thread::scope(|scope| {
        for (method, taking) in TAKING {
            scope.spawn(move || {
                stopped_by_in(deaf, |home, token, root| {
                    taking(home, token);
                    let size = || std::fs::metadata(root.join("alive")).unwrap().len();
                    let at_the_answer = size();
                    std::thread::sleep(Duration::from_secs(1));
                    assert_eq!(size(), at_the_answer, "{method}: it still writes");
                });
            });
        }
    });
}

/// The caller may lose the answer and ask again, while the next worker is already at work.
#[test]
fn a_repeated_take_over_leaves_the_commands_of_the_next_worker() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    run_in(&mut system, RUN, &root, "worktree");
    let take = json!({"command_id": "cmd-take", "run_id": RUN});
    let taken = work::ok(work::until_lost(|| {
        system.call("run.take_over", take.clone())
    }));
    let lease = taken["run"]["lease_epoch"].as_i64().unwrap();
    let command = "touch began; while [ ! -e go ]; do sleep 0.1; done";
    let mut request = wish("cmd-1", lease, command);
    request["approval_id"] = approved(&home, "cmd-q", lease, command);
    let answer = std::thread::scope(|scope| {
        let running = scope.spawn(|| {
            let mut client = home.system();
            client.wait_up_to(Duration::from_secs(120));
            client.call("trust.run_sandboxed", request)
        });
        wait_for(&root.join("began"));
        assert_eq!(ok(&mut system, "run.take_over", take), taken);
        std::fs::write(root.join("go"), "").unwrap();
        running.join().unwrap()
    });
    assert_eq!(answer["result"]["end"], json!("exited"), "{answer}");
}

#[test]
fn a_kernel_that_stops_leaves_no_command_behind() {
    let (home, mut kernel, answer) = stopped_by(|home, _| {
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
            client.wait_up_to(Duration::from_secs(120));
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
            client.wait_up_to(Duration::from_secs(120));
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

#[test]
fn a_stop_of_one_command_ends_only_that_command() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let mut system = home.system();
    let submitted = submitted_in(&mut system, RUN, &root, "ask");
    let lease = submitted["run"]["lease_epoch"].as_i64().unwrap();
    let state_before = submitted["run"]["state"].clone();
    let first = "touch began-a; sleep 50; touch ended-a";
    let second = "touch began-b; sleep 50; touch ended-b";
    let mut request_a = wish("cmd-a", lease, first);
    request_a["approval_id"] = approved(&home, "cmd-qa", lease, first);
    let mut request_b = wish("cmd-b", lease, second);
    request_b["approval_id"] = approved(&home, "cmd-qb", lease, second);
    let (ended_a, ended_b) = std::thread::scope(|scope| {
        let mut one = home.system();
        let mut two = home.system();
        let (request_a, request_b) = (&request_a, &request_b);
        let running_a = scope.spawn(move || one.call("trust.run_sandboxed", request_a.clone()));
        let running_b = scope.spawn(move || two.call("trust.run_sandboxed", request_b.clone()));
        wait_for(&root.join("began-a"));
        wait_for(&root.join("began-b"));
        // The stop names the command of the first call only. The run stays open and the other command goes on.
        let stopped = ok(
            &mut home.owner(),
            "trust.kill_sandbox",
            json!({"command_id": "stop-a", "run_id": RUN, "call_id": "cmd-a"}),
        );
        assert_eq!(stopped["stopped"], json!(1), "{stopped}");
        let ended_a = running_a.join().unwrap();
        assert!(!root.join("ended-b").exists(), "the other command went on");
        assert!(!root.join("ended-a").exists(), "the stopped command ended");
        let rest = ok(
            &mut home.owner(),
            "trust.kill_sandbox",
            json!({"command_id": "stop-all", "run_id": RUN}),
        );
        assert_eq!(rest["stopped"], json!(1), "{rest}");
        (ended_a, running_b.join().unwrap())
    });
    assert_eq!(ended_a["result"]["end"], json!("stopped"), "{ended_a}");
    assert_eq!(ended_b["result"]["end"], json!("stopped"), "{ended_b}");
    assert_eq!(
        ok(&mut system, "run.get", json!({"run_id": RUN}))["state"],
        state_before,
        "the run is as open as it was"
    );
}
