//! The start of a job that is sent again, at the same moment or for something else (plan §7.6, H1): one program, one answer, and nobody is
//! told to come again for what will never be good. `jobs.rs` has the repeats while one job runs, and `jobs_kill.rs` those after a kill.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::jobs::{a_run, approved_job, assert_runs, job_request, told, wait_for_state};
use common::machine::{ok, project, refused, start_calm};
use common::sandbox::{approved, wait_for, wish};
use serde_json::{Value, json};
use std::sync::Barrier;

/// A job can run for a day. One ID for it and for a command is a mistake that no waiting repairs, whichever of the two runs.
#[test]
fn one_id_for_a_job_and_a_command_is_refused_at_once_while_either_runs() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    // Its limit is long, so it is still at work when a slow computer asks after it.
    let (text, long) = ("touch began; sleep 600", Some(600_000));
    let approval = approved_job(&home, "same-1-q", lease, text, long);
    let request = job_request("same-1", lease, text, &approval, long);
    let started = ok(&mut system, "jobs.start", request);
    let job_id = started["job_id"].as_str().unwrap();
    wait_for(&root.join("began"));
    let command = wish("same-1", lease, "ls");
    let code = refused(&mut system, "trust.run_sandboxed", command);
    assert_eq!(code, "ERR_COMMAND_CONFLICT");
    assert_runs(&mut home.owner(), job_id);
    let stop = json!({"command_id": "stop-1", "job_id": job_id});
    ok(&mut home.owner(), "jobs.stop", stop);
    wait_for_state(&mut home.owner(), job_id, "ended");

    let text = "touch waits; while [ -e waits ]; do sleep 0.1; done";
    let mut command = wish("same-2", lease, text);
    command["approval_id"] = approved(&home, "same-2-q", lease, text);
    std::thread::scope(|scope| {
        let runs = scope.spawn(|| ok(&mut home.system(), "trust.run_sandboxed", command.clone()));
        wait_for(&root.join("waits"));
        let approval = approved_job(&home, "same-3-q", lease, text, None);
        let job = job_request("same-2", lease, text, &approval, None);
        let as_a_job = refused(&mut system, "jobs.start", job);
        let other = refused(
            &mut system,
            "trust.run_sandboxed",
            wish("same-2", lease, "ls"),
        );
        // The same words are good when the command has ended, so this one may come again.
        let same = refused(&mut system, "trust.run_sandboxed", command.clone());
        std::fs::remove_file(root.join("waits")).unwrap();
        let first = runs.join().unwrap();
        assert_eq!(
            [as_a_job, other, same],
            ["ERR_COMMAND_CONFLICT", "ERR_COMMAND_CONFLICT", "ERR_PAUSED"]
        );
        let later = ok(&mut system, "trust.run_sandboxed", command.clone());
        assert_eq!(later, first);
    });
}

/// Whoever is told to come again gets the first answer in the end, and one program has run.
#[test]
fn starts_at_the_same_moment_are_one_job_with_one_answer() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (_system, lease, session) = a_run(&home, &root);
    for round in 0..5 {
        let text = format!("echo once >> count-{round}.txt");
        let approval = approved_job(&home, &format!("job-q{round}"), lease, &text, None);
        let request = job_request(&format!("job-{round}"), lease, &text, &approval, None);
        let together = Barrier::new(4);
        let answers: Vec<Value> = std::thread::scope(|scope| {
            let calls: Vec<_> = (0..4)
                .map(|_| {
                    let mut client = home.system();
                    let (request, together) = (&request, &together);
                    scope.spawn(move || {
                        together.wait();
                        loop {
                            let answer = client.call("jobs.start", request.clone());
                            if answer["error"]["data"]["code"] != "ERR_PAUSED" {
                                return answer["result"].clone();
                            }
                        }
                    })
                })
                .collect();
            calls.into_iter().map(|call| call.join().unwrap()).collect()
        });
        assert!(answers[0]["job_id"].is_string(), "{answers:?}");
        assert!(answers.iter().all(|one| *one == answers[0]), "{answers:?}");
        let job_id = answers[0]["job_id"].as_str().unwrap();
        wait_for_state(&mut home.owner(), job_id, "ended");
        let count = std::fs::read_to_string(root.join(format!("count-{round}.txt"))).unwrap();
        assert_eq!(count, "once\n");
    }
    assert_eq!(told(&mut home.system(), &session).len(), 5);
}
