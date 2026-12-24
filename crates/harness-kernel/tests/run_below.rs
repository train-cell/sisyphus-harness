//! A run below another one, against the real kernel, real folders and real commands (plan §8.3, decision D32). The ledger holds the rules
//! (`harness-ledger/tests/runs_below.rs`). Here stands what only the kernel sees: which folders are copies of each other, and when a
//! command has really ended.
#![cfg(target_os = "macos")]
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::machine::{
    contract, copy_of, decision, ok, project, refused, repository, session, shell, start_calm,
    submitted_in,
};
use common::{Home, work};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;

const LEAD: &str = "run-lead";

/// The wish for a run below the lead in this folder.
fn wish(run: &str, root: &Path, change: &Value) -> Value {
    let caps = json!({"max_tokens": 1000});
    let mut body = contract(run, &format!("sess-{run}"), root.to_str().unwrap(), caps);
    body["mode"] = json!("accept_edits");
    for (name, member) in change.as_object().unwrap() {
        body[name] = member.clone();
    }
    json!({"command_id": format!("cmd-{run}"), "contract": body, "parent_run_id": LEAD})
}

fn begin(home: &Home, run: &str, root: &Path, places: &[&str]) {
    let mut system = home.system();
    session(&mut system, &format!("sess-{run}"), "tui");
    let wish = wish(run, root, &json!({"editable_scope": places}));
    ok(&mut system, "run.submit", wish);
}

/// What the kernel says to a wish that it refuses. It is asked in the session of the lead.
fn refusal(home: &Home, run: &str, root: &Path, change: &Value) -> Value {
    let mut wish = wish(run, root, change);
    wish["contract"]["session_id"] = json!(format!("sess-{LEAD}"));
    let answer = home.system().call("run.submit", wish);
    assert!(answer.get("error").is_some(), "{answer}");
    answer["error"].clone()
}

/// A command with the yes of the owner. Whoever calls the answer runs it, and waits for its end.
fn command(home: &Home, run: &str, text: &str) -> impl FnOnce() -> Value + Send + use<> {
    let ask = json!({"command_id": format!("{run}-ask"), "run_id": run, "lease_epoch": 0,
                     "request": shell(text), "wall_ms": 60_000});
    let mut request = ask.clone();
    let question = ok(&mut home.system(), "trust.approval_create", ask);
    let approval_id = &question["approval"]["approval_id"];
    let yes = decision(approval_id, true, 0);
    ok(&mut home.owner(), "trust.approval_resolve", yes);
    request["command_id"] = json!(format!("{run}-run"));
    request["approval_id"] = approval_id.clone();
    let mut system = home.system();
    move || {
        system.wait_up_to(Duration::from_secs(120));
        system.call("trust.run_sandboxed", request)
    }
}

/// It does not listen to the first signal, so it writes on for the whole time that it is given to end.
const STUBBORN: &str = "trap '' TERM; while :; do echo a >> src/log; sleep 0.1; done";

fn lines(root: &Path) -> usize {
    std::fs::read_to_string(root.join("src/log")).map_or(0, |text| text.lines().count())
}

fn wait_for_lines(root: &Path) {
    let begun = std::time::Instant::now();
    while lines(root) < 3 {
        assert!(begun.elapsed() < Duration::from_secs(60), "it never wrote");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn cancel(home: &Home, run: &str) {
    let wish = json!({"command_id": format!("cancel-{run}"), "run_id": run});
    ok(&mut home.owner(), "run.cancel", wish);
}

#[test]
fn a_helper_works_in_the_folder_of_the_lead_or_in_a_copy_that_git_knows() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    std::fs::write(root.join("src/one"), "").unwrap();
    repository(&root);
    let lead = copy_of(&home, &root, "stage");
    submitted_in(&mut home.system(), LEAD, &lead, "accept_edits");

    let copy = copy_of(&home, &root, "αντίγραφο");
    let plain = home.marker("plain");
    std::fs::create_dir(&plain).unwrap();
    // It says that it is a copy. The data that it names say nothing of it.
    let liar = home.marker("liar");
    std::fs::create_dir(&liar).unwrap();
    std::fs::copy(copy.join(".git"), liar.join(".git")).unwrap();
    let stranger = home.marker("stranger");
    std::fs::create_dir(&stranger).unwrap();
    std::fs::write(stranger.join("one"), "").unwrap();
    repository(&stranger);
    let other = copy_of(&home, &stranger, "other");
    let wrong = [
        ("a part of the folder", lead.join("src")),
        ("a part of a copy", copy.join("src")),
        ("some folder", plain),
        ("a folder that says it is a copy", liar),
        ("another repository", stranger),
        ("a copy of another repository", other),
        ("the folder of the person", root),
        ("no folder", home.marker("nothing")),
    ];
    for (what, folder) in wrong {
        let error = refusal(&home, "run-a", &folder, &json!({"editable_scope": ["one"]}));
        assert_eq!(
            error["data"]["code"],
            json!("ERR_CONTRACT_RULE"),
            "{what}: {error}"
        );
        assert!(
            error.to_string().contains("/project/root"),
            "{what}: {error}"
        );
    }
    begin(&home, "run-a", &copy, &["src"]);
    begin(&home, "run-b", &lead, &["docs"]);
    let taken = refusal(
        &home,
        "run-c",
        &lead,
        &json!({"editable_scope": ["src/one"]}),
    );
    assert_eq!(taken["data"]["code"], json!("ERR_WRITE_TAKEN"));
}

/// The kernel knows a project in a part of a repository by the same part of the copy.
#[test]
fn a_project_that_is_a_part_of_a_repository_has_copies_too() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    std::fs::write(root.join("src/one"), "").unwrap();
    repository(&root);
    submitted_in(&mut home.system(), LEAD, &root.join("src"), "accept_edits");
    let copy = copy_of(&home, &root, "copy");
    let error = refusal(&home, "run-a", &copy, &json!({}));
    assert_eq!(error["data"]["code"], json!("ERR_CONTRACT_RULE"), "{error}");
    begin(&home, "run-a", &copy.join("src"), &["one"]);
}

#[test]
fn a_place_is_free_only_when_the_last_command_of_its_helper_has_ended() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    submitted_in(&mut home.system(), LEAD, &root, "accept_edits");
    begin(&home, "run-a", &root, &["src"]);
    let run = command(&home, "run-a", STUBBORN);
    std::thread::scope(|scope| {
        let running = scope.spawn(run);
        wait_for_lines(&root);
        cancel(&home, "run-a");
        let taken = refusal(&home, "run-b", &root, &json!({"editable_scope": ["src"]}));
        assert_eq!(taken["data"]["code"], json!("ERR_WRITE_TAKEN"), "{taken}");
        running.join().unwrap();
    });
    let written = lines(&root);
    begin(&home, "run-b", &root, &["src"]);
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(lines(&root), written, "the old helper still writes");
}

#[test]
fn the_lead_writes_nothing_where_its_helper_works() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    submitted_in(&mut home.system(), LEAD, &root, "accept_edits");
    begin(&home, "run-a", &root, &["src"]);
    let answer = command(&home, LEAD, "for i in 1; do echo lead >> src/log; done")();
    assert_eq!(answer["error"]["data"]["code"], json!("ERR_WRITE_TAKEN"));
    assert_eq!(lines(&root), 0);
}

/// Whoever hears that the task has ended looks at the project then.
fn answered_when_all_have_ended(end: impl FnOnce(&Home, &str)) {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let lead = submitted_in(&mut home.system(), LEAD, &root, "accept_edits");
    begin(&home, "run-a", &root, &["src"]);
    let run = command(&home, "run-a", STUBBORN);
    std::thread::scope(|scope| {
        let running = scope.spawn(run);
        wait_for_lines(&root);
        end(&home, lead["run_token"].as_str().unwrap());
        let answered = lines(&root);
        running.join().unwrap();
        assert_eq!(lines(&root), answered, "the helper wrote after the answer");
    });
}

#[test]
fn a_finish_is_answered_when_the_commands_of_the_helpers_have_ended() {
    answered_when_all_have_ended(|home, token| {
        let mut worker = work::worker(home, token);
        worker.wait_up_to(Duration::from_secs(60));
        work::ok(worker.call("run.append_event", work::moves(LEAD, "running")));
        let receipt = work::receipt(LEAD, "failed", Some("gave_up"), "failed");
        let finish = json!({"command_id": "cmd-end", "run_id": LEAD, "receipt": receipt});
        work::ok(worker.call("run.finish", finish));
    });
}

#[test]
fn a_close_is_answered_when_the_commands_of_the_helpers_have_ended() {
    answered_when_all_have_ended(|home, _| {
        let mut owner = home.owner();
        owner.wait_up_to(Duration::from_secs(60));
        let close = json!({"command_id": "cmd-close", "run_id": LEAD});
        work::ok(work::until_lost(|| owner.call("run.close", close.clone())));
    });
}

/// In an evaluation nobody is asked. A plan below it would get a question where the lead gets a no.
#[test]
fn a_helper_of_an_evaluation_is_an_evaluation() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    submitted_in(&mut home.system(), LEAD, &root, "sandbox_eval");
    let plan = json!({"mode": "plan", "editable_scope": []});
    let error = refusal(&home, "run-a", &root, &plan);
    assert_eq!(error["data"]["code"], json!("ERR_CONTRACT_RULE"), "{error}");
}

#[test]
fn a_run_of_another_project_looks_like_one_that_is_not_there() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let mut system = home.system();
    submitted_in(&mut system, LEAD, &root, "ask");
    let beta = json!({"session_id": "sess-beta", "surface": "tui", "mode": "ask",
                      "model_profile": "default", "project_id": "proj-beta"});
    ok(&mut system, "ledger.session_create", beta);
    let mut body = contract("run-beta", "sess-beta", root.to_str().unwrap(), json!({}));
    body["project"]["project_id"] = json!("proj-beta");
    for above in [LEAD, "run-nobody"] {
        let wish = json!({"command_id": "cmd-beta", "contract": body, "parent_run_id": above});
        assert_eq!(refused(&mut system, "run.submit", wish), "ERR_NOT_FOUND");
    }
}

/// A run below a run below a run. The kernel answers, and it is there afterwards.
#[test]
fn a_long_line_of_runs_does_not_end_the_kernel() {
    const LEVELS: usize = 150;
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let mut system = home.system();
    submitted_in(&mut system, LEAD, &root, "accept_edits");
    let mut above = LEAD.to_owned();
    for level in 0..LEVELS {
        let run = format!("run-{level:03}");
        let mut wish = wish(&run, &root, &json!({}));
        wish["contract"]["session_id"] = json!(format!("sess-{LEAD}"));
        wish["parent_run_id"] = json!(above);
        ok(&mut system, "run.submit", wish);
        above = run;
    }
    let mut owner = home.owner();
    owner.wait_up_to(Duration::from_secs(120));
    let cancel = json!({"command_id": "cmd-c", "run_id": LEAD});
    ok(&mut owner, "run.cancel", cancel);
    let last = ok(&mut home.system(), "run.get", json!({"run_id": above}));
    assert_eq!(last["state_reason"], json!("above_ended"));
}
