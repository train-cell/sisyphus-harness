//! The places for commands in the sandbox (plan Appendix J1): as many at once as the machine has room for, of all runs together.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::ability::measured;
use common::machine::{
    contract, decision, ok, project, refused, run_in, session, start_calm, start_on_machine,
    submit, submitted_in,
};
use common::sandbox::{RUN, approved, wait_for, wish};
use common::work::{moves, worker};
use common::{Client, Home, Kernel, kernel_binary, spawn_by, wait_for_socket};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

/// Holds the only place until the file `go` is there.
const FIRST: &str = "touch began; while [ ! -e go ]; do sleep 0.1; done; touch ended";

/// A kernel with one place, and a run of a person whose first command has a yes.
fn one_place() -> (Home, Kernel, PathBuf, Value) {
    let home = Home::new();
    let kernel = start_calm(&home);
    let mut system = home.system();
    ok(
        &mut system,
        "ability.record_hardware",
        measured([4, 1, 1, 1]),
    );
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let mut first = wish("cmd-1", lease, FIRST);
    first["approval_id"] = approved(&home, "cmd-q", lease, FIRST);
    (home, kernel, root, first)
}

fn long(home: &Home) -> Client {
    let mut system = home.system();
    system.wait_up_to(Duration::from_secs(90));
    system
}

/// How many commands of a run found no place at first. The log says it.
fn have_waited(home: &Home, run: &str) -> usize {
    let line = format!("a command of {run} waits for a place");
    std::fs::read_dir(home.path().join("logs"))
        .unwrap()
        .map(|entry| std::fs::read_to_string(entry.unwrap().path()).unwrap())
        .map(|text| text.matches(&line).count())
        .sum()
}

fn wait_until(what: &str, is_so: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(60);
    while !is_so() {
        assert!(Instant::now() < deadline, "never: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_command_waits_until_another_one_has_ended_and_one_that_is_stopped_there_has_done_nothing() {
    let (home, _kernel, root, first) = one_place();
    let mut system = home.system();
    let lease = run_in(&mut system, "run-other", &root, "ask");
    let second = "touch after";
    let mut request = wish("cmd-q2", lease, second);
    request["run_id"] = json!("run-other");
    let question = ok(&mut system, "trust.approval_create", request.clone());
    let approval = question["approval"]["approval_id"].clone();
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        decision(&approval, true, 0),
    );
    request["approval_id"] = approval;
    let stop = json!({"run_id": "run-other"});
    std::thread::scope(|scope| {
        let running = scope.spawn(|| ok(&mut long(&home), "trust.run_sandboxed", first));
        wait_for(&root.join("began"));
        let ask = |id: &str| {
            let mut request = request.clone();
            request["command_id"] = json!(id);
            request
        };
        let (stopped, waits) = (ask("cmd-2"), ask("cmd-3"));
        let other = scope.spawn(|| refused(&mut long(&home), "trust.run_sandboxed", stopped));
        wait_until("it waits", || have_waited(&home, "run-other") == 1);
        // The other command has the only place until `go` is there, and nobody waits for that.
        ok(&mut home.owner().at_once(), "trust.kill_sandbox", stop);
        assert_eq!(other.join().unwrap(), "ERR_PAUSED");
        let review = ok(&mut system, "run.review", json!({"run_id": "run-other"}));
        assert_eq!(review["effects"], json!([]), "it never began");
        // The same yes is still good, because nothing used it.
        let other = scope.spawn(|| ok(&mut long(&home), "trust.run_sandboxed", waits));
        wait_until("it waits", || have_waited(&home, "run-other") == 2);
        assert!(!root.join("after").exists());
        std::fs::write(root.join("go"), "").unwrap();
        assert_eq!(running.join().unwrap()["code"], json!(0));
        assert_eq!(other.join().unwrap()["code"], json!(0));
    });
    assert!(root.join("after").exists());
}

/// What became of a yes: whether it was used, and the effects of its run.
fn used(system: &mut Client, run: &str, approval: &Value) -> (bool, Value) {
    let review = ok(system, "run.review", json!({"run_id": run}));
    let answers = review["approvals"]["answers"].as_array().unwrap();
    let one = answers.iter().find(|one| one["approval_id"] == *approval);
    let used_at = &one.expect("the yes")["used_at"];
    (!used_at.is_null(), review["effects"].clone())
}

/// A run that waits for a person, or is paused, changes nothing. That holds also when it began to wait after its command did, and the yes
/// of the person is still there when the run goes on.
#[test]
fn a_yes_is_not_lost_when_its_run_may_not_act_after_the_wait() {
    for next in ["waiting_input", "paused"] {
        let (home, _kernel, root, first) = one_place();
        let mut system = home.system();
        let made = submitted_in(&mut system, "run-other", &root, "ask");
        let mut own = worker(&home, made["run_token"].as_str().unwrap());
        ok(&mut own, "run.append_event", moves("run-other", "running"));
        let mut request = wish("cmd-q2", 0, "touch late");
        request["run_id"] = json!("run-other");
        let question = ok(&mut system, "trust.approval_create", request.clone());
        let approval = question["approval"]["approval_id"].clone();
        let yes = decision(&approval, true, 0);
        ok(&mut home.owner(), "trust.approval_resolve", yes);
        request["approval_id"] = approval.clone();
        std::thread::scope(|scope| {
            let running = scope.spawn(|| ok(&mut long(&home), "trust.run_sandboxed", first));
            wait_for(&root.join("began"));
            let mut second = request.clone();
            second["command_id"] = json!("cmd-2");
            let waits = scope.spawn(|| refused(&mut long(&home), "trust.run_sandboxed", second));
            wait_until("it waits", || have_waited(&home, "run-other") == 1);
            ok(&mut own, "run.append_event", moves("run-other", next));
            std::fs::write(root.join("go"), "").unwrap();
            running.join().unwrap();
            assert_eq!(waits.join().unwrap(), "ERR_INVALID_TRANSITION", "{next}");
        });
        assert!(!root.join("late").exists());
        let nothing = (false, json!([]));
        assert_eq!(used(&mut system, "run-other", &approval), nothing, "{next}");
        ok(&mut own, "run.append_event", moves("run-other", "running"));
        request["command_id"] = json!("cmd-3");
        ok(&mut long(&home), "trust.run_sandboxed", request);
        assert!(root.join("late").exists());
    }
}

/// Between the look at the rules and the start lies the sandbox, which takes a moment to prepare. Whoever stops the command then finds it
/// not begun, and the yes is as good as before.
#[test]
fn a_command_that_is_stopped_before_it_begins_has_used_no_yes() {
    let home = Home::new();
    home.calm();
    let go = home.marker("go");
    let hold = format!("kernel.sandbox.after_intent:{}", go.display());
    let _kernel = start_on_machine(&home, &[("HARNESS_HOLD", &hold)]);
    let mut system = home.system();
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let mut request = wish("cmd-1", lease, "touch late");
    let approval = approved(&home, "cmd-q", lease, "touch late");
    request["approval_id"] = approval.clone();
    std::thread::scope(|scope| {
        let stopped = request.clone();
        let running = scope.spawn(|| refused(&mut long(&home), "trust.run_sandboxed", stopped));
        wait_for(&home.marker("go.here"));
        let stop = json!({"run_id": RUN});
        ok(&mut home.owner().at_once(), "trust.kill_sandbox", stop);
        std::fs::write(&go, "").unwrap();
        assert_eq!(running.join().unwrap(), "ERR_PAUSED");
    });
    let nothing = (false, json!([]));
    assert_eq!(used(&mut system, RUN, &approval), nothing);
    // The same command may come again, as the answer has said.
    ok(&mut long(&home), "trust.run_sandboxed", request);
    assert!(root.join("late").exists());
}

/// The owner turned the switch off while the command waited. So what was allowed before the wait is asked again after it.
#[test]
fn whoever_has_waited_is_asked_again() {
    let (home, _kernel, root, _) = one_place();
    home.switches(true, true);
    let mut system = home.system();
    // While a person's run is there, no trial begins.
    let cancel = json!({"command_id": "cmd-c", "run_id": RUN});
    ok(&mut home.owner(), "run.cancel", cancel);
    session(&mut system, "sess-eval", "eval");
    for run in ["run-a", "run-b"] {
        let caps = json!({"max_tokens": 1000});
        let contract = contract(run, "sess-eval", root.to_str().unwrap(), caps);
        submit(&mut system, contract, json!({"origin_id": "evolve_trial"}));
    }
    let of = |run: &str, id: &str, text: &str| {
        let mut request = wish(id, 0, text);
        request["run_id"] = json!(run);
        request
    };
    std::thread::scope(|scope| {
        let one = of("run-a", "cmd-long", "sleep 50");
        let first = scope.spawn(|| long(&home).call("trust.run_sandboxed", one));
        // One that comes before the long one finds the place free, so the next one comes, until one waits.
        let mut number = 0;
        let second = loop {
            number += 1;
            let two = of("run-b", &format!("cmd-{number}"), "ls");
            let second = scope.spawn(|| long(&home).call("trust.run_sandboxed", two));
            wait_until("it waits or has ended", || {
                second.is_finished() || have_waited(&home, "run-b") > 0
            });
            if have_waited(&home, "run-b") > 0 && !second.is_finished() {
                break second;
            }
        };
        home.switches(false, true);
        let stop = json!({"run_id": "run-a"});
        let stopped = ok(&mut home.owner().at_once(), "trust.kill_sandbox", stop);
        assert_eq!(stopped["stopped"], json!(1));
        first.join().unwrap();
        let answer = second.join().unwrap();
        assert_eq!(
            answer["error"]["data"]["code"],
            json!("ERR_EVOLUTION_OFF"),
            "{answer}"
        );
    });
}

/// Whoever asked is gone, for example killed. Its command does not begin later behind the back of everybody.
#[test]
fn a_command_whose_client_is_gone_leaves_the_line() {
    let (home, _kernel, root, first) = one_place();
    let mut system = home.system();
    let lease = run_in(&mut system, "run-other", &root, "ask");
    let text = "touch late";
    let mut request = wish("cmd-q2", lease, text);
    request["run_id"] = json!("run-other");
    let question = ok(&mut system, "trust.approval_create", request.clone());
    let approval = question["approval"]["approval_id"].clone();
    let yes = decision(&approval, true, 0);
    ok(&mut home.owner(), "trust.approval_resolve", yes);
    request["approval_id"] = approval;
    request["command_id"] = json!("cmd-late");
    std::thread::scope(|scope| {
        let running = scope.spawn(|| ok(&mut long(&home), "trust.run_sandboxed", first));
        wait_for(&root.join("began"));
        let mut gone = home.system();
        let line = json!({"jsonrpc": "2.0", "id": "late", "method": "trust.run_sandboxed", "params": request});
        gone.send_raw(&line.to_string());
        wait_until("it waits", || have_waited(&home, "run-other") == 1);
        drop(gone);
        // Its connection ends, and with it its place in the line.
        std::thread::sleep(Duration::from_millis(500));
        std::fs::write(root.join("go"), "").unwrap();
        assert_eq!(running.join().unwrap()["code"], json!(0));
    });
    // One more command: with one place it runs after everybody who was before it in the line.
    let mut last = wish("cmd-last", lease, "ls");
    last["run_id"] = json!("run-other");
    assert_eq!(
        ok(&mut long(&home), "trust.run_sandboxed", last)["code"],
        json!(0)
    );
    let review = ok(&mut system, "run.review", json!({"run_id": "run-other"}));
    assert_eq!(review["effects"], json!([]), "it never began");
    assert!(!root.join("late").exists());
}

/// The warden of a command was killed. The command ends with an error, and its place is there for the next one.
#[test]
fn a_place_comes_back_when_the_warden_is_killed() {
    use nix::sys::signal::{Signal, kill};
    let (home, kernel, root, first) = one_place();
    let mut system = home.system();
    let lease = run_in(&mut system, "run-other", &root, "ask");
    std::thread::scope(|scope| {
        let running = scope.spawn(|| refused(&mut long(&home), "trust.run_sandboxed", first));
        wait_for(&root.join("began"));
        let own = kernel.child.id().to_string();
        let wardens = std::process::Command::new("/usr/bin/pgrep")
            .args(["-P", &own, "-f", "sandbox-warden"])
            .output()
            .unwrap();
        for warden in String::from_utf8_lossy(&wardens.stdout).lines() {
            kill(
                nix::unistd::Pid::from_raw(warden.parse().unwrap()),
                Signal::SIGKILL,
            )
            .unwrap();
        }
        assert_eq!(running.join().unwrap(), "ERR_SANDBOX_TEARDOWN");
    });
    let mut next = wish("cmd-next", lease, "ls");
    next["run_id"] = json!("run-other");
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", next)["code"],
        json!(0)
    );
    assert_eq!(have_waited(&home, "run-other"), 0);
}

/// Sends a command until it has run. On a busy computer the last one of many waits longer than a command may, and then the kernel says
/// that nothing began and that the same command may come again. Any other answer is the end.
fn until_it_ran(client: &mut Client, ask: &Value) -> Value {
    let deadline = Instant::now() + Duration::from_secs(300);
    loop {
        let answer = client.call("trust.run_sandboxed", ask.clone());
        let error = &answer["error"]["data"];
        let may_come_again = error["code"] == "ERR_PAUSED" && error["retry"] == "safe";
        if !may_come_again || Instant::now() > deadline {
            return answer;
        }
    }
}

/// macOS gives a program 256 open files until it asks for more. A command that waits holds none of them, and no warden is started for it.
#[test]
fn many_commands_can_wait_and_only_the_one_that_runs_has_a_warden() {
    let home = Home::new();
    home.calm();
    let mut few = Command::new("/bin/sh");
    few.args(["-c", "ulimit -Sn 256 && exec \"$0\" \"$@\""])
        .arg(kernel_binary());
    let machine = home.machine_folder();
    let env = [
        ("HARNESS_SENSORS", machine.to_str().unwrap()),
        ("HARNESS_KEEP_AWAKE", common::machine::KEEPS_AWAKE),
    ];
    let kernel = spawn_by(few, &home.path(), &[], &env);
    wait_for_socket(&home.socket());
    let mut system = home.system();
    ok(
        &mut system,
        "ability.record_hardware",
        measured([4, 1, 1, 1]),
    );
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let mut first = wish("cmd-1", lease, FIRST);
    first["approval_id"] = approved(&home, "cmd-q", lease, FIRST);
    let own = kernel.child.id().to_string();
    let wardens = || {
        let list = Command::new("/usr/bin/pgrep")
            .args(["-P", &own, "-f", "sandbox-warden"])
            .output()
            .unwrap();
        String::from_utf8_lossy(&list.stdout).lines().count()
    };
    std::thread::scope(|scope| {
        let running = scope.spawn(|| ok(&mut long(&home), "trust.run_sandboxed", first));
        wait_for(&root.join("began"));
        let waiting: Vec<_> = (0..50)
            .map(|number| {
                let mut client = long(&home);
                let ask = wish(&format!("cmd-w{number}"), lease, "ls");
                scope.spawn(move || until_it_ran(&mut client, &ask))
            })
            .collect();
        wait_until("all wait", || have_waited(&home, RUN) == 50);
        assert_eq!(wardens(), 1);
        std::fs::write(root.join("go"), "").unwrap();
        assert_eq!(running.join().unwrap()["code"], json!(0));
        for one in waiting {
            let answer = one.join().unwrap();
            assert_eq!(answer["result"]["code"], json!(0), "{answer}");
        }
    });
}

/// A user may have few open files, and then the kernel has fewer places for clients. With all of them taken there is still enough for the
/// ledger and for eight commands that run at the same time.
#[test]
fn eight_commands_run_at_once_while_every_place_for_clients_is_taken() {
    common::more_files_for_this_test();
    // No computer runs more commands at once than it has processors.
    let at_once = std::thread::available_parallelism().unwrap().get().min(8);
    for (files, places) in [(256, 64), (400, 100), (1024, 256)] {
        let home = Home::new();
        home.calm();
        // The usual machine of these tests has memory for five commands.
        home.machine(
            "proc/meminfo",
            "MemTotal: 65536000 kB\nMemAvailable: 32768000 kB\n",
        );
        let mut few = Command::new("/bin/sh");
        few.args(["-c", &format!("ulimit -n {files} && exec \"$0\" \"$@\"")])
            .arg(kernel_binary());
        let machine = home.machine_folder();
        let env = [
            ("HARNESS_SENSORS", machine.to_str().unwrap()),
            ("HARNESS_KEEP_AWAKE", "/bin/sleep"),
        ];
        let _kernel = spawn_by(few, &home.path(), &[], &env);
        wait_for_socket(&home.socket());
        let mut system = home.system();
        let mut profile = measured([8, 8, 1, 1]);
        profile["machine"]["memory_bytes"] = json!(65_536_000_u64 * 1024);
        ok(&mut system, "ability.record_hardware", profile);
        let root = project(&home);
        let lease = run_in(&mut system, RUN, &root, "ask");
        let asks: Vec<Value> = (0..at_once)
            .map(|number| {
                let text = format!(
                    "touch began-{number}; while [ ! -e go ]; do sleep 0.1; done; touch ended-{number}"
                );
                let mut ask = wish(&format!("cmd-{number}"), lease, &text);
                ask["approval_id"] = approved(&home, &format!("cmd-q{number}"), lease, &text);
                ask
            })
            .collect();
        let mut workers: Vec<Client> = asks.iter().map(|_| long(&home)).collect();
        let status = ok(&mut system, "kernel.resource_status", json!({}));
        assert_eq!(status["max_clients"], json!(places));
        let taken = usize::try_from(status["clients"].as_u64().unwrap()).unwrap();
        let mut still: Vec<Client> = (taken..places).map(|_| home.system()).collect();
        std::thread::scope(|scope| {
            let running: Vec<_> = workers
                .iter_mut()
                .zip(asks)
                .map(|(client, ask)| scope.spawn(move || ok(client, "trust.run_sandboxed", ask)))
                .collect();
            for number in 0..at_once {
                wait_for(&root.join(format!("began-{number}")));
            }
            for client in &mut still {
                ok(client, "kernel.ping", json!({}));
            }
            std::fs::write(root.join("go"), "").unwrap();
            for one in running {
                assert_eq!(one.join().unwrap()["code"], json!(0), "{files} files");
            }
        });
    }
}
