//! Runs below a run that leads a task, with real commands that write lines into `src/log` of the project.

use super::Home;
use super::machine::{contract, decision, ok, session, shell};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;

pub const LEAD: &str = "run-lead";

/// The wish for a run below the lead in this folder.
pub fn wish(run: &str, root: &Path, change: &Value) -> Value {
    let caps = json!({"max_tokens": 1000});
    let mut body = contract(run, &format!("sess-{run}"), root.to_str().unwrap(), caps);
    body["mode"] = json!("accept_edits");
    for (name, member) in change.as_object().unwrap() {
        body[name] = member.clone();
    }
    json!({"command_id": format!("cmd-{run}"), "contract": body, "parent_run_id": LEAD})
}

pub fn begin(home: &Home, run: &str, root: &Path, places: &[&str]) {
    let mut system = home.system();
    session(&mut system, &format!("sess-{run}"), "tui");
    let wish = wish(run, root, &json!({"editable_scope": places}));
    ok(&mut system, "run.submit", wish);
}

/// What the kernel says to a wish that it refuses. It is asked in the session of the lead.
pub fn refusal(home: &Home, run: &str, root: &Path, change: &Value) -> Value {
    let mut wish = wish(run, root, change);
    wish["contract"]["session_id"] = json!(format!("sess-{LEAD}"));
    let answer = home.system().call("run.submit", wish);
    assert!(answer.get("error").is_some(), "{answer}");
    answer["error"].clone()
}

/// A command with the yes of the owner. Whoever calls the answer runs it, and waits for its end.
pub fn command(home: &Home, run: &str, text: &str) -> impl FnOnce() -> Value + Send + use<> {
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
pub const STUBBORN: &str = "trap '' TERM; while :; do echo a >> src/log; sleep 0.1; done";

pub fn lines(root: &Path) -> usize {
    std::fs::read_to_string(root.join("src/log")).map_or(0, |text| text.lines().count())
}

pub fn wait_for_lines(root: &Path) {
    let begun = std::time::Instant::now();
    while lines(root) < 3 {
        assert!(begun.elapsed() < Duration::from_secs(60), "it never wrote");
        std::thread::sleep(Duration::from_millis(20));
    }
}

pub fn cancel(home: &Home, run: &str) {
    let wish = json!({"command_id": format!("cancel-{run}"), "run_id": run});
    ok(&mut home.owner(), "run.cancel", wish);
}
