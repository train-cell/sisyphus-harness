//! What a job says, and what ends it from outside (plan §7.6): the end of its run, a stop of the kernel, the deadline of its run. Each
//! end is written down once and told once. The real kernel, the real sandbox and real processes, in a temporary home and project.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::jobs::{a_run, approved_job, begun, job_request, output_of, told, wait_for_state};
use common::machine::{
    contract, decision, ok, project, refused, session, start_calm, start_on_machine, submit,
    submitted_in,
};
use common::sandbox::{RUN, effects, wait_for, wish};
use common::work::{receipt, until_lost, worker};
use common::{Client, Home};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, Instant};

/// It writes a line each moment, so a job that goes on shows itself.
const ENDLESS: &str = "touch began; while :; do echo x >> steps; sleep 0.05; done";

/// The file does not grow any more: no process of the job is left.
fn assert_is_quiet(root: &Path) {
    let length = || std::fs::metadata(root.join("steps")).map_or(0, |file| file.len());
    let before = length();
    std::thread::sleep(Duration::from_millis(600));
    assert_eq!(length(), before, "the job goes on");
}

fn assert_stopped_and_told_once(home: &Home, root: &Path, job_id: &str, session: &str) {
    let ended = wait_for_state(&mut home.owner(), job_id, "ended");
    assert_eq!(ended["end"]["end"], json!("stopped"), "{ended}");
    assert_is_quiet(root);
    let messages = told(&mut home.system(), session);
    assert_eq!(messages.len(), 1, "{messages:?}");
    assert_eq!(messages[0]["end"], json!("stopped"));
}

#[test]
fn what_a_job_complains_of_is_in_its_output_and_in_its_report() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, session) = a_run(&home, &root);
    let text = "echo one; sleep 0.3; echo two >&2; sleep 0.3; echo three; sleep 0.3; echo four >&2; exit 3";
    let job_id = begun(&home, &mut system, "job-1", lease, text);
    let ended = wait_for_state(&mut home.owner(), &job_id, "ended");
    assert_eq!(ended["end"]["code"], json!(3), "{ended}");
    let shown = output_of(&mut home.owner(), &job_id);
    assert_eq!(String::from_utf8_lossy(&shown), "one\ntwo\nthree\nfour\n");
    let messages = told(&mut home.system(), &session);
    assert_eq!(messages[0]["tail"], json!("one\ntwo\nthree\nfour\n"));
}

#[test]
fn a_job_that_writes_without_end_is_stopped_and_what_fits_is_kept() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, session) = a_run(&home, &root);
    let job_id = begun(
        &home,
        &mut system,
        "job-1",
        lease,
        "touch began; yes seven77",
    );
    let ended = wait_for_state(&mut home.owner(), &job_id, "ended");
    assert_eq!(ended["end"]["end"], json!("output_limit"), "{ended}");
    let request = json!({"job_id": job_id, "offset": 8 * 70_000, "limit": 16});
    let page = ok(&mut home.owner(), "jobs.read", request);
    assert_eq!(page["total"], json!(8 << 20));
    assert_eq!(page["data_hex"], json!("736576656e37370a".repeat(2)));
    assert_eq!(
        told(&mut home.system(), &session)[0]["log_bytes"],
        json!(8 << 20)
    );
}

/// Two conversations in one project have a job each, with the same words. Each hears of its own, and the end of one is not the end of both.
#[test]
fn each_of_two_sessions_is_told_of_its_own_job_and_of_no_other() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let mut system = home.system();
    let begin = |system: &mut Client, run: &str| {
        let submitted = submitted_in(system, run, &root, "ask");
        // Each job has files of its own. A yes holds the content of the files that its command names, so with the same names the first job took
        // the yes of the second one away whenever the owner was slow.
        let endless =
            format!("touch began-{run}; while :; do echo x >> steps-{run}; sleep 0.05; done");
        let mut request = wish(&format!("{run}-job"), 0, &endless);
        request["lease_epoch"] = submitted["run"]["lease_epoch"].clone();
        request["run_id"] = json!(run);
        let mut question = request.clone();
        question["background"] = json!(true);
        question["command_id"] = json!(format!("{run}-q"));
        let asked = ok(system, "trust.approval_create", question);
        let approval = asked["approval"]["approval_id"].clone();
        let yes = decision(&approval, true, 0);
        ok(&mut home.owner(), "trust.approval_resolve", yes);
        request["approval_id"] = approval;
        let job = ok(system, "jobs.start", request)["job_id"].clone();
        let session = submitted["run"]["session_id"].as_str().unwrap().to_owned();
        (job.as_str().unwrap().to_owned(), session)
    };
    let (one, its_session) = begin(&mut system, "run-one");
    let (other, other_session) = begin(&mut system, "run-other");
    let stop = json!({"command_id": "stop", "run_id": "run-one", "reason": "no longer wanted"});
    ok(&mut home.owner(), "run.cancel", stop);
    wait_for_state(&mut home.owner(), &one, "ended");
    let ids = |session: &str| -> Vec<Value> {
        let messages = told(&mut home.system(), session);
        messages.iter().map(|one| one["job_id"].clone()).collect()
    };
    assert_eq!(ids(&its_session), [json!(one)]);
    assert_eq!(ids(&other_session), Vec::<Value>::new());
    let still = wait_for_state(&mut home.owner(), &other, "running");
    assert_eq!(still["session_id"], json!(other_session));
    ok(
        &mut home.owner(),
        "jobs.stop",
        json!({"command_id": "s", "job_id": other}),
    );
    wait_for_state(&mut home.owner(), &other, "ended");
    assert_eq!(ids(&other_session), [json!(other)]);
    assert_eq!(ids(&its_session), [json!(one)]);
}

/// The shell of the job ends at once, and what it has started in the background ends with it.
#[test]
fn a_program_that_a_job_leaves_behind_ends_with_the_job() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    let text = "touch began; (while :; do echo x >> steps; sleep 0.05; done) & sleep 0.5; echo bye";
    let job_id = begun(&home, &mut system, "job-1", lease, text);
    let ended = wait_for_state(&mut home.owner(), &job_id, "ended");
    assert_eq!(ended["end"]["end"], json!("exited"), "{ended}");
    assert!(root.join("steps").exists());
    assert_is_quiet(&root);
}

#[test]
fn a_cancelled_run_leaves_no_job_behind_and_its_end_is_told_once() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, session) = a_run(&home, &root);
    let job_id = begun(&home, &mut system, "job-1", lease, ENDLESS);
    wait_for(&root.join("steps"));
    let cancel = json!({"command_id": "cancel-1", "run_id": RUN, "reason": "no more"});
    ok(&mut home.owner(), "run.cancel", cancel);
    assert_stopped_and_told_once(&home, &root, &job_id, &session);
}

#[test]
fn a_finished_run_leaves_no_job_behind_and_its_end_is_told_once() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let mut system = home.system();
    let submitted = submitted_in(&mut system, RUN, &root, "ask");
    let lease = submitted["run"]["lease_epoch"].as_i64().unwrap();
    let approval = approved_job(&home, "q", lease, ENDLESS, None);
    let request = job_request("job-1", lease, ENDLESS, &approval, None);
    let job = ok(&mut system, "jobs.start", request);
    let job_id = job["job_id"].as_str().unwrap().to_owned();
    wait_for(&root.join("steps"));
    let mut worker = worker(&home, submitted["run_token"].as_str().unwrap());
    let mut receipt = receipt(RUN, "failed", Some("error"), "failed");
    receipt["approvals"] = json!([approval]);
    let end = json!({"command_id": "fin", "run_id": RUN, "receipt": receipt});
    ok(&mut worker, "run.finish", end);
    assert_stopped_and_told_once(&home, &root, &job_id, &format!("sess-{RUN}"));
}

/// The worker is gone, and another one gets its run. What the first one had started belongs to nobody any more.
#[test]
fn a_run_that_another_worker_takes_over_leaves_no_job_behind() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let mut system = home.system();
    let submitted = submitted_in(&mut system, RUN, &root, "ask");
    let lease = submitted["run"]["lease_epoch"].as_i64().unwrap();
    let first = worker(&home, submitted["run_token"].as_str().unwrap());
    let job_id = begun(&home, &mut system, "job-1", lease, ENDLESS);
    wait_for(&root.join("steps"));
    drop(first);
    let take = json!({"command_id": "take", "run_id": RUN});
    let taken = until_lost(|| system.call("run.take_over", take.clone()));
    assert_eq!(taken["result"]["run"]["lease_epoch"], json!(1), "{taken}");
    assert_stopped_and_told_once(&home, &root, &job_id, &format!("sess-{RUN}"));
}

#[test]
fn a_kernel_that_is_asked_to_stop_writes_the_end_of_its_job_and_the_next_one_tells_it_once() {
    let home = Home::new();
    let mut kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, session) = a_run(&home, &root);
    let job_id = begun(&home, &mut system, "job-1", lease, ENDLESS);
    wait_for(&root.join("steps"));
    assert_eq!(kernel.stop(), Some(0));
    assert_is_quiet(&root);
    let _next = start_calm(&home);
    assert_stopped_and_told_once(&home, &root, &job_id, &session);
}

/// A run that has this much time from now on. The answer is its lease.
fn run_until(system: &mut Client, root: &Path, time: Duration) -> i64 {
    session(system, "sess-short", "tui");
    let caps = json!({"max_tokens": 1000});
    let mut short = contract(RUN, "sess-short", root.to_str().unwrap(), caps);
    let at = time::OffsetDateTime::now_utc() + time;
    let format = time::format_description::well_known::Rfc3339;
    short["deadline_utc"] = json!(at.format(&format).unwrap());
    let submitted = submit(system, short, json!({}));
    submitted["run"]["lease_epoch"].as_i64().unwrap()
}

/// The deadline of a run is the word of its owner. A job may not outlive it, whatever time it was given.
#[test]
fn a_job_ends_at_the_deadline_of_its_run() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let mut system = home.system();
    let lease = run_until(&mut system, &root, Duration::from_secs(20));
    let approval = approved_job(&home, "q", lease, ENDLESS, Some(3_600_000));
    let request = job_request("job-1", lease, ENDLESS, &approval, Some(3_600_000));
    let job_id = ok(&mut system, "jobs.start", request)["job_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let begun = Instant::now();
    let ended = wait_for_state(&mut home.owner(), &job_id, "ended");
    assert_eq!(ended["end"]["end"], json!("deadline"), "{ended}");
    assert!(begun.elapsed() < Duration::from_secs(40));
}

/// The person has answered late: the time of the run is over, and its job does not begin for a last moment.
#[test]
fn a_run_past_its_deadline_starts_no_job_and_keeps_the_yes() {
    let home = Home::new();
    let clock = home.marker("clock");
    std::fs::write(&clock, "0").unwrap();
    home.calm();
    let _kernel = start_on_machine(&home, &[("HARNESS_CLOCK", clock.to_str().unwrap())]);
    let root = project(&home);
    let mut system = home.system();
    let lease = run_until(&mut system, &root, Duration::from_secs(60));
    let approval = approved_job(&home, "q", lease, ENDLESS, None);
    std::fs::write(&clock, "61000").unwrap();
    let request = job_request("job-1", lease, ENDLESS, &approval, None);
    let code = refused(&mut system, "jobs.start", request);
    assert_eq!(code, "ERR_CONTRACT_RULE");
    assert_eq!(effects(&mut system), Vec::<Value>::new());
    assert!(!root.join("began").exists());
}

/// Somebody else holds the ledger for a moment. The loop that lets callers in must not wait for it, whatever the jobs write.
#[test]
fn a_new_caller_gets_in_at_once_while_the_output_of_the_jobs_waits_for_the_ledger() {
    let home = Home::new();
    home.calm();
    let _kernel = start_on_machine(&home, &[]);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    for number in 0..3 {
        let text = format!("touch began-{number}; while :; do echo word; sleep 0.05; done");
        begun(&home, &mut system, &format!("job-{number}"), lease, &text);
    }
    let other = Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    other.execute_batch("BEGIN IMMEDIATE").unwrap();
    let (since, mut slowest) = (Instant::now(), Duration::ZERO);
    while since.elapsed() < Duration::from_secs(11) {
        let asked = Instant::now();
        assert_eq!(effects(&mut home.system()).len(), 3);
        slowest = slowest.max(asked.elapsed());
        std::thread::sleep(Duration::from_millis(20));
    }
    other.execute_batch("ROLLBACK").unwrap();
    assert!(
        slowest < Duration::from_secs(3),
        "a caller waited {slowest:?}"
    );
}

/// The ledger is busy at the very moment when a job ends. Its session is told all the same, by this kernel and not only by the next one.
#[test]
fn the_end_of_a_job_that_finds_the_ledger_busy_is_told_as_soon_as_it_is_free() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, session) = a_run(&home, &root);
    let text = "touch began; while [ ! -e go ]; do sleep 0.05; done; echo bye; exit 4";
    let job_id = begun(&home, &mut system, "job-1", lease, text);
    wait_for(&root.join("began"));
    let other = Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    other.execute_batch("BEGIN IMMEDIATE").unwrap();
    std::fs::write(root.join("go"), "").unwrap();
    // Each attempt waits five seconds, and the output of the job may wait for its turn before the end does.
    std::thread::sleep(Duration::from_secs(16));
    other.execute_batch("ROLLBACK").unwrap();
    let ended = wait_for_state(&mut home.owner(), &job_id, "ended");
    assert_eq!(ended["end"]["code"], json!(4), "{ended}");
    let messages = told(&mut home.system(), &session);
    assert_eq!(messages.len(), 1, "{messages:?}");
    assert_eq!(messages[0]["tail"], json!("bye\n"));
}

#[test]
fn a_killed_kernel_leaves_the_output_behind_that_a_job_wrote_until_then() {
    let home = Home::new();
    let mut kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    let job_id = begun(
        &home,
        &mut system,
        "job-1",
        lease,
        "touch began; echo first words; sleep 60",
    );
    let since = Instant::now();
    loop {
        let job = ok(
            &mut home.owner(),
            "jobs.read",
            json!({"job_id": job_id, "limit": 1}),
        );
        if job["job"]["log"] != json!([]) {
            break;
        }
        assert!(
            since.elapsed() < Duration::from_secs(60),
            "never kept: {job}"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    kernel.child.kill().unwrap();
    kernel.child.wait().unwrap();
    let _next = start_calm(&home);
    let mut owner = home.owner();
    let read = ok(
        &mut owner,
        "jobs.read",
        json!({"job_id": job_id, "limit": 1}),
    );
    assert_eq!(read["job"]["state"], json!("lost"), "{read}");
    assert_eq!(output_of(&mut owner, &job_id), b"first words\n");
}

fn blobs(home: &Home) -> usize {
    fn count(folder: &Path) -> usize {
        std::fs::read_dir(folder).map_or(0, |entries| {
            entries
                .map(|entry| entry.unwrap().path())
                .map(|path| if path.is_dir() { count(&path) } else { 1 })
                .sum()
        })
    }
    count(&home.path().join("store/blobs"))
}

/// A server prints a line now and then for a whole day. Its log may not become a new file of up to 64 KiB each second.
#[test]
fn a_job_that_prints_now_and_then_fills_no_store_with_copies_of_its_output() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease, _session) = a_run(&home, &root);
    let before = blobs(&home);
    // Longer than three times that the output is kept.
    let text = "i=0; while [ $i -lt 45 ]; do i=$((i+1)); echo $i; sleep 0.4; done";
    let job_id = begun(&home, &mut system, "job-1", lease, text);
    wait_for_state(&mut home.owner(), &job_id, "ended");
    let made = blobs(&home) - before;
    assert!(
        made <= 2,
        "{made} files for {} bytes",
        output_of(&mut home.owner(), &job_id).len()
    );
}

#[test]
fn a_secret_that_comes_in_two_pieces_is_never_shown_by_halves() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let value = format!("sk-example-{}", "q8w3".repeat(8));
    ok(
        &mut home.owner(),
        "trust.secret_set",
        json!({"name": "a.key", "value": value}),
    );
    // The output is cut where the store cuts it (64 KiB), and the command waits in the middle of the secret.
    let (first, second) = value.split_at(20);
    std::fs::write(
        root.join("first"),
        format!("{}{first}", "a".repeat(65_536 - 12)),
    )
    .unwrap();
    std::fs::write(root.join("second"), format!("{second}\nend\n")).unwrap();
    let (mut system, lease, session) = a_run(&home, &root);
    let text = "cat first; touch half; while [ ! -e go ]; do sleep 0.05; done; cat second";
    let job_id = begun(&home, &mut system, "job-1", lease, text);
    wait_for(&root.join("half"));
    // Longer than a look of the server, so the half is in the store too, if anywhere.
    std::thread::sleep(Duration::from_secs(3));
    let half = String::from_utf8(output_of(&mut home.owner(), &job_id)).unwrap();
    assert!(!half.contains("sk-exam"), "{}", &half[half.len() - 40..]);
    std::fs::write(root.join("go"), "").unwrap();
    wait_for_state(&mut home.owner(), &job_id, "ended");
    let whole = String::from_utf8(output_of(&mut home.owner(), &job_id)).unwrap();
    assert!(whole.ends_with("\nend\n") && !whole.contains("sk-exam") && !whole.contains("q8w3"));
    let mut pages = String::new();
    for offset in (65_400..whole.len()).step_by(7) {
        let page = ok(
            &mut home.owner(),
            "jobs.read",
            json!({"job_id": job_id, "offset": offset, "limit": 7}),
        );
        pages.push_str(page["data_hex"].as_str().unwrap());
    }
    assert!(!pages.contains("736b2d6578616d"), "{pages}");
    let report = json!(told(&mut home.system(), &session)).to_string();
    assert!(
        !report.contains("q8w3") && !report.contains("sk-exam"),
        "{report}"
    );
}

/// Whoever has not the right to a job learns nothing about it.
#[test]
fn a_worker_and_another_project_can_neither_read_nor_stop_a_job() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let mut system = home.system();
    let submitted = submitted_in(&mut system, RUN, &root, "ask");
    let lease = submitted["run"]["lease_epoch"].as_i64().unwrap();
    let job_id = begun(&home, &mut system, "job-1", lease, "touch began; sleep 60");
    let token = submitted["run_token"].as_str().unwrap();
    let mut worker = worker(&home, token);
    let calls = [
        ("jobs.list", json!({"limit": 10})),
        ("jobs.read", json!({"job_id": job_id, "limit": 10})),
        (
            "jobs.stop",
            json!({"command_id": "w-stop", "job_id": job_id}),
        ),
        ("jobs.start", wish("w-start", lease, "touch theirs")),
        (
            "trust.kill_sandbox",
            json!({"command_id": "w-kill", "run_id": RUN, "call_id": "job-1"}),
        ),
    ];
    for (method, params) in calls {
        assert_eq!(
            refused(&mut worker, method, params),
            "ERR_DENIED",
            "{method}"
        );
    }
    let code = |job: &str, method: &str, project: &str| -> Value {
        home.owner().call_with(json!({
            "jsonrpc": "2.0", "id": "req-claim", "method": method,
            "params": if method == "jobs.stop" { json!({"command_id": format!("s-{job}"), "job_id": job}) } else { json!({"job_id": job, "limit": 10}) },
            "caller": {"principal": {"kind": "owner", "id": "owner"}, "project_id": project},
        }))["error"]["data"]["code"].clone()
    };
    for method in ["jobs.read", "jobs.stop"] {
        let (theirs, nobodys) = (
            code(&job_id, method, "proj-beta"),
            code("job-none", method, "proj-beta"),
        );
        assert_eq!(theirs, nobodys, "{method}: it says that the job is there");
        assert_eq!(theirs, json!("ERR_NOT_FOUND"));
    }
    let job = ok(
        &mut home.owner(),
        "jobs.read",
        json!({"job_id": job_id, "limit": 1}),
    );
    assert_eq!(job["job"]["state"], json!("running"), "{job}");
}
