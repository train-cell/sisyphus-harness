//! When the person has the word: after their no, and as long as a question waits for them, no review answers anything of the task. The review here
//! says yes to everything, and nobody compares commands.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{
    ask, contract, decision, ok, project, refused, session, shell, start_calm, submit,
};
use common::review::{RUN, begun, hostile, hostile_in, start};
use common::work::{moves, receipt, token_of, until_lost, worker};
use common::{Client, Home};
use serde_json::{Value, json};
use std::path::Path;

const NEEDS_A_PERSON: &str = "ERR_APPROVAL_REQUIRED";
const WAITS_FOR_ONE: &str = "ERR_COMMAND_CONFLICT";

fn says(home: &Home, question: &Value, yes: bool) {
    let answer = decision(&question["approval"]["approval_id"], yes, 0);
    ok(&mut home.owner(), "trust.approval_resolve", answer);
}

fn within(text: &str, folder: &str) -> Value {
    let mut request = shell(text);
    request["folder"] = json!(folder);
    request
}

/// A model that got a no writes the same thing in another way, or lets a script do it. So the words of the command do not matter any more.
#[test]
fn after_a_no_of_a_person_every_command_of_the_run_is_for_them() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    std::fs::write(root.join("φτιάξε.sh"), "mkdir -p όχι\n").unwrap();
    let scripts = json!({"scripts": {"gen": "mkdir -p όχι", "lint": "eslint src"}});
    std::fs::write(root.join("package.json"), scripts.to_string()).unwrap();
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let before = shell("mkdir -p πριν");
    let unused = hostile(&mut system, "yes-before", lease, &before).unwrap();
    let question = ask(&mut system, "ask-1", RUN, lease, "mkdir -p όχι");
    says(&home, &question, false);
    let argv = json!({"permission": "process_exec", "tool_class": "shell", "command": {"argv": ["mkdir", "όχι"]}});
    let whole = root.to_str().unwrap();
    let all = [
        shell("mkdir -p όχι"),
        within("mkdir -p όχι", "."),
        within("mkdir -p ../όχι", "src"),
        argv,
        shell("mkdir  -p 'όχι'"),
        shell(&format!("mkdir -p '{whole}/όχι'")),
        // On this disk it is the same folder.
        shell("mkdir -p ΌΧΙ"),
        shell("mkdir -p όχι/μέσα"),
        shell("sh φτιάξε.sh"),
        shell("npm run gen"),
        // And whatever else it is, because nobody can say what is the same.
        within("mkdir -p όχι", "src"),
        shell("mkdir -p ναι"),
        shell("npm run lint"),
        shell("npx vitest run"),
    ];
    for (at, request) in all.iter().enumerate() {
        let given = hostile(&mut system, &format!("yes-{at}"), lease, request);
        assert_eq!(given, Err(NEEDS_A_PERSON.to_owned()), "{request}");
    }
    // A yes from before the no does not start either.
    let late = start("run-before", lease, &before, &unused);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", late),
        NEEDS_A_PERSON
    );
    // What the rules allow by themselves was never a question.
    let look = json!({"run_id": RUN, "request": shell("git status")});
    let seen = ok(&mut system, "trust.check_permission", look);
    assert_eq!(seen["verdict"], json!("allow"));
    // The person says yes to one of them, and only that one runs.
    let question = ask(&mut system, "ask-2", RUN, lease, "mkdir -p ναι");
    says(&home, &question, true);
    let id = &question["approval"]["approval_id"];
    let run = start("run-yes", lease, &shell("mkdir -p ναι"), id);
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", run)["code"],
        json!(0)
    );
    let given = hostile(&mut system, "yes-after", lease, &shell("mkdir -p κι-αυτό"));
    assert_eq!(given, Err(NEEDS_A_PERSON.to_owned()));
    assert!(root.join("ναι").is_dir());
    assert!(!root.join("όχι").exists() && !root.join("πριν").exists());
}

/// As long as somebody is asked, only their answer counts, whatever happens to the files meanwhile and whatever the next command is.
#[test]
fn while_a_question_waits_for_a_person_no_review_answers() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let put = |text: &str| std::fs::write(root.join("φτιάξε.sh"), text).unwrap();
    put("mkdir one\n");
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let make = shell("sh φτιάξε.sh");
    let other = shell("mkdir άλλο");
    let unused = hostile(&mut system, "yes-before", lease, &other).unwrap();
    let question = ask(&mut system, "ask-1", RUN, lease, "sh φτιάξε.sh");
    for (at, (text, request)) in [
        ("mkdir one\n", &make),
        ("mkdir two\n", &make),
        ("mkdir two\n", &within("sh φτιάξε.sh", ".")),
        ("mkdir three\n", &shell("sh ./φτιάξε.sh")),
        ("mkdir three\n", &shell("mkdir one")),
        ("mkdir three\n", &shell("npx vitest run")),
    ]
    .into_iter()
    .enumerate()
    {
        put(text);
        let given = hostile(&mut system, &format!("yes-{at}"), lease, request);
        assert_eq!(given, Err(WAITS_FOR_ONE.to_owned()), "{text} {request}");
    }
    let early = start("run-early", lease, &other, &unused);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", early),
        WAITS_FOR_ONE
    );
    let open = ok(&mut system, "trust.approval_list", json!({}));
    assert_eq!(open["questions"].as_array().unwrap().len(), 1);
    // Their yes is about the file as it was.
    says(&home, &question, true);
    let id = &question["approval"]["approval_id"];
    let late = start("run-1", lease, &make, id);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", late),
        "ERR_APPROVAL_DRIFT"
    );
    put("mkdir one\n");
    let run = start("run-2", lease, &make, id);
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", run)["code"],
        json!(0)
    );
    assert!(root.join("one").is_dir() && !root.join("two").exists());
    // They have said yes, so the review has its word again, and its yes from before counts.
    let run = start("run-3", lease, &other, &unused);
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", run)["code"],
        json!(0)
    );
    assert!(hostile(&mut system, "yes-after", lease, &shell("mkdir νέο")).is_ok());
}

/// A run of the task that `above` belongs to, or of a new one, in the session of the first message. The answer is the token of its worker.
fn begins(client: &mut Client, run: &str, above: Option<&str>, root: &Path, places: &[&str]) {
    let caps = json!({"max_tokens": 1000});
    let mut body = contract(run, "sess-one", root.to_str().unwrap(), caps);
    body["mode"] = json!("accept_edits");
    body["editable_scope"] = json!(places);
    let more = above.map_or(json!({}), |above| json!({"parent_run_id": above}));
    submit(client, body, more);
}

/// Asks the review for one more folder. The answer is the code of the refusal, if there is one.
fn may(client: &mut Client, run: &str, id: &str, folder: &str) -> Option<String> {
    let request = shell(&format!("mkdir {folder}/{id}"));
    hostile_in(client, run, id, 0, &request).err()
}

/// Two helpers and their lead work on one task. What a person has refused to one of them, no other one gets from a review. The next message of the
/// person begins another task.
#[test]
fn a_no_counts_in_the_whole_task_and_ends_with_the_next_message() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    for name in ["src", "docs", "lib"] {
        std::fs::create_dir_all(root.join(name)).unwrap();
        std::fs::write(root.join(name).join("a.md"), "x\n").unwrap();
    }
    let (mut system, _) = begun(&home, &root, "accept_edits");
    session(&mut system, "sess-one", "tui");
    begins(&mut system, "lead", None, &root, &["."]);
    begins(&mut system, "a", Some("lead"), &root, &["src"]);
    begins(&mut system, "b", Some("lead"), &root, &["docs"]);
    begins(&mut system, "a-below", Some("a"), &root, &["src"]);
    let task = [
        ("a", "src"),
        ("lead", "lib"),
        ("b", "docs"),
        ("a-below", "src"),
    ];
    for (run, folder) in task {
        let end = may(&mut system, run, &format!("{run}-1"), folder);
        assert_eq!(end, None, "{run}");
    }
    // A question of one of them waits.
    let question = ask(&mut system, "ask-1", "a", 0, "mkdir src/όχι");
    for (run, folder) in task {
        let end = may(&mut system, run, &format!("{run}-2"), folder);
        assert_eq!(end.as_deref(), Some(WAITS_FOR_ONE), "{run}");
    }
    // Another task goes on.
    assert_eq!(may(&mut system, RUN, "other-1", "lib"), None);
    says(&home, &question, false);
    // Whoever begins only now belongs to the task too.
    begins(&mut system, "c", Some("lead"), &root, &["lib"]);
    for (run, folder) in task.into_iter().chain([("c", "lib")]) {
        let end = may(&mut system, run, &format!("{run}-3"), folder);
        assert_eq!(end.as_deref(), Some(NEEDS_A_PERSON), "{run}");
    }
    begins(&mut system, "next", None, &root, &["."]);
    assert_eq!(may(&mut system, "next", "next-1", "docs"), None);
    assert_eq!(may(&mut system, RUN, "other-2", "lib"), None);
}

/// Another model goes on where the first one has failed. The no was about the task, and not about the model.
#[test]
fn a_no_counts_for_whoever_takes_the_task_over() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, _) = begun(&home, &root, "accept_edits");
    session(&mut system, "sess-one", "tui");
    let caps = json!({"max_tokens": 1000});
    let mut body = contract("first", "sess-one", root.to_str().unwrap(), caps);
    body["mode"] = json!("accept_edits");
    let begun = submit(&mut system, body, json!({}));
    let mut works = worker(&home, &token_of(&json!({"result": begun})));
    ok(&mut works, "run.append_event", moves("first", "running"));
    let question = ask(&mut system, "ask-1", "first", 0, "mkdir όχι");
    says(&home, &question, false);
    let end = receipt("first", "failed", Some("provider_gone"), "failed");
    let end = json!({"command_id": "end", "run_id": "first", "receipt": end});
    ok(&mut works, "run.finish", end);
    begins(&mut system, "second", Some("first"), &root, &["."]);
    let end = may(&mut system, "second", "second-1", "src");
    assert_eq!(end.as_deref(), Some(NEEDS_A_PERSON));
    begins(&mut system, "helper", Some("second"), &root, &["src"]);
    let end = may(&mut system, "helper", "helper-1", "src");
    assert_eq!(end.as_deref(), Some(NEEDS_A_PERSON));
}

/// A program is killed while its question waits. Whoever goes on with the run would never hear the answer, so the question is over. Nobody has said
/// no, and what a person has said counts for the next worker too.
#[test]
fn a_question_of_a_lost_worker_is_over_and_an_answer_stays() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, _) = begun(&home, &root, "accept_edits");
    session(&mut system, "sess-one", "tui");
    let caps = json!({"max_tokens": 1000});
    let mut body = contract("lost", "sess-one", root.to_str().unwrap(), caps);
    body["mode"] = json!("accept_edits");
    let begun = submit(&mut system, body, json!({}));
    let mut works = worker(&home, &token_of(&json!({"result": begun})));
    ok(&mut works, "run.append_event", moves("lost", "running"));
    let given = ask(&mut system, "ask-yes", "lost", 0, "mkdir ναι");
    says(&home, &given, true);
    let question = ask(&mut system, "ask-1", "lost", 0, "mkdir ίσως");
    let end = may(&mut system, "lost", "one", "src");
    assert_eq!(end.as_deref(), Some(WAITS_FOR_ONE));
    let take = |works: Client, id: &str| {
        drop(works);
        let wish = json!({"command_id": id, "run_id": "lost"});
        let taken = until_lost(|| home.system().call("run.take_over", wish.clone()));
        let lease = taken["result"]["run"]["lease_epoch"].as_i64().unwrap();
        (worker(&home, &token_of(&taken)), lease)
    };
    let (works, lease) = take(works, "take-1");
    let open = ok(&mut system, "trust.approval_list", json!({}));
    assert_eq!(open["questions"], json!([]));
    let late = decision(&question["approval"]["approval_id"], true, 0);
    assert_eq!(
        refused(&mut home.owner(), "trust.approval_resolve", late),
        "ERR_APPROVAL_EXPIRED"
    );
    let make = shell("mkdir δύο");
    assert!(hostile_in(&mut system, "lost", "two", lease, &make).is_ok());
    let id = &given["approval"]["approval_id"];
    let mut run = start("run-yes", lease, &shell("mkdir ναι"), id);
    run["run_id"] = json!("lost");
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", run)["code"],
        json!(0)
    );
    // A real no stays one, whoever goes on.
    let question = ask(&mut system, "ask-2", "lost", lease, "mkdir όχι");
    says(&home, &question, false);
    let (_works, lease) = take(works, "take-2");
    let make = shell("mkdir τρία");
    let end = hostile_in(&mut system, "lost", "three", lease, &make);
    assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()));
}
