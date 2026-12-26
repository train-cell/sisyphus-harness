//! Jobs in the ledger (plan §7.6): the end of a job is told to its session once, whoever writes it down, and its output is kept as
//! long as its row names it.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::{RUN, SESSION, setup, submit_goal};
use harness_ledger::jobs::{self, JobEnd, JobRecord, JobState, LogPiece, NewJob};
use harness_ledger::{Ledger, blobs, outbox};
use serde_json::json;

fn begin(ledger: &Ledger, id: &str) {
    begin_in(ledger, id, "project-one");
}

fn begin_in(ledger: &Ledger, id: &str, project: &str) {
    let job = NewJob {
        job_id: id.into(),
        run_id: RUN.into(),
        project_id: project.into(),
        title: "npm run dev".into(),
        effect_id: format!("effect-{id}"),
    };
    let record = jobs::start(ledger, &job).unwrap();
    assert_eq!(
        (record.state, record.session_id.as_str()),
        (JobState::Running, SESSION)
    );
}

fn piece(ledger: &Ledger, digit: char) -> LogPiece {
    let sha256 = digit.to_string().repeat(64);
    blobs::put(ledger, &sha256, "project-one", 5, "session").unwrap();
    LogPiece { sha256, bytes: 5 }
}

fn told(ledger: &Ledger) -> Vec<serde_json::Value> {
    let waiting = outbox::pending(ledger, &outbox::session_target(SESSION), 10).unwrap();
    waiting.into_iter().map(|row| row.payload).collect()
}

#[test]
fn the_end_of_a_job_is_told_once_and_its_output_stays() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    begin(&ledger, "job-1");
    let (first, second) = (piece(&ledger, 'a'), piece(&ledger, 'b'));
    jobs::keep_log(&ledger, "job-1", std::slice::from_ref(&first)).unwrap();
    assert!(told(&ledger).is_empty(), "nothing is told while it runs");
    // The first piece was not full. The next one has its text too.
    let end = JobEnd {
        end: "exited".into(),
        code: Some(3),
        duration_ms: 1200,
    };
    let log = std::slice::from_ref(&second);
    jobs::end(&ledger, "job-1", &end, log, "τέλος\n").unwrap();
    let record = jobs::get(&ledger, "job-1").unwrap();
    assert_eq!(
        (record.state, record.end.as_ref()),
        (JobState::Ended, Some(&end))
    );
    assert_eq!(record.log, log);
    assert_eq!(
        told(&ledger),
        [
            json!({"kind": "job", "job_id": "job-1", "run_id": RUN, "title": "npm run dev", "end": "exited", "code": 3,
                "duration_ms": 1200, "log_bytes": 5, "tail": "τέλος\n"})
        ]
    );
    // Only the piece that the row names is held.
    assert_eq!(
        blobs::remove_ref(&ledger, &first.sha256, "run", "nobody").unwrap(),
        0
    );
    assert_eq!(
        blobs::remove_ref(&ledger, &second.sha256, "run", "nobody").unwrap(),
        1
    );

    let again = jobs::end(&ledger, "job-1", &end, log, "").unwrap_err();
    assert_eq!(again.code(), "ERR_NOT_FOUND");
    assert_eq!(jobs::lose_open(&ledger).unwrap(), 0);
    assert_eq!(told(&ledger).len(), 1);
}

#[test]
fn a_start_tells_each_session_about_the_jobs_that_ended_with_the_kernel() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    begin(&ledger, "job-1");
    begin(&ledger, "job-2");
    assert_eq!(jobs::lose_open(&ledger).unwrap(), 2);
    assert_eq!(
        jobs::lose_open(&ledger).unwrap(),
        0,
        "the next start has nothing to tell"
    );
    let told = told(&ledger);
    assert_eq!(told.len(), 2);
    assert_eq!(
        (&told[0]["job_id"], &told[0]["end"]),
        (&json!("job-1"), &json!("lost"))
    );
    assert_eq!(told[0]["duration_ms"], json!(null));
    let newest_first: Vec<String> = jobs::list(&ledger, Some(SESSION), None, 10)
        .unwrap()
        .into_iter()
        .map(|job| job.job_id)
        .collect();
    assert_eq!(newest_first, ["job-2", "job-1"]);
    assert_eq!(jobs::list(&ledger, None, None, 1).unwrap().len(), 1);
    assert!(
        jobs::list(&ledger, Some("session-other"), None, 10)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn a_job_belongs_to_a_run() {
    let (_home, ledger) = setup();
    let job = NewJob {
        job_id: "job-1".into(),
        run_id: "run-none".into(),
        project_id: "project-one".into(),
        title: "x".into(),
        effect_id: "effect-1".into(),
    };
    assert_eq!(
        jobs::start(&ledger, &job).unwrap_err().code(),
        "ERR_NOT_FOUND"
    );
}

#[test]
fn a_job_that_has_ended_is_not_lost_again_and_its_first_message_stays() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    begin(&ledger, "job-1");
    let end = JobEnd {
        end: "exited".into(),
        code: Some(0),
        duration_ms: 5,
    };
    jobs::end(&ledger, "job-1", &end, &[], "the first end").unwrap();
    // A kernel that finds the job open after it ended (a look at the kernel's start, say) writes nothing more.
    jobs::lose(&ledger, "job-1", "the second").unwrap();
    assert_eq!(jobs::lose_open(&ledger).unwrap(), 0);
    let record = jobs::get(&ledger, "job-1").unwrap();
    assert_eq!(
        (record.state, record.end.as_ref()),
        (JobState::Ended, Some(&end))
    );
    let told = told(&ledger);
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(
        (&told[0]["end"], &told[0]["tail"]),
        (&json!("exited"), &json!("the first end"))
    );
}

#[test]
fn the_list_of_one_project_is_full_up_to_its_limit() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    for id in ["job-a", "job-b", "job-c"] {
        begin_in(&ledger, id, "project-two");
    }
    for id in ["job-d", "job-e"] {
        begin(&ledger, id);
    }
    let ids = |found: Vec<JobRecord>| found.into_iter().map(|job| job.job_id).collect::<Vec<_>>();
    // The other project's jobs are newer than these two: they do not take the places of this project's jobs.
    let mine = jobs::list(&ledger, Some(SESSION), Some("project-one"), 2).unwrap();
    assert_eq!(ids(mine), ["job-e", "job-d"]);
    let theirs = jobs::list(&ledger, Some(SESSION), Some("project-two"), 2).unwrap();
    assert_eq!(ids(theirs), ["job-c", "job-b"]);
    assert_eq!(jobs::list(&ledger, None, None, 10).unwrap().len(), 5);
    assert!(
        jobs::list(&ledger, None, Some("project-three"), 10)
            .unwrap()
            .is_empty()
    );
}
