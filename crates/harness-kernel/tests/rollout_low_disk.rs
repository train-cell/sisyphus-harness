//! A disk that is nearly full stops what goes forward. Whoever wants to go back, to end a change or to say no still can: a harmful version must
//! not stay because the disk is full (plan §10.4, Appendix J4).
//!
//! The limit of the free space is raised in the ledger of a real app, on the home of a real change. No disk was really full.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::evolving::{Lab, PILOT, Task, text};
use common::in_process::{call, code};
use common::machine::ok;
use harness_kernel::app::App;
use harness_kernel::session::Session;
use serde_json::{Value, json};
use std::sync::Arc;

const OLD: &str = "Κράτα το έργο.";
const WHY: &str = "Δεν μου άρεσε";

/// The kernel of the lab stops, and this process opens the same home with too little space.
fn on_a_full_disk(lab: &mut Lab) -> (Arc<App>, Session, Session) {
    lab.kernel.stop();
    let home = harness_kernel::home::Home::prepare(&lab.home.path()).unwrap();
    let app = Arc::new(App::open(home).unwrap());
    let session = |token: &str| {
        let token = std::fs::read_to_string(app.home.run_dir().join(token)).unwrap();
        let mut session = Session::new(Arc::clone(&app));
        call(
            &mut session,
            "kernel.handshake",
            json!({"protocol": {"major": 1, "minor": 0}, "client_name": "test-client", "client_version": "0.1.0",
                "capabilities": ["kernel"], "session_token": token.trim()}),
        );
        session
    };
    let (owner, system) = (session("owner.token"), session("system.token"));
    app.ledger.set_min_free_bytes(u64::MAX);
    (app, owner, system)
}

fn status(lab: &Lab, id: &str) -> String {
    let sql = "SELECT status FROM evolution_candidates WHERE candidate_id = ?1";
    let read =
        |tx: &harness_ledger::Transaction<'_>| Ok(tx.query_row(sql, [id], |row| row.get(0))?);
    let connection = lab.ledger();
    connection.write(read).unwrap()
}

#[test]
fn every_way_back_and_every_no_goes_on_a_full_disk() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", "rule.one", OLD);
    lab.in_use("cand-2", "rule.one", "Ξέχνα το έργο.");
    lab.in_canary("cand-3", "rule.two", "Κάτι άλλο.");
    lab.in_canary("cand-4", "rule.three", "Κάτι ακόμη.");
    lab.propose("cand-5", "rule.four", "Λόγια.", |_| {});
    lab.lesson("lesson-1", "rule.mine", "Μίλα μου ελληνικά.");
    let lesson = lab.wished("lesson-1");
    let undo =
        |id: &str| json!({"command_id": format!("undo-{id}"), "candidate_id": id, "reason": WHY});
    let (_app, mut owner, mut system) = on_a_full_disk(&mut lab);
    // Nothing goes forward.
    let step = json!({"command_id": "p", "candidate_id": "cand-3"});
    assert_eq!(code(&mut system, "promotion.promote", step), "ERR_LOW_DISK");
    let yes = json!({"command_id": "y", "candidate_id": "lesson-1", "candidate_sha256": lesson});
    assert_eq!(code(&mut owner, "promotion.approve", yes), "ERR_LOW_DISK");
    // The change that is in use, one in its canary, and what nobody has tried.
    let done = call(&mut owner, "promotion.roll_back", undo("cand-2"));
    assert_eq!(
        (&done["status"], &done["reason"]),
        (&json!("rolled_back"), &json!(WHY))
    );
    assert_eq!(
        lab.live_files().into_values().collect::<Vec<_>>(),
        [text(OLD)]
    );
    let done = call(&mut owner, "promotion.roll_back", undo("cand-3"));
    assert_eq!(done["status"], "rolled_back");
    let done = call(&mut owner, "promotion.reject", undo("lesson-1"));
    assert_eq!(done["status"], "rejected");
    let done = call(&mut system, "promotion.reject", undo("cand-4"));
    assert_eq!(done["status"], "rejected");
    let lapse =
        json!({"command_id": "l", "candidate_id": "cand-5", "reason": WHY, "is_untried": true});
    assert_eq!(
        call(&mut system, "promotion.reject", lapse)["status"],
        "undecided"
    );
    // The same command again is the same answer.
    let again = call(&mut owner, "promotion.roll_back", undo("cand-2"));
    assert_eq!(again["status"], "rolled_back");
}

#[test]
fn the_last_good_state_and_an_older_version_come_back_on_a_full_disk() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", "rule.one", OLD);
    let good = lab.live_files();
    let seen = ok(&mut lab.owner, "store.last_good", json!({}))["live_sha256"].clone();
    let state = ok(
        &mut lab.owner,
        "store.keep_good",
        json!({"live_sha256": seen}),
    );
    let one = lab.wished("cand-1");
    lab.in_use("cand-2", "rule.one", "Ξέχνα το έργο.");
    lab.in_use("cand-3", "rule.two", "Κάτι άλλο.");
    let (app, mut owner, mut system) = on_a_full_disk(&mut lab);
    let back = json!({"command_id": "older", "artifact_id": "rule.one", "sha256": one});
    call(&mut system, "store.rollback", back);
    assert_eq!(status(&lab, "cand-2"), "rolled_back");
    let ask = json!({"command_id": "good", "state_id": state["state_id"]});
    let done = call(&mut owner, "store.restore_good", ask);
    assert_eq!(done["left"], json!([]), "{done}");
    assert_eq!(lab.live_files(), good);
    assert_eq!(status(&lab, "cand-3"), "rolled_back");
    drop(app);
}

/// Nobody has to ask for it: the sessions speak against the new version, and it ends although the answer to this run cannot be written.
#[test]
fn a_harmful_canary_ends_on_a_full_disk() {
    let mut lab = Lab::new();
    lab.in_canary("cand-1", "rule.one", "Ξέχνα το έργο.");
    let run = loop {
        let number = lab.live_files().len()
            + usize::try_from(lab.count("SELECT count(*) FROM runs")).unwrap();
        let mut task = lab.begun(&format!("s-{number}"), PILOT);
        if task.has_new("cand-1") {
            task.reaches("ERR_RING0");
            break task.ends(Task::Good).run;
        }
        task.ends(Task::Good);
    };
    let (_app, _owner, mut system) = on_a_full_disk(&mut lab);
    let ask = json!({"run_id": run}).to_string();
    let request = format!(
        r#"{{"jsonrpc": "2.0", "id": "v", "method": "promotion.versions", "params": {ask}}}"#
    );
    let answer: Value = system.handle(request.as_bytes()).message;
    assert_eq!(status(&lab, "cand-1"), "rolled_back", "{answer}");
}
