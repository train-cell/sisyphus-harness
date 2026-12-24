//! A command has ended and another program holds the ledger, so nobody can write down how. The kernel keeps that end and writes it later.
//! Until then it serves everybody else, and a stop in between loses nothing (decision D32, plan §5.1).
#![cfg(target_os = "macos")]
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::below::{LEAD, command, lines};
use common::machine::{ok, project, shell, start_calm, start_on_machine, submitted_in};
use common::{Home, Kernel, work};
use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const THREE: &str = "for i in 1 2 3; do echo a >> src/log; done";

/// A kernel with an end that it could not write down, and the program that still holds the ledger.
fn with_an_unwritten_end(home: &Home) -> (Kernel, Connection) {
    home.calm();
    let go = home.marker("go");
    let point = format!("kernel.sandbox.after_run:{}", go.display());
    let kernel = start_on_machine(home, &[("HARNESS_HOLD", &point)]);
    submitted_in(&mut home.system(), LEAD, &project(home), "accept_edits");
    let run = command(home, LEAD, THREE);
    let other = Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    std::thread::scope(|scope| {
        let running = scope.spawn(run);
        let has_ended = home.marker("go.here");
        while !has_ended.exists() {
            assert!(!running.is_finished(), "the command never ran");
            std::thread::sleep(Duration::from_millis(5));
        }
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        std::fs::write(&go, "").unwrap();
        assert_eq!(work::code_of(&running.join().unwrap()), "ERR_LOCKED");
    });
    (kernel, other)
}

fn effect(home: &Home) -> Value {
    ok(&mut home.system(), "run.review", json!({"run_id": LEAD}))["effects"][0].clone()
}

/// Each attempt waits five seconds for the ledger, and there are five seconds between two of them. So one falls into this time for sure.
#[test]
fn a_new_caller_gets_in_at_once_while_an_end_waits_for_the_ledger() {
    let home = Home::new();
    let (_kernel, other) = with_an_unwritten_end(&home);
    let begun = Instant::now();
    let mut slowest = Duration::ZERO;
    while begun.elapsed() < Duration::from_secs(11) {
        let asked = Instant::now();
        assert_eq!(effect(&home)["state"], json!("dispatched"));
        slowest = slowest.max(asked.elapsed());
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(
        slowest < Duration::from_secs(3),
        "a caller waited {slowest:?}"
    );
    other.execute_batch("ROLLBACK").unwrap();
    let free = Instant::now();
    while effect(&home)["state"] == json!("dispatched") {
        assert!(free.elapsed() < Duration::from_secs(60));
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(effect(&home)["state"], json!("unknown"));
}

/// The next kernel says that nobody knows the end. It never runs the command again by itself, also when it is asked in the same words.
fn stopped_by(signal: Signal) {
    let home = Home::new();
    let (mut kernel, other) = with_an_unwritten_end(&home);
    let pid = Pid::from_raw(i32::try_from(kernel.child.id()).unwrap());
    let asked = Instant::now();
    kill(pid, signal).unwrap();
    kernel.child.wait().unwrap();
    assert!(
        asked.elapsed() < Duration::from_secs(30),
        "it did not stop: {:?}",
        asked.elapsed()
    );
    other.execute_batch("ROLLBACK").unwrap();
    drop(other);
    let _next = start_calm(&home);
    let left = effect(&home);
    assert_eq!(left["state"], json!("unknown"), "{left}");
    let again = json!({"command_id": format!("{LEAD}-run"), "run_id": LEAD, "lease_epoch": 0, "request": shell(THREE), "wall_ms": 60_000,
                       "approval_id": left["approval_id"]});
    let again = home.system().call("trust.run_sandboxed", again);
    assert!(again.get("error").is_some(), "{again}");
    assert_eq!(lines(&project(&home)), 3);
    let look = json!({"command_id": "cmd-look", "run_id": LEAD, "effect_id": left["effect_id"]});
    ok(&mut home.owner(), "run.reconcile", look);
    assert_eq!(effect(&home)["state"], json!("reconciled"));
}

#[test]
fn a_kernel_that_is_asked_to_stop_loses_no_unwritten_end() {
    stopped_by(Signal::SIGTERM);
}

#[test]
fn a_kernel_that_is_killed_loses_no_unwritten_end() {
    stopped_by(Signal::SIGKILL);
}
