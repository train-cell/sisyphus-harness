//! Background jobs of one run: their yes, their start, their state and what their session is told.

use super::machine::{decision, ok, submitted_in};
use super::sandbox::{RUN, wish};
use super::{Client, Home};
use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, Instant};

/// An approval that the owner gives to a job: the question is asked with `background`, so it is not a yes to a command.
pub fn approved_job(home: &Home, id: &str, lease: i64, text: &str, wall_ms: Option<u64>) -> Value {
    let mut question = wish(id, lease, text);
    question["background"] = json!(true);
    if let Some(wall_ms) = wall_ms {
        question["wall_ms"] = json!(wall_ms);
    }
    let asked = ok(&mut home.system(), "trust.approval_create", question);
    let approval_id = asked["approval"]["approval_id"].clone();
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        decision(&approval_id, true, 0),
    );
    approval_id
}

/// The request of a job: its command with the approval that the owner gave to it.
pub fn job_request(
    id: &str,
    lease: i64,
    text: &str,
    approval: &Value,
    wall_ms: Option<u64>,
) -> Value {
    let mut request = wish(id, lease, text);
    request["approval_id"] = approval.clone();
    if let Some(wall_ms) = wall_ms {
        request["wall_ms"] = json!(wall_ms);
    }
    request
}

/// Waits until the job has the state, and gives the job as it is then.
pub fn wait_for_state(client: &mut Client, job_id: &str, state: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        let read = ok(client, "jobs.read", json!({"job_id": job_id, "limit": 1}));
        if read["job"]["state"] == json!(state) {
            return read["job"].clone();
        }
        assert!(
            Instant::now() < deadline,
            "job {job_id} never became {state}: {read}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The job is still at work. Asked after an answer that nobody may keep back until the end of the job: whatever waited for that end came too
/// late, however slow the computer is.
pub fn assert_runs(client: &mut Client, job_id: &str) {
    let read = ok(client, "jobs.read", json!({"job_id": job_id, "limit": 1}));
    assert_eq!(read["job"]["state"], json!("running"), "{read}");
}

/// What the session of the run is told, as messages that wait for it.
pub fn told(client: &mut Client, session_id: &str) -> Vec<Value> {
    let rows = ok(
        client,
        "ledger.outbox_pending",
        json!({"target": format!("session/{session_id}"), "limit": 50}),
    );
    rows.as_array()
        .unwrap()
        .iter()
        .map(|row| row["payload"].clone())
        .collect()
}

/// The output of a job, decoded from its hex.
pub fn output_of(client: &mut Client, job_id: &str) -> Vec<u8> {
    let read = ok(
        client,
        "jobs.read",
        json!({"job_id": job_id, "limit": 1 << 20}),
    );
    let hex = read["data_hex"].as_str().unwrap();
    (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
        .collect()
}

/// A run with a lease, in a real project folder.
pub fn a_run(home: &Home, root: &Path) -> (Client, i64, String) {
    let mut system = home.system();
    let submitted = submitted_in(&mut system, RUN, root, "ask");
    let lease = submitted["run"]["lease_epoch"].as_i64().unwrap();
    let session = submitted["run"]["session_id"].as_str().unwrap().to_owned();
    (system, lease, session)
}

/// Starts a job with the yes of the owner to exactly this command, and gives its ID.
pub fn begun(home: &Home, system: &mut Client, id: &str, lease: i64, text: &str) -> String {
    let approval = approved_job(home, &format!("{id}-q"), lease, text, None);
    let started = ok(
        system,
        "jobs.start",
        job_request(id, lease, text, &approval, None),
    );
    started["job_id"].as_str().unwrap().to_owned()
}
