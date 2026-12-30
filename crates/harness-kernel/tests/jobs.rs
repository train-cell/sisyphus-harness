//! Jobs (plan §7.6 "Background jobs"): a command that goes on after its turn, reports once, and ends only by its sandbox's stop or by its
//! own limits. Each test runs the real kernel, the real sandbox and real processes in a temporary home and project.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::jobs::{
    a_run, approved_job, assert_runs, job_request, output_of, told, wait_for_state,
};
use common::machine::{
    PROJECT, contract, decision, ok, project, refused, session, start_calm, start_on_machine,
    submit,
};
use common::sandbox::{RUN, approved, wait_for, wish};
use common::{Home, start};
use serde_json::json;

/// A job with this limit is still at work when a slow computer asks after it. `wish` alone gives it a minute.
const LONG: Option<u64> = Some(600_000);

#[test]
fn a_job_goes_on_after_its_turn_and_nobody_waits_for_it() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, session) = a_run(&home, &root);
    let text = "touch began; sleep 2; touch ended";
    let approval = approved_job(&home, "job-q", lease, text, None);
    let request = job_request("job-1", lease, text, &approval, None);
    let started = ok(&mut system, "jobs.start", request);
    assert_eq!(started["state"], json!("running"), "{started}");
    assert_eq!(started["run_id"], json!(RUN));
    let job_id = started["job_id"].as_str().unwrap().to_owned();
    // The turn is over: the client goes away, and the job goes on without anybody who waits.
    drop(system);
    wait_for(&root.join("ended"));
    let mut owner = home.owner();
    let ended = wait_for_state(&mut owner, &job_id, "ended");
    assert_eq!(ended["end"]["end"], json!("exited"), "{ended}");
    assert_eq!(ended["end"]["code"], json!(0));
    assert_eq!(output_of(&mut owner, &job_id), b"");
    // The end is told to the session once, as a job message of its run.
    let messages = told(&mut home.system(), &session);
    assert_eq!(messages.len(), 1, "{messages:?}");
    assert_eq!(messages[0]["kind"], json!("job"));
    assert_eq!(messages[0]["job_id"], json!(job_id));
    assert_eq!(messages[0]["end"], json!("exited"));
}

#[test]
fn a_start_that_comes_again_while_the_job_runs_gets_the_first_answer() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    let text = "echo once >> count.txt; sleep 600";
    let approval = approved_job(&home, "job-q", lease, text, LONG);
    let request = job_request("job-1", lease, text, &approval, LONG);
    let first = ok(&mut system, "jobs.start", request.clone());
    wait_for(&root.join("count.txt"));
    // The answer was lost on its way, so another connection sends the same command again.
    assert_eq!(ok(&mut home.system(), "jobs.start", request), first);
    let listed = ok(&mut home.owner(), "jobs.list", json!({"limit": 10}));
    assert_eq!(listed.as_array().unwrap().len(), 1, "{listed}");
    let job_id = first["job_id"].as_str().unwrap();
    // Both answers came while it works, and not because it had ended.
    assert_runs(&mut home.owner(), job_id);
    let stop = json!({"command_id": "stop-1", "job_id": job_id});
    ok(&mut home.owner(), "jobs.stop", stop);
    wait_for_state(&mut home.owner(), job_id, "ended");
    let count = std::fs::read_to_string(root.join("count.txt")).unwrap();
    assert_eq!(count, "once\n");
}

#[test]
fn a_start_with_the_id_of_a_job_that_runs_is_told_at_once_when_its_words_are_others() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    let text = "echo once >> count.txt; sleep 600";
    let approval = approved_job(&home, "job-q", lease, text, LONG);
    let request = job_request("job-1", lease, text, &approval, LONG);
    let first = ok(&mut system, "jobs.start", request.clone());
    let others = [
        job_request("job-1", lease, "touch other.txt", &approval, LONG),
        job_request("job-1", lease, text, &approval, Some(59_000)),
        job_request("job-1", lease + 1, text, &approval, LONG),
    ];
    for other in others {
        // It would never be good, however long the caller waits.
        let code = refused(&mut system, "jobs.start", other);
        assert_eq!(code, "ERR_COMMAND_CONFLICT");
    }
    // The owner has no right to start a job, so it hears nothing of this one here either.
    assert_eq!(
        refused(&mut home.owner(), "jobs.start", request.clone()),
        "ERR_DENIED"
    );
    let foreign = json!({"jsonrpc": "2.0", "id": "foreign", "method": "jobs.start", "params": request,
        "caller": {"principal": {"kind": "system", "id": "system"}, "project_id": "proj-other"}});
    let answer = system.call_with(foreign);
    assert_eq!(
        answer["error"]["data"]["code"],
        json!("ERR_DENIED"),
        "{answer}"
    );
    assert_eq!(ok(&mut system, "jobs.start", request), first);
    let job_id = first["job_id"].as_str().unwrap();
    assert_runs(&mut home.owner(), job_id);
    let stop = json!({"command_id": "stop-1", "job_id": job_id});
    ok(&mut home.owner(), "jobs.stop", stop);
    wait_for_state(&mut home.owner(), job_id, "ended");
    assert!(!root.join("other.txt").exists());
}

#[test]
fn a_job_ends_once_and_is_told_once_when_two_look_at_it() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, session) = a_run(&home, &root);
    let approval = approved_job(&home, "job-q", lease, "touch began; echo ready", None);
    let request = job_request("job-1", lease, "touch began; echo ready", &approval, None);
    let job_id = ok(&mut system, "jobs.start", request)["job_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut first = home.owner();
    let mut second = home.owner();
    wait_for_state(&mut first, &job_id, "ended");
    // Two readers and a stop at the same time, after the end: nothing is told twice and nothing stops.
    let stop = json!({"command_id": "stop-1", "job_id": job_id});
    let answers = std::thread::scope(|scope| {
        let one = scope.spawn(|| first.call("jobs.stop", stop.clone()));
        let two = scope.spawn(|| second.call("jobs.read", json!({"job_id": job_id, "limit": 64})));
        (one.join().unwrap(), two.join().unwrap())
    });
    assert!(answers.1.get("result").is_some(), "{answers:?}");
    assert_eq!(answers.0["result"]["stopped"], json!(false), "{answers:?}");
    assert_eq!(told(&mut home.system(), &session).len(), 1);
    assert_eq!(output_of(&mut home.owner(), &job_id), b"ready\n");
}

/// The end of a job is written down before its place in the list is free. Whoever stops it in between is told that nothing was stopped.
#[test]
fn a_stop_right_after_the_end_of_a_job_says_that_it_stopped_nothing() {
    let home = Home::new();
    let gate = home.marker("gate");
    let hold = format!("kernel.job.after_end:{}", gate.display());
    let _kernel = start_on_machine(&home, &[("HARNESS_HOLD", &hold)]);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    let text = "touch began; echo ready";
    let approval = approved_job(&home, "job-q", lease, text, None);
    let request = job_request("job-1", lease, text, &approval, None);
    let job_id = ok(&mut system, "jobs.start", request)["job_id"]
        .as_str()
        .unwrap()
        .to_owned();
    wait_for(&home.marker("gate.here"));
    let mut owner = home.owner();
    wait_for_state(&mut owner, &job_id, "ended");
    let stop = json!({"command_id": "stop-1", "job_id": job_id});
    // The place in the list goes with the hold, and nobody waits for that.
    let answer = ok(&mut owner.at_once(), "jobs.stop", stop);
    assert_eq!(answer["stopped"], json!(false), "{answer}");
    std::fs::write(&gate, "").unwrap();
}

/// A job can end while somebody stops it, after the stop has found its place in the list. The end is written down then, and it is seen.
#[test]
fn a_stop_that_is_under_way_when_a_job_ends_says_that_it_stopped_nothing() {
    let home = Home::new();
    let (ended, asked) = (home.marker("ended"), home.marker("asked"));
    let hold = format!(
        "kernel.job.after_end:{};kernel.stop_job.after_place:{}",
        ended.display(),
        asked.display()
    );
    let _kernel = start_on_machine(&home, &[("HARNESS_HOLD", &hold)]);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    let text = "touch began; until [ -e go ]; do sleep 0.05; done";
    let approval = approved_job(&home, "job-q", lease, text, None);
    let request = job_request("job-1", lease, text, &approval, None);
    let job_id = ok(&mut system, "jobs.start", request)["job_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let stop = json!({"command_id": "stop-1", "job_id": job_id});
    let answer = std::thread::scope(|scope| {
        let stopped = scope.spawn(|| ok(&mut home.owner().at_once(), "jobs.stop", stop));
        wait_for(&home.marker("asked.here"));
        std::fs::write(root.join("go"), "").unwrap();
        wait_for(&home.marker("ended.here"));
        std::fs::write(&asked, "").unwrap();
        stopped.join().unwrap()
    });
    assert_eq!(answer["stopped"], json!(false), "{answer}");
    let job = wait_for_state(&mut home.owner(), &job_id, "ended");
    assert_eq!(job["end"]["end"], json!("exited"), "{job}");
    std::fs::write(&ended, "").unwrap();
}

#[test]
fn a_job_of_a_killed_kernel_is_lost_and_told_once_at_the_next_start() {
    let home = Home::new();
    let mut kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, session) = a_run(&home, &root);
    let text = "touch began; sleep 60; touch ended";
    let approval = approved_job(&home, "job-q", lease, text, Some(120_000));
    let request = job_request("job-1", lease, text, &approval, Some(120_000));
    let job_id = ok(&mut system, "jobs.start", request)["job_id"]
        .as_str()
        .unwrap()
        .to_owned();
    wait_for(&root.join("began"));
    drop(system);
    // The kernel is killed hard, the way a crash ends it. The test started it, so the test kills it by its own handle.
    kernel.child.kill().unwrap();
    kernel.child.wait().unwrap();
    let _again = start(&home);
    let mut owner = home.owner();
    let read = ok(
        &mut owner,
        "jobs.read",
        json!({"job_id": job_id, "limit": 1}),
    );
    assert_eq!(read["job"]["state"], json!("lost"), "{read}");
    assert_eq!(read["job"]["end"], json!(null));
    let messages = told(&mut home.system(), &session);
    assert_eq!(messages.len(), 1, "{messages:?}");
    assert_eq!(messages[0]["end"], json!("lost"));
    assert!(!root.join("ended").exists(), "the job did not go on");
}

#[test]
fn a_yes_to_a_command_is_no_yes_to_a_job() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    let text = "touch began; sleep 30";
    // The owner said yes to this command, and not to a job.
    let approval = approved(&home, "cmd-q", lease, text);
    // Also when both have the same time, so that nothing else tells them apart.
    for (id, time) in [("job-1", None), ("job-2", Some(60_000))] {
        let request = job_request(id, lease, text, &approval, time);
        let code = refused(&mut system, "jobs.start", request);
        assert_eq!(
            code, "ERR_APPROVAL_DRIFT",
            "the yes is for a command, not for a job"
        );
    }
    assert!(!root.join("began").exists(), "nothing began");
}

#[test]
fn a_job_asks_for_its_own_yes_and_a_command_refuses_a_job() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    let text = "touch began; sleep 30";
    // The yes of a job is no yes to a command: the same words, run as a command, are refused with it.
    let approval = approved_job(&home, "job-q", lease, text, None);
    let mut as_command = wish("cmd-1", lease, text);
    as_command["approval_id"] = approval;
    let code = refused(&mut system, "trust.run_sandboxed", as_command);
    assert_eq!(
        code, "ERR_APPROVAL_DRIFT",
        "the yes is for a job, not for a command"
    );
    assert!(!root.join("began").exists(), "nothing began");
}

#[test]
fn a_job_over_its_time_limit_ends_and_says_so() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    let text = "touch began; sleep 30";
    let approval = approved_job(&home, "job-q", lease, text, Some(1_000));
    let request = job_request("job-1", lease, text, &approval, Some(1_000));
    let job_id = ok(&mut system, "jobs.start", request)["job_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let ended = wait_for_state(&mut home.owner(), &job_id, "ended");
    assert_eq!(ended["end"]["end"], json!("deadline"), "{ended}");
    assert_eq!(ended["end"]["code"], json!(null));
}

#[test]
fn at_most_eight_jobs_run_at_once_and_the_ninth_is_refused_at_once() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    let mut ids = Vec::new();
    for number in 0..8 {
        // Each job names a file of its own: a yes binds the files that a command names, so one that touches a file of another job
        // would change what that job was approved for.
        let text = format!("touch began-{number}; sleep 600");
        let id = format!("job-{number}");
        let approval = approved_job(&home, &format!("q-{number}"), lease, &text, LONG);
        let request = job_request(&id, lease, &text, &approval, LONG);
        ids.push(ok(&mut system, "jobs.start", request)["job_id"].clone());
    }
    let text = "touch began-9; sleep 600";
    let approval = approved_job(&home, "q-9", lease, text, LONG);
    let ninth = job_request("job-9", lease, text, &approval, LONG);
    let code = refused(&mut home.system().at_once(), "jobs.start", ninth);
    assert_eq!(code, "ERR_PAUSED");
    for (number, id) in ids.iter().enumerate() {
        let stop = json!({"command_id": format!("stop-{number}"), "job_id": id});
        ok(&mut home.owner(), "jobs.stop", stop);
    }
    for id in ids {
        wait_for_state(&mut home.owner(), id.as_str().unwrap(), "ended");
    }
}

#[test]
fn jobs_stop_ends_only_the_job_that_is_asked() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    let text_a = "touch began-a; sleep 30";
    let text_b = "touch began-b; sleep 30";
    let approval_a = approved_job(&home, "q-a", lease, text_a, None);
    let job_a = ok(
        &mut system,
        "jobs.start",
        job_request("job-a", lease, text_a, &approval_a, None),
    )["job_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let approval_b = approved_job(&home, "q-b", lease, text_b, None);
    let job_b = ok(
        &mut system,
        "jobs.start",
        job_request("job-b", lease, text_b, &approval_b, None),
    )["job_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let stop = json!({"command_id": "stop-a", "job_id": job_a});
    let stopped = ok(&mut home.owner(), "jobs.stop", stop.clone());
    assert_eq!(stopped["stopped"], json!(true));
    // The same command again changes nothing new.
    assert_eq!(ok(&mut home.owner(), "jobs.stop", stop), stopped);
    let ended = wait_for_state(&mut home.owner(), &job_a, "ended");
    assert_eq!(ended["end"]["end"], json!("stopped"), "{ended}");
    let other = ok(
        &mut home.owner(),
        "jobs.read",
        json!({"job_id": job_b, "limit": 1}),
    );
    assert_eq!(other["job"]["state"], json!("running"), "{other}");
    let stop_b = json!({"command_id": "stop-b", "job_id": job_b});
    ok(&mut home.owner(), "jobs.stop", stop_b);
    wait_for_state(&mut home.owner(), &job_b, "ended");
}

#[test]
fn a_job_shows_no_stored_secret_in_its_output_or_its_report() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let value = format!("{}{}", "sk-example-", "q8".repeat(12));
    ok(
        &mut home.owner(),
        "trust.secret_set",
        json!({"name": "a.key", "value": value}),
    );
    std::fs::write(root.join("key.txt"), format!("{value}\n")).unwrap();
    let (mut system, lease, session) = a_run(&home, &root);
    let text = "touch began; cat key.txt; sleep 1";
    let approval = approved_job(&home, "job-q", lease, text, None);
    let job_id = ok(
        &mut system,
        "jobs.start",
        job_request("job-1", lease, text, &approval, None),
    )["job_id"]
        .as_str()
        .unwrap()
        .to_owned();
    wait_for_state(&mut home.owner(), &job_id, "ended");
    let shown = output_of(&mut home.owner(), &job_id);
    let text_shown = String::from_utf8_lossy(&shown);
    assert!(
        !text_shown.contains(&value),
        "the output shows the secret: {text_shown}"
    );
    let report = json!(told(&mut home.system(), &session)).to_string();
    assert!(!report.contains(&value), "the report shows the secret");
}

#[test]
fn a_job_of_a_trial_is_stopped_at_the_next_look_when_its_switch_is_off() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    home.switches(true, true);
    session(&mut system, "sess-eval", "eval");
    let caps = json!({"max_tokens": 1000});
    let trial = contract("run-trial", "sess-eval", root.to_str().unwrap(), caps);
    let submitted = submit(&mut system, trial, json!({"origin_id": "evolve_trial"}));
    let lease = submitted["run"]["lease_epoch"].as_i64().unwrap();
    let text = "touch began; sleep 30";
    let mut question = wish("q-trial", lease, text);
    question["run_id"] = json!("run-trial");
    question["background"] = json!(true);
    let asked = ok(&mut home.system(), "trust.approval_create", question);
    let approval = asked["approval"]["approval_id"].clone();
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        decision(&approval, true, 0),
    );
    let mut request = job_request("job-trial", lease, text, &approval, None);
    request["run_id"] = json!("run-trial");
    let job_id = ok(&mut system, "jobs.start", request)["job_id"]
        .as_str()
        .unwrap()
        .to_owned();
    wait_for(&root.join("began"));
    home.switches(false, true);
    let ended = wait_for_state(&mut home.owner(), &job_id, "ended");
    assert_eq!(ended["end"]["end"], json!("stopped"), "{ended}");
}

#[test]
fn a_job_is_listed_and_read_by_its_session() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, session) = a_run(&home, &root);
    let approval = approved_job(&home, "job-q", lease, "touch began; echo listed", None);
    let job_id = ok(
        &mut system,
        "jobs.start",
        job_request("job-1", lease, "touch began; echo listed", &approval, None),
    )["job_id"]
        .as_str()
        .unwrap()
        .to_owned();
    wait_for_state(&mut home.owner(), &job_id, "ended");
    let mut owner = home.owner();
    let listed = ok(
        &mut owner,
        "jobs.list",
        json!({"session_id": session, "limit": 10}),
    );
    assert_eq!(listed.as_array().unwrap().len(), 1, "{listed}");
    assert_eq!(listed[0]["job_id"], json!(job_id));
    let elsewhere = ok(
        &mut owner,
        "jobs.list",
        json!({"session_id": "sess-none", "limit": 10}),
    );
    assert_eq!(elsewhere, json!([]));
    assert_eq!(output_of(&mut owner, &job_id), b"listed\n");
    assert_eq!(
        refused(
            &mut owner,
            "jobs.read",
            json!({"job_id": "job-unknown", "limit": 10})
        ),
        "ERR_NOT_FOUND"
    );
    assert_eq!(
        refused(
            &mut owner,
            "jobs.stop",
            json!({"command_id": "stop-x", "job_id": "job-unknown"})
        ),
        "ERR_NOT_FOUND"
    );
}

#[test]
fn a_job_is_listed_only_for_the_project_that_the_caller_claims() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, session) = a_run(&home, &root);
    let approval = approved_job(&home, "job-q", lease, "touch began; echo here", None);
    let job_id = ok(
        &mut system,
        "jobs.start",
        job_request("job-1", lease, "touch began; echo here", &approval, None),
    )["job_id"]
        .as_str()
        .unwrap()
        .to_owned();
    wait_for_state(&mut home.owner(), &job_id, "ended");
    let mut owner = home.owner();
    let mut listed = |project_id: &str| {
        owner.call_with(json!({
            "jsonrpc": "2.0", "id": "req-claim", "method": "jobs.list",
            "params": {"session_id": session, "limit": 10},
            "caller": {"principal": {"kind": "owner", "id": "owner"}, "project_id": project_id},
        }))
    };
    let mine = listed(PROJECT);
    assert_eq!(mine["result"][0]["job_id"], json!(job_id), "{mine}");
    let other = listed("proj-beta");
    assert_eq!(other["result"], json!([]), "{other}");
}
