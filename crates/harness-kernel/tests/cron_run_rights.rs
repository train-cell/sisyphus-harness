//! The run of a job does at most what the row of the job says (plan §13, H9; M6.5-R21), over the socket and with the rows of the kernel. The
//! contract is as wide as the one of a person: what holds the run is the row and nothing that the scheduler or the worker says.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{contract, session, submit};
use common::{Client, Home, start};
use serde_json::{Value, json};

const MOMENT: &str = "2026-03-29T00:30:00.000Z";
const NEXT: &str = "2026-03-30T00:30:00.000Z";

fn client(home: &Home, token: &str) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token(token)));
    client
}

/// A project with two folders.
fn project(home: &Home) -> std::path::PathBuf {
    let root = home.marker("project");
    for name in ["docs", "src"] {
        std::fs::create_dir_all(root.join(name)).unwrap();
        std::fs::write(root.join(name).join("a.md"), "text\n").unwrap();
    }
    root.canonicalize().unwrap()
}

/// A job with these permissions, and its execution that runs now. The answer is the ID of the execution.
fn begins(system: &mut Client, job: &str, permissions: &Value) -> String {
    let made = system.call(
        "cron.register",
        json!({
            "job_id": job, "name": job, "timezone": "Europe/Athens", "origin_kind": "human",
            "trigger": {"kind": "cron_expression", "expression": "0 2 * * *"}, "blueprint_sha256": "ab".repeat(32),
            "missed_run_policy": "skip", "permissions": permissions, "next_run_utc": MOMENT,
        }),
    );
    assert_eq!(made["result"]["permissions_applied"], json!(true), "{made}");
    let begun = system.call(
        "cron.record_execution",
        json!({"job_id": job, "scheduled_utc": MOMENT, "at_utc": "2026-03-29T00:31:00.000Z", "status": "running",
            "next_run_utc": NEXT}),
    );
    let id = begun["result"]["exec_id"].as_str();
    id.unwrap_or_else(|| panic!("{begun}")).to_owned()
}

/// The contract of a run that may use every kind of tool and change everything.
fn wide(run: &str, root: &std::path::Path) -> Value {
    let caps = json!({"max_tokens": 1000});
    let mut contract = contract(run, &format!("sess-{run}"), root.to_str().unwrap(), caps);
    contract["mode"] = json!("worktree");
    contract["editable_scope"] = json!(["."]);
    contract["tool_classes"] = json!(["read", "write", "shell", "memory"]);
    contract
}

fn read(path: &str) -> Value {
    json!({"permission": "fs_read", "tool_class": "read", "paths": [path]})
}

fn write(path: &str) -> Value {
    json!({"permission": "fs_write", "tool_class": "write", "paths": [path]})
}

fn shell(line: &str) -> Value {
    json!({"permission": "process_exec", "tool_class": "shell", "command": {"shell": line}})
}

fn rule(system: &mut Client, run: &str, request: &Value) -> (String, String) {
    let wish = json!({"run_id": run, "request": request});
    let answer = system.call("trust.check_permission", wish);
    let text = |name: &str| {
        let said = answer["result"][name].as_str();
        said.unwrap_or_else(|| panic!("{answer}")).to_owned()
    };
    (text("verdict"), text("rule_id"))
}

fn refused() -> (String, String) {
    ("deny".to_owned(), "core:job".to_owned())
}

#[test]
fn the_run_of_a_job_and_whoever_helps_it_are_held_to_the_row_of_the_job() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = client(&home, "system.token");
    let root = project(&home);
    let row = json!([
        {"permission": "fs_read", "scopes": ["docs"]},
        {"permission": "process_exec", "scopes": ["ls"]},
    ]);
    let run = format!("run-{}", begins(&mut system, "job-a", &row));
    session(&mut system, &format!("sess-{run}"), "cron");
    submit(&mut system, wide(&run, &root), json!({}));
    // A run below it, which names no job at all.
    session(&mut system, "sess-run-helper", "cron");
    let above = json!({"parent_run_id": run});
    submit(&mut system, wide("run-helper", &root), above);
    for run in [run.as_str(), "run-helper"] {
        for allowed in [read("docs/a.md"), shell("ls docs")] {
            assert_eq!(
                rule(&mut system, run, &allowed).0,
                "allow",
                "{run} {allowed}"
            );
        }
        let memory = json!({"permission": "memory_read", "tool_class": "memory"});
        for taken in [
            read("src/a.md"),
            write("docs/a.md"),
            shell("cat docs/a.md"),
            memory,
        ] {
            assert_eq!(rule(&mut system, run, &taken), refused(), "{run} {taken}");
        }
    }
    // The run of a person with the same contract is not held to anything of a job.
    session(&mut system, "sess-run-person", "tui");
    submit(&mut system, wide("run-person", &root), json!({}));
    for free in [read("src/a.md"), write("docs/a.md"), shell("cat docs/a.md")] {
        assert_eq!(rule(&mut system, "run-person", &free).0, "allow", "{free}");
    }
}

#[test]
fn a_job_without_a_permission_does_nothing_and_a_row_that_cannot_be_read_neither() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = client(&home, "system.token");
    let root = project(&home);
    let run = format!("run-{}", begins(&mut system, "job-a", &json!([])));
    session(&mut system, &format!("sess-{run}"), "cron");
    submit(&mut system, wide(&run, &root), json!({}));
    for request in [read("docs/a.md"), write("docs/a.md"), shell("ls docs")] {
        assert_eq!(rule(&mut system, &run, &request), refused(), "{request}");
    }
    let ledger = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    let broken = r#"UPDATE cron_jobs SET permissions_json = '[{"permission":"everything"}]'"#;
    assert_eq!(ledger.execute(broken, []).unwrap(), 1);
    let wish = json!({"run_id": run, "request": read("docs/a.md")});
    let answer = system.call("trust.check_permission", wish);
    assert!(answer["error"]["data"]["code"].is_string(), "{answer}");
}

/// The worker of a scheduler that is gone may come when the execution has ended without it. Its run would have nobody who looks after it.
#[test]
fn no_run_begins_for_an_execution_that_is_over() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = client(&home, "system.token");
    let root = project(&home);
    let run = format!("run-{}", begins(&mut system, "job-a", &json!([])));
    let ended = system.call(
        "cron.record_execution",
        json!({"job_id": "job-a", "scheduled_utc": MOMENT, "at_utc": "2026-03-29T00:32:00.000Z", "status": "failed",
            "lease_epoch": 0}),
    );
    assert_eq!(ended["result"]["status"], json!("failed"), "{ended}");
    session(&mut system, &format!("sess-{run}"), "cron");
    let wish = json!({"contract": wide(&run, &root), "command_id": "cmd-late"});
    let late = system.call("run.submit", wish);
    let code = &late["error"]["data"]["code"];
    assert_eq!(code, &json!("ERR_INVALID_TRANSITION"), "{late}");
    let runs = system.call("run.list", json!({"limit": 10}));
    assert_eq!(runs["result"]["runs"], json!([]), "{runs}");
}
