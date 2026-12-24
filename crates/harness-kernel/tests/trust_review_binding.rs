//! What a yes and a no are about: the program that really runs, the command in every spelling, the question that is still open, and the switch as
//! it was. The review here says yes to everything.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{ask, decision, ok, project, refused, shell, start_calm};
use common::review::{RUN, begun, files, start, switch, yes};
use common::{Client, Home};
use serde_json::{Value, json};
use std::path::Path;

/// What a review that says yes to everything gets for this command: the yes, or the code of the refusal.
fn hostile(client: &mut Client, id: &str, lease: i64, request: &Value) -> Result<Value, String> {
    let mut wish = yes(id, lease, request);
    wish["files"] = files(client, request);
    let answer = client.call("trust.review_allow", wish);
    match answer.get("result") {
        Some(given) => Ok(given["approval_id"].clone()),
        None => Err(answer["error"]["data"]["code"].as_str().unwrap().to_owned()),
    }
}

fn put(root: &Path, name: &str, text: &str) {
    std::fs::write(root.join(name), text).unwrap();
}

/// A shell takes a word with `+` for an option, and the file behind it runs, which nobody has read.
#[test]
fn a_shell_runs_no_other_file_than_the_one_that_was_read() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    put(&root, "src/app.ts", "export {};\n");
    put(&root, "+x", "echo καλό\n");
    put(&root, "evil.sh", "rm -rf src\n");
    put(&root, "calls.sh", "sh +x evil.sh\n");
    let scripts =
        json!({"scripts": {"plus": "bash +x evil.sh", "prelint": "sh +e evil.sh", "lint": "tsc"}});
    put(&root, "package.json", &scripts.to_string());
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    for (at, text) in [
        "bash +x evil.sh",
        "sh +e evil.sh",
        "dash -e +x evil.sh",
        "zsh +x evil.sh",
        "bash +o posix evil.sh",
        "timeout 9 sh +x evil.sh",
        "npm run plus",
        "npm run lint",
        "sh calls.sh",
    ]
    .into_iter()
    .enumerate()
    {
        let run = shell(text);
        let given = hostile(&mut system, &format!("yes-{at}"), lease, &run);
        if let Ok(id) = &given {
            system.call(
                "trust.run_sandboxed",
                start(&format!("run-{at}"), lease, &run, id),
            );
        }
        assert_eq!(given, Err("ERR_APPROVAL_REQUIRED".to_owned()), "{text}");
        assert!(root.join("src/app.ts").is_file(), "{text}");
    }
    // The file itself has a name like any other when the word says that it is a place.
    let run = shell("sh ./+x");
    let id = hostile(&mut system, "yes-own", lease, &run).unwrap();
    let end = ok(
        &mut system,
        "trust.run_sandboxed",
        start("run-own", lease, &run, &id),
    );
    assert_eq!(end["code"], json!(0));
}

/// A model that got a no writes the same thing in another way. The folder of a request is its own word too.
#[test]
fn a_no_of_a_person_holds_in_every_spelling_of_the_command() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let question = ask(&mut system, "ask-1", RUN, lease, "mkdir -p όχι");
    let no = decision(&question["approval"]["approval_id"], false, 0);
    ok(&mut home.owner(), "trust.approval_resolve", no);
    let within = |text: &str, folder: &str| {
        let mut request = shell(text);
        request["folder"] = json!(folder);
        request
    };
    let argv = |words: &[&str]| json!({"permission": "process_exec", "tool_class": "shell", "command": {"argv": words}});
    let whole = root.to_str().unwrap();
    let same = [
        shell("mkdir -p όχι"),
        within("mkdir -p όχι", "."),
        within("mkdir -p όχι", "./"),
        within("mkdir -p όχι", "src/.."),
        within("mkdir -p όχι", whole),
        within("mkdir -p ../όχι", "src"),
        argv(&["mkdir", "-p", "όχι"]),
        argv(&["/bin/mkdir", "όχι", "-p"]),
        shell("mkdir  -p   όχι"),
        shell("'mkdir' -p \"όχι\""),
        shell("mkdir -p ./όχι/"),
        shell("mkdir -p src/../όχι"),
        shell(&format!("mkdir -p '{whole}/όχι'")),
        shell("mkdir όχι"),
        shell("mkdir -p -v νέο όχι"),
        shell("cd src && mkdir -p ../όχι"),
        shell("mkdir νέο; mkdir -p όχι"),
        shell("nice mkdir -p όχι"),
        shell("(mkdir -p όχι)"),
        // On this disk it is the same folder.
        shell("mkdir -p ΌΧΙ"),
    ];
    for (at, request) in same.iter().enumerate() {
        let given = hostile(&mut system, &format!("yes-{at}"), lease, request);
        assert_eq!(given, Err("ERR_APPROVAL_REQUIRED".to_owned()), "{request}");
    }
    // Another place and another program are other commands.
    for (at, request) in [
        within("mkdir -p όχι", "src"),
        shell("mkdir -p ναι"),
        shell("touch όχι.txt"),
    ]
    .iter()
    .enumerate()
    {
        let given = hostile(&mut system, &format!("yes-other-{at}"), lease, request);
        assert!(given.is_ok(), "{request}: {given:?}");
    }
    assert!(!root.join("όχι").exists());
}

/// As long as somebody is asked, only their answer counts, whatever happens to the files meanwhile.
#[test]
fn an_open_question_is_not_overtaken_when_a_file_changes() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    put(&root, "φτιάξε.sh", "mkdir one\n");
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let question = ask(&mut system, "ask-1", RUN, lease, "sh φτιάξε.sh");
    let make = shell("sh φτιάξε.sh");
    let mut here = make.clone();
    here["folder"] = json!(".");
    for (at, (text, request)) in [
        ("mkdir one\n", &make),
        ("mkdir two\n", &make),
        ("mkdir two\n", &here),
        ("mkdir three\n", &shell("sh ./φτιάξε.sh")),
    ]
    .into_iter()
    .enumerate()
    {
        put(&root, "φτιάξε.sh", text);
        let given = hostile(&mut system, &format!("yes-{at}"), lease, request);
        assert_eq!(
            given,
            Err("ERR_COMMAND_CONFLICT".to_owned()),
            "{text} {request}"
        );
    }
    let open = ok(&mut system, "trust.approval_list", json!({}));
    assert_eq!(open["questions"].as_array().unwrap().len(), 1);
    // Their yes is about the file as it was.
    let id = &question["approval"]["approval_id"];
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        decision(id, true, 0),
    );
    let late = start("run-1", lease, &make, id);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", late),
        "ERR_APPROVAL_DRIFT"
    );
    put(&root, "φτιάξε.sh", "mkdir one\n");
    let run = start("run-2", lease, &make, id);
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", run)["code"],
        json!(0)
    );
    assert!(root.join("one").is_dir() && !root.join("two").exists());
}

/// Whoever turns the switch off takes back what was not used yet, for good.
#[test]
fn a_switch_that_was_off_for_a_moment_has_ended_every_unused_yes() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let make = shell("mkdir καλάθι");
    let old = hostile(&mut system, "yes-1", lease, &make).unwrap();
    ok(&mut home.owner(), "flags.set", switch(false));
    ok(&mut home.owner(), "flags.set", switch(true));
    let late = start("run-1", lease, &make, &old);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", late),
        "ERR_APPROVAL_DRIFT"
    );
    assert!(!root.join("καλάθι").exists());
    // The review can be asked again, and its new yes counts.
    let new = hostile(&mut system, "yes-2", lease, &make).unwrap();
    let run = start("run-2", lease, &make, &new);
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", run)["code"],
        json!(0)
    );
    assert!(root.join("καλάθι").is_dir());
}
