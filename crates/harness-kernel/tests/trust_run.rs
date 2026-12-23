//! Commands in the sandbox over the socket (plan §6.2, Appendix B): judged, asked about, used once, run, cleaned, kept, and stopped.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{
    ask, assert_unchanged, contract, decision, ok, project, refused, run_in, session, shell,
    start_calm, state, submit,
};
use common::{Client, Home};
use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, Instant};

const RUN: &str = "run-1";

fn wish(id: &str, lease: i64, text: &str) -> Value {
    json!({"command_id": id, "run_id": RUN, "lease_epoch": lease, "request": shell(text), "wall_ms": 60_000})
}

fn text_of(client: &mut Client, output: &Value) -> String {
    let request = json!({"sha256": output["sha256"], "project_id": common::machine::PROJECT});
    let blob = ok(client, "store.get_blob", request);
    let hex = blob["data_hex"].as_str().unwrap().to_owned();
    let bytes: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
        .collect();
    assert_eq!(blob["total"], output["bytes"]);
    String::from_utf8(bytes).unwrap()
}

fn effects(client: &mut Client) -> Vec<Value> {
    let review = ok(client, "run.review", json!({"run_id": RUN}));
    review["effects"].as_array().unwrap().clone()
}

/// A yes of the owner for this command.
fn approved(home: &Home, id: &str, lease: i64, text: &str) -> Value {
    let wish = wish(id, lease, text);
    let question = ok(&mut home.system(), "trust.approval_create", wish);
    let approval_id = question["approval"]["approval_id"].clone();
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        decision(&approval_id, true, 0),
    );
    approval_id
}

#[test]
fn a_command_that_the_rules_allow_runs_and_its_output_is_kept_without_secrets() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let value = format!("{}{}", "sk-example-", "z7".repeat(12));
    ok(
        &mut home.owner(),
        "trust.secret_set",
        json!({"name": "a.key", "value": value}),
    );
    std::fs::write(root.join("log.txt"), format!("Καλημέρα {value} τέλος\n")).unwrap();
    let request = wish("cmd-1", lease, "cat log.txt; cat λείπει.txt");
    let answer = ok(&mut system, "trust.run_sandboxed", request.clone());
    assert_eq!(
        (&answer["end"], &answer["code"]),
        (&json!("exited"), &json!(1))
    );
    assert_eq!(answer["effect_id"], Value::Null, "it can change nothing");
    let out = text_of(&mut system, &answer["stdout"]);
    assert!(
        out.starts_with("Καλημέρα ") && out.ends_with(" τέλος\n"),
        "{out}"
    );
    assert!(
        !out.contains(&value) && answer["stdout"]["is_redacted"] == json!(true),
        "{out}"
    );
    assert!(text_of(&mut system, &answer["stderr"]).contains("λείπει.txt"));
    // A repeat answers the first time, also when the project has changed.
    std::fs::remove_file(root.join("log.txt")).unwrap();
    assert_eq!(ok(&mut system, "trust.run_sandboxed", request), answer);
    let mut other = wish("cmd-1", lease, "cat notes.md");
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", other.clone()),
        "ERR_COMMAND_CONFLICT"
    );
    other["command_id"] = json!("cmd-2");
    let answer = ok(&mut system, "trust.run_sandboxed", other);
    assert_eq!(text_of(&mut system, &answer["stdout"]), "πρώτη γραμμή\n");
}

#[test]
fn a_command_that_needs_a_yes_runs_once_with_it_and_never_without() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let command = "cp notes.md αντίγραφο.md";
    let run = |id: &str, approval: Option<&Value>, command: &str| {
        let mut request = wish(id, lease, command);
        if let Some(approval) = approval {
            request["approval_id"] = approval.clone();
        }
        request
    };
    let question = ok(
        &mut system,
        "trust.approval_create",
        wish("cmd-q", lease, command),
    );
    let approval = question["approval"]["approval_id"].clone();
    let before = state(&home);
    assert_eq!(
        refused(
            &mut system,
            "trust.run_sandboxed",
            run("cmd-0", None, command)
        ),
        "ERR_APPROVAL_REQUIRED"
    );
    assert_eq!(
        refused(
            &mut system,
            "trust.run_sandboxed",
            run("cmd-0", None, "rm -rf .")
        ),
        "ERR_DENIED"
    );
    let unknown = json!("apr_unknown");
    assert_eq!(
        refused(
            &mut system,
            "trust.run_sandboxed",
            run("cmd-0", Some(&unknown), command)
        ),
        "ERR_NOT_FOUND"
    );
    assert_eq!(
        refused(
            &mut system,
            "trust.run_sandboxed",
            run("cmd-0", Some(&approval), "ls")
        ),
        "ERR_CONTRACT_RULE"
    );
    assert_unchanged(&home, &before);
    // Nobody has answered yet.
    assert_eq!(
        refused(
            &mut system,
            "trust.run_sandboxed",
            run("cmd-1", Some(&approval), command)
        ),
        "ERR_APPROVAL_REQUIRED"
    );
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        decision(&approval, true, 0),
    );
    // A yes to one command is none to another, nor to a longer one of the same.
    let mut longer = run("cmd-1", Some(&approval), command);
    longer["wall_ms"] = json!(60_001);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", longer),
        "ERR_APPROVAL_DRIFT"
    );
    let other = run("cmd-1", Some(&approval), "cp notes.md other.md");
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", other),
        "ERR_APPROVAL_DRIFT"
    );
    assert!(effects(&mut system).is_empty() && !root.join("αντίγραφο.md").exists());
    let request = run("cmd-1", Some(&approval), command);
    let answer = ok(&mut system, "trust.run_sandboxed", request.clone());
    assert_eq!(
        (&answer["end"], &answer["code"]),
        (&json!("exited"), &json!(0)),
        "{answer}"
    );
    let copy = root.join("αντίγραφο.md");
    assert!(copy.exists());
    let done = effects(&mut system);
    assert_eq!(done.len(), 1);
    assert_eq!(
        (&done[0]["state"], &done[0]["approval_id"]),
        (&json!("confirmed"), &approval)
    );
    assert_eq!(done[0]["effect_id"], answer["effect_id"]);
    std::fs::remove_file(&copy).unwrap();
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", request),
        answer,
        "a repeat"
    );
    let second = run("cmd-2", Some(&approval), command);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", second),
        "ERR_COMMAND_CONFLICT"
    );
    assert!(
        !copy.exists() && effects(&mut system).len() == 1,
        "it ran once"
    );
}

#[test]
fn a_yes_ends_when_the_rules_the_base_or_the_contract_are_others() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let git = |name: &str, text: &str| {
        let path = root.join(".git").join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    git("HEAD", "ref: refs/heads/main\n");
    git("refs/heads/main", &"1".repeat(40));
    let lease = run_in(&mut system, RUN, &root, "ask");
    let command = "cp notes.md b.md";
    let approval = approved(&home, "cmd-q", lease, command);
    let mut request = wish("cmd-1", lease, command);
    request["approval_id"] = approval;
    git("refs/heads/main", &"2".repeat(40));
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", request.clone()),
        "ERR_STALE_BASE"
    );
    git("refs/heads/main", &"1".repeat(40));
    home.config(
        "rules.toml",
        "version = 1\npolicy_version = \"1.0.0\"\n[[command]]\nid = \"no-dd\"\ndecision = \"deny\"\nprefix = [\"dd\"]\nreason = \"No.\"\nmatch = [\"dd if=a\"]\nnot_match = [\"ls\"]\n",
    );
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", request.clone()),
        "ERR_APPROVAL_DRIFT"
    );
    std::fs::remove_file(home.path().join("config/rules.toml")).unwrap();
    git("HEAD", "nonsense");
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", request.clone()),
        "ERR_STALE_BASE"
    );
    git("HEAD", "ref: refs/heads/main\n");
    assert!(!root.join("b.md").exists());
    let answer = ok(&mut system, "trust.run_sandboxed", request);
    assert_eq!(
        answer["code"],
        json!(0),
        "the yes was kept until now: {answer}"
    );
}

#[test]
fn a_yes_to_a_script_is_a_yes_to_what_the_script_says_now() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let script = root.join("src/φτιάξε.sh");
    std::fs::write(&script, "echo καλό > src/out.txt\n").unwrap();
    let lease = run_in(&mut system, RUN, &root, "ask");
    let command = "cd src && cd .. && sh src/φτιάξε.sh";
    let mut request = wish("cmd-1", lease, command);
    request["approval_id"] = approved(&home, "cmd-q", lease, command);
    std::fs::write(&script, "echo κακό > src/out.txt\n").unwrap();
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", request.clone()),
        "ERR_APPROVAL_DRIFT"
    );
    assert!(!root.join("src/out.txt").exists());
    // The changed script is another question.
    let question = ask(&mut system, "cmd-q2", RUN, lease, command);
    assert_eq!(question["approval"]["status"], json!("pending"));
    std::fs::write(&script, "echo καλό > src/out.txt\n").unwrap();
    ok(&mut system, "trust.run_sandboxed", request);
    assert_eq!(
        std::fs::read_to_string(root.join("src/out.txt")).unwrap(),
        "καλό\n"
    );
}

#[test]
fn a_command_that_cannot_start_costs_no_yes_and_leaves_no_trace() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let command = "cp ../notes.md c.md";
    let mut request = wish("cmd-q", lease, command);
    request["request"]["folder"] = json!("src");
    let question = ok(&mut system, "trust.approval_create", request.clone());
    let approval = question["approval"]["approval_id"].clone();
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        decision(&approval, true, 0),
    );
    request["command_id"] = json!("cmd-1");
    request["approval_id"] = approval;
    std::fs::rename(root.join("src"), root.join("moved")).unwrap();
    let before = state(&home);
    let code = refused(&mut system, "trust.run_sandboxed", request.clone());
    assert!(
        ["ERR_SANDBOX_SPEC", "ERR_DENIED", "ERR_PATH_UNRESOLVED"].contains(&code.as_str()),
        "{code}"
    );
    assert_unchanged(&home, &before);
    std::fs::rename(root.join("moved"), root.join("src")).unwrap();
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", request)["code"],
        json!(0)
    );
    assert!(root.join("src/c.md").exists());
}

fn wait_for(path: &Path) {
    let deadline = Instant::now() + Duration::from_secs(60);
    while !path.exists() {
        assert!(Instant::now() < deadline, "{} never came", path.display());
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Runs a command that writes `began` and then goes on for a long time, while `stop` ends it.
fn stopped_by(stop: impl FnOnce(&Home)) -> (Home, common::Kernel, Value) {
    let home = Home::new();
    let kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let command = "touch began; sleep 50; touch ended";
    let approval = approved(&home, "cmd-q", lease, command);
    let mut request = wish("cmd-1", lease, command);
    request["approval_id"] = approval;
    let answer = std::thread::scope(|scope| {
        let request = &request;
        let running = scope.spawn(move || {
            system.wait_up_to(Duration::from_secs(90));
            system.call("trust.run_sandboxed", request.clone())
        });
        wait_for(&root.join("began"));
        // The same command from another connection does not start a second time.
        assert_eq!(
            refused(&mut home.system(), "trust.run_sandboxed", request.clone()),
            "ERR_PAUSED"
        );
        stop(&home);
        running.join().unwrap()
    });
    assert!(!root.join("ended").exists());
    (home, kernel, answer)
}

#[test]
fn a_stop_ends_the_commands_of_a_run_and_a_repeat_of_it_stops_nothing_new() {
    let stop = json!({"command_id": "cmd-stop", "run_id": RUN});
    let (home, _kernel, answer) = stopped_by(|home| {
        let stopped = ok(&mut home.owner(), "trust.kill_sandbox", stop.clone());
        assert_eq!(stopped["stopped"], json!(1));
    });
    let mut system = home.system();
    assert_eq!(answer["result"]["end"], json!("stopped"), "{answer}");
    assert_eq!(effects(&mut system)[0]["state"], json!("confirmed"));
    assert_eq!(
        ok(&mut home.owner(), "trust.kill_sandbox", stop)["stopped"],
        json!(1),
        "a repeat"
    );
    let none = ok(
        &mut system,
        "trust.kill_sandbox",
        json!({"command_id": "cmd-stop", "run_id": RUN}),
    );
    assert_eq!(none["stopped"], json!(0), "nothing runs any more");
    assert_eq!(
        refused(
            &mut system,
            "trust.kill_sandbox",
            json!({"run_id": "run-unknown"})
        ),
        "ERR_NOT_FOUND"
    );
}

#[test]
fn a_cancelled_run_has_no_command_that_goes_on() {
    let (home, _kernel, answer) = stopped_by(|home| {
        ok(
            &mut home.owner(),
            "run.cancel",
            json!({"command_id": "cmd-c", "run_id": RUN}),
        );
    });
    assert_eq!(answer["result"]["end"], json!("stopped"), "{answer}");
    let mut system = home.system();
    let lease = 0;
    let late = system.call("trust.run_sandboxed", wish("cmd-late", lease, "ls"));
    assert!(late.get("error").is_some(), "{late}");
}

#[test]
fn a_kernel_that_stops_leaves_no_command_behind() {
    let (home, mut kernel, answer) = stopped_by(|home| {
        ok(&mut home.owner(), "kernel.shutdown", json!({}));
    });
    assert!(kernel.child.wait().unwrap().success());
    // The connection may end before the answer is sent. The next kernel knows it.
    if answer.get("result").is_some() {
        assert_eq!(answer["result"]["end"], json!("stopped"));
    }
    let _kernel = start_calm(&home);
    assert_eq!(effects(&mut home.system())[0]["state"], json!("confirmed"));
}

#[test]
fn the_deadline_and_the_limit_of_the_output_hold() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &project(&home), "ask");
    let mut slow = wish("cmd-1", lease, "sleep 50");
    slow["wall_ms"] = json!(300);
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", slow)["end"],
        json!("deadline")
    );
    system.wait_up_to(Duration::from_secs(90));
    let loud = wish("cmd-2", lease, "cat /dev/zero");
    let answer = ok(&mut system, "trust.run_sandboxed", loud);
    assert_eq!(answer["end"], json!("output_limit"), "{answer}");
    assert!(answer["stdout"]["bytes"].as_u64().unwrap() <= 8 << 20);
}

#[test]
fn the_home_of_the_harness_is_closed_for_a_command() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &project(&home), "ask");
    let token = home.path().join("run/owner.token");
    let app_home = home.path();
    let folder = app_home.file_name().unwrap();
    let ways = [
        format!("cat '{}'", token.display()),
        format!("cat ../{}/run/owner.token", folder.to_str().unwrap()),
    ];
    // Even with the yes of a person the sandbox does not show the token.
    for (number, command) in ways.iter().enumerate() {
        let mut request = wish(&format!("cmd-{number}"), lease, command);
        request["approval_id"] = approved(&home, &format!("cmd-q{number}"), lease, command);
        let answer = ok(&mut system, "trust.run_sandboxed", request);
        assert_eq!(answer["end"], json!("exited"), "{answer}");
        assert_ne!(answer["code"], json!(0), "{answer}");
        assert_eq!(answer["stdout"]["bytes"], json!(0));
    }
}

#[test]
fn a_trial_stops_at_its_next_command_when_the_switch_is_off_or_a_person_works() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    home.switches(true, true);
    session(&mut system, "sess-eval", "eval");
    for (run, origin) in [
        ("run-trial", "evolve_trial"),
        ("run-growth", "growth_trial"),
    ] {
        let caps = json!({"max_tokens": 1000});
        let contract = contract(run, "sess-eval", root.to_str().unwrap(), caps.clone());
        submit(&mut system, contract, json!({"origin_id": origin}));
    }
    let caps = json!({"max_tokens": 1000});
    let child = contract("run-child", "sess-eval", root.to_str().unwrap(), caps);
    submit(&mut system, child, json!({"parent_run_id": "run-trial"}));
    let mut other = home.system();
    let mut run = |run: &str, id: &str| {
        let mut request = wish(id, 0, "ls");
        request["run_id"] = json!(run);
        let answer = other.call("trust.run_sandboxed", request);
        let code = answer["error"]["data"]["code"].as_str();
        code.map_or_else(
            || answer["result"]["end"].as_str().unwrap().to_owned(),
            str::to_owned,
        )
    };
    for name in ["run-trial", "run-growth", "run-child"] {
        assert_eq!(run(name, &format!("ls-{name}")), "exited");
    }
    home.switches(false, true);
    assert_eq!(run("run-trial", "ls-a"), "ERR_EVOLUTION_OFF");
    assert_eq!(run("run-child", "ls-b"), "ERR_EVOLUTION_OFF");
    assert_eq!(run("run-growth", "ls-c"), "exited");
    assert_eq!(run_in(&mut system, RUN, &root, "ask"), 0);
    assert_eq!(
        run("run-growth", "ls-d"),
        "ERR_PAUSED",
        "a person works now"
    );
    std::fs::write(home.path().join("config/killswitch.json"), "{").unwrap();
    assert_eq!(run("run-growth", "ls-d"), "ERR_GROWTH_OFF");
    assert_eq!(run(RUN, "ls-e"), "exited", "the work of a person goes on");
}

#[test]
fn two_calls_with_one_yes_run_the_command_once() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let command = "sh -c 'echo once >> count.txt'";
    let approval = approved(&home, "cmd-q", lease, command);
    let start = std::sync::Barrier::new(4);
    let answers: Vec<Value> = std::thread::scope(|scope| {
        let threads: Vec<_> = (0..4)
            .map(|number| {
                let (home, start, approval) = (&home, &start, &approval);
                scope.spawn(move || {
                    let mut client = home.system();
                    client.wait_up_to(Duration::from_secs(90));
                    let mut request = wish(&format!("cmd-{number}"), lease, command);
                    request["approval_id"] = approval.clone();
                    start.wait();
                    client.call("trust.run_sandboxed", request)
                })
            })
            .collect();
        threads.into_iter().map(|one| one.join().unwrap()).collect()
    });
    let won = answers
        .iter()
        .filter(|answer| answer.get("result").is_some())
        .count();
    assert_eq!(won, 1, "{answers:?}");
    assert_eq!(
        std::fs::read_to_string(root.join("count.txt")).unwrap(),
        "once\n"
    );
    assert_eq!(effects(&mut system).len(), 1);
    ask(&mut system, "cmd-next", RUN, lease, command);
}
