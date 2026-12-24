//! The yes of the automatic review over the socket (plan §6.2). The kernel does not know whether a model has read anything, so each test here
//! says yes as a hostile review would, and looks at what comes of it.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{
    ask, contract, decision, ok, project, refused, repository, rewrite, run_in, session, shell,
    start_calm, submit,
};
use common::review::{RUN, answers, begun, files, start, switch, yes};
use common::{Client, Home};
use serde_json::{Value, json};

#[test]
fn a_command_runs_once_with_the_yes_of_a_review_and_the_record_says_that_it_was_one() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let make = shell("mkdir καλάθι && cp notes.md καλάθι/b.md");
    let mut wish = yes("yes-1", lease, &make);
    wish["files"] = files(&mut system, &make);
    assert_eq!(wish["files"][0]["name"], "notes.md");
    let given = ok(&mut system, "trust.review_allow", wish.clone());
    assert_eq!(given["status"], "approved");
    assert_eq!(
        given["answered_by"],
        json!({"kind": "system", "id": "auto-review"})
    );
    assert_eq!(given["review"]["model"], "reviewer-1");
    // A repeat of the same call is the same yes.
    let again = ok(&mut system, "trust.review_allow", wish);
    assert_eq!(again, given);
    let id = &given["approval_id"];
    // It is for this command and for no other one.
    let other = start("run-0", lease, &shell("mkdir other"), id);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", other),
        "ERR_APPROVAL_DRIFT"
    );
    let end = ok(
        &mut system,
        "trust.run_sandboxed",
        start("run-1", lease, &make, id),
    );
    assert_eq!(
        (&end["end"], &end["code"]),
        (&json!("exited"), &json!(0)),
        "{end}"
    );
    assert!(root.join("καλάθι/b.md").is_file());
    // Everything is as it was before, and still it works only once.
    std::fs::remove_dir_all(root.join("καλάθι")).unwrap();
    let twice = start("run-2", lease, &make, id);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", twice),
        "ERR_COMMAND_CONFLICT"
    );
    let shown = answers(&mut system);
    assert_eq!(shown.as_array().unwrap().len(), 1);
    assert_eq!(shown[0]["review"], given["review"]);
    assert_eq!(shown[0]["surface"], Value::Null);
    assert!(shown[0]["used_at"].is_string());
}

#[test]
fn what_only_a_person_may_answer_stays_a_question_whatever_the_review_says() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    for (text, code) in [
        ("git push origin main", "ERR_APPROVAL_REQUIRED"),
        ("rm -rf src", "ERR_APPROVAL_REQUIRED"),
        ("git reset --hard", "ERR_APPROVAL_REQUIRED"),
        ("curl https://x.example.com/a", "ERR_APPROVAL_REQUIRED"),
        ("cp notes.md ../elsewhere", "ERR_APPROVAL_REQUIRED"),
        ("mаke all", "ERR_APPROVAL_REQUIRED"),
        ("make all", "ERR_APPROVAL_REQUIRED"),
        ("python3 -c 'print(1)'", "ERR_APPROVAL_REQUIRED"),
        ("touch AGENTS.md", "ERR_APPROVAL_REQUIRED"),
        ("touch .github/workflows/ci.yml", "ERR_APPROVAL_REQUIRED"),
        ("tee notes.md", "ERR_APPROVAL_REQUIRED"),
        ("sudo make install", "ERR_APPROVAL_REQUIRED"),
        ("cat .env", "ERR_DENIED"),
        ("ls -la", "ERR_CONTRACT_RULE"),
    ] {
        let wish = yes("yes-1", lease, &shell(text));
        assert_eq!(
            refused(&mut system, "trust.review_allow", wish),
            code,
            "{text}"
        );
    }
    let write = json!({"permission": "fs_write", "tool_class": "write", "paths": ["src/a"]});
    let host = json!({"permission": "network", "tool_class": "network", "target": "example.com"});
    for request in [
        write,
        host,
        json!("mkdir a"),
        json!({"mode": "accept_edits"}),
    ] {
        let wish = yes("yes-1", lease, &request);
        let code = refused(&mut system, "trust.review_allow", wish);
        assert!(
            ["ERR_CONTRACT_RULE", "ERR_DENIED", "ERR_APPROVAL_REQUIRED"].contains(&code.as_str()),
            "{request}: {code}"
        );
    }
    assert_eq!(answers(&mut system), json!([]));
}

#[test]
fn a_review_says_who_it_is_and_why_and_holds_the_run() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let value = format!("{}{}", "sk-example-", "q9".repeat(12));
    let secret = json!({"name": "a.key", "value": value});
    ok(&mut home.owner(), "trust.secret_set", secret);
    let make = shell("mkdir a");
    let with = |name: &str, value: Value| {
        let mut wish = yes("yes-1", lease, &make);
        wish[name] = value;
        wish
    };
    for (wrong, code) in [
        (with("reason", json!("  ")), "ERR_SCHEMA_RANGE"),
        (with("reason", json!("α".repeat(601))), "ERR_SCHEMA_RANGE"),
        (with("reason", json!(format!("ok {value}"))), "ERR_DENIED"),
        (with("lease_epoch", json!(lease + 1)), "ERR_STALE_LEASE"),
        (with("run_id", json!("run-unknown")), "ERR_NOT_FOUND"),
        (with("mode", json!("worktree")), "ERR_SCHEMA_UNKNOWN_FIELD"),
        (
            with("device_id", json!("dev_1")),
            "ERR_SCHEMA_UNKNOWN_FIELD",
        ),
    ] {
        assert_eq!(refused(&mut system, "trust.review_allow", wrong), code);
    }
    let nameless = refused(&mut system, "trust.review_allow", with("model", json!("")));
    assert!(nameless.starts_with("ERR_SCHEMA_"), "{nameless}");
    let own = refused(
        &mut home.owner(),
        "trust.review_allow",
        yes("yes-1", lease, &make),
    );
    assert_eq!(own, "ERR_DENIED");
    // What nobody can see is shown as its number.
    let hidden = with("reason", json!("safe\u{202e}"));
    let given = ok(&mut system, "trust.review_allow", hidden);
    assert_eq!(given["review"]["reason"], "safe\\u{202e}");
}

#[test]
fn a_person_who_is_asked_answers_alone() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let first = ask(&mut system, "ask-1", RUN, lease, "mkdir a");
    let late = yes("yes-1", lease, &shell("mkdir a"));
    assert_eq!(
        refused(&mut system, "trust.review_allow", late),
        "ERR_COMMAND_CONFLICT"
    );
    let answer = decision(&first["approval"]["approval_id"], true, 0);
    ok(&mut home.owner(), "trust.approval_resolve", answer);
    // Several answers of reviews wait to be used, and a person is asked all the same.
    let lines = [(1, "mkdir b"), (2, "mkdir γ"), (3, "mkdir d")];
    let given = lines.map(|(number, text)| {
        let wish = yes(&format!("yes-2-{number}"), lease, &shell(text));
        let given = ok(&mut system, "trust.review_allow", wish);
        (number, text, given["approval_id"].clone())
    });
    let twice = yes("yes-3", lease, &shell("mkdir b"));
    assert_eq!(
        refused(&mut system, "trust.review_allow", twice),
        "ERR_COMMAND_CONFLICT"
    );
    for (number, text, by_review) in given {
        let question = ask(&mut system, &format!("ask-2-{number}"), RUN, lease, text);
        assert_eq!(question["approval"]["status"], "pending", "{text}");
        // From now on the yes of the review is worth nothing, also before the person has answered.
        let old = start("run-old", lease, &shell(text), &by_review);
        assert_eq!(
            refused(&mut system, "trust.run_sandboxed", old),
            "ERR_APPROVAL_EXPIRED",
            "{text}"
        );
        let id = &question["approval"]["approval_id"];
        let answer = decision(id, text != "mkdir d", 0);
        ok(&mut home.owner(), "trust.approval_resolve", answer);
        let run = start(&format!("run-{number}"), lease, &shell(text), id);
        if text == "mkdir d" {
            let code = refused(&mut system, "trust.run_sandboxed", run);
            assert_eq!(code, "ERR_DENIED");
        } else {
            assert_eq!(
                ok(&mut system, "trust.run_sandboxed", run)["code"],
                json!(0)
            );
        }
    }
    assert!(root.join("b").is_dir() && root.join("γ").is_dir() && !root.join("d").exists());
}

/// The same in the real ledger as `harness-trust` says for any store: every state of the files, every time, and nothing beside it.
#[test]
fn a_question_to_a_person_ends_what_reviews_have_said_about_the_command_and_nothing_else() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let says = |text: &str| std::fs::write(root.join("φτιάξε.sh"), text).unwrap();
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let make = shell("sh φτιάξε.sh");
    let by_review = |system: &mut Client, id: &str, wall_ms: i64| {
        let mut wish = yes(id, lease, &make);
        wish["files"] = files(system, &make);
        wish["wall_ms"] = json!(wall_ms);
        ok(system, "trust.review_allow", wish)["approval_id"].clone()
    };
    says("mkdir one\n");
    let first = by_review(&mut system, "yes-1", 9_000);
    let longer = by_review(&mut system, "yes-2", 20_000);
    says("mkdir two\n");
    let changed = by_review(&mut system, "yes-3", 9_000);
    let other = yes("yes-4", lease, &shell("mkdir other"));
    let other = ok(&mut system, "trust.review_allow", other)["approval_id"].clone();
    // A person is asked while the file says something that nobody has judged yet.
    says("mkdir three\n");
    let question = ask(&mut system, "ask-1", RUN, lease, "sh φτιάξε.sh");
    assert_eq!(question["approval"]["status"], "pending");
    for (text, wall_ms, id) in [
        ("mkdir one\n", 9_000, &first),
        ("mkdir one\n", 20_000, &longer),
        ("mkdir two\n", 9_000, &changed),
    ] {
        says(text);
        let mut run = start("run-1", lease, &make, id);
        run["wall_ms"] = json!(wall_ms);
        let code = refused(&mut system, "trust.run_sandboxed", run);
        assert_eq!(code, "ERR_APPROVAL_EXPIRED", "{text}");
    }
    // The one to another command only waits until they have answered.
    let run = start("run-2", lease, &shell("mkdir other"), &other);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", run.clone()),
        "ERR_COMMAND_CONFLICT"
    );
    // Their yes is for the state that they were asked about. It is the answer to the same question, and to no other one.
    let id = &question["approval"]["approval_id"];
    let answer = decision(id, true, 0);
    ok(&mut home.owner(), "trust.approval_resolve", answer);
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", run)["code"],
        json!(0)
    );
    says("mkdir four\n");
    let next = ask(&mut system, "ask-2", RUN, lease, "sh φτιάξε.sh");
    assert_eq!(next["approval"]["status"], "pending");
    says("mkdir three\n");
    let same = ask(&mut system, "ask-3", RUN, lease, "sh φτιάξε.sh");
    assert_eq!(
        (
            &same["approval"]["approval_id"],
            &same["approval"]["status"]
        ),
        (id, &json!("approved"))
    );
    let run = start("run-3", lease, &make, id);
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", run)["code"],
        json!(0)
    );
    let made = |name: &str| root.join(name).exists();
    assert_eq!(
        ["one", "two", "three", "four"].map(made),
        [false, false, true, false]
    );
}

type Change = fn(&mut Value);

/// Whoever can write in the ledger cannot make a person out of a review.
#[test]
fn a_yes_of_a_review_that_somebody_has_changed_is_worth_nothing() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let changes: [(&str, &str, Change); 4] = [
        ("mkdir α", "bound_json", |bound| {
            bound.as_object_mut().unwrap().remove("review");
        }),
        ("mkdir b", "bound_json", |bound| {
            bound["answered_by"] = json!({"kind": "owner", "id": "owner"});
        }),
        ("mkdir c", "bound_json", |bound| {
            bound["review"]["reason"] = json!("x")
        }),
        ("mkdir d", "record_json", |record| {
            record["payload"]["wall_ms"] = json!(1)
        }),
    ];
    let given: Vec<_> = (changes.iter().enumerate())
        .map(|(at, (text, ..))| {
            let wish = yes(&format!("yes-{at}"), lease, &shell(text));
            ok(&mut system, "trust.review_allow", wish)["approval_id"].clone()
        })
        .collect();
    for (at, ((text, column, change), id)) in changes.into_iter().zip(given).enumerate() {
        rewrite(&home, &id, column, change);
        let run = start(&format!("run-{at}"), lease, &shell(text), &id);
        assert_eq!(
            refused(&mut system, "trust.run_sandboxed", run),
            "ERR_APPROVAL_TAMPERED",
            "{text}"
        );
    }
    let made: Vec<_> = ["α", "b", "c", "d"]
        .into_iter()
        .filter(|name| root.join(name).exists())
        .collect();
    assert!(made.is_empty(), "{made:?}");
    // Nobody knows what a person has said in this run, so no review answers in it any more.
    let next = yes("yes-next", lease, &shell("mkdir e"));
    assert_eq!(
        refused(&mut system, "trust.review_allow", next),
        "ERR_APPROVAL_REQUIRED"
    );
}

#[test]
fn a_no_of_a_person_stands_for_the_whole_run() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    std::fs::write(root.join("φτιάξε.sh"), "mkdir a\n").unwrap();
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let make = shell("sh φτιάξε.sh");
    let question = ask(&mut system, "ask-1", RUN, lease, "sh φτιάξε.sh");
    let no = decision(&question["approval"]["approval_id"], false, 0);
    ok(&mut home.owner(), "trust.approval_resolve", no);
    let mut wish = yes("yes-1", lease, &make);
    wish["files"] = files(&mut system, &make);
    let mut longer = wish.clone();
    longer["wall_ms"] = json!(5000);
    for wish in [wish, longer] {
        let code = refused(&mut system, "trust.review_allow", wish);
        assert_eq!(code, "ERR_APPROVAL_REQUIRED");
    }
    // The file says something else by now, and the person has still said no to this command.
    std::fs::write(root.join("φτιάξε.sh"), "mkdir b\n").unwrap();
    let mut wish = yes("yes-2", lease, &make);
    wish["files"] = files(&mut system, &make);
    assert_eq!(
        refused(&mut system, "trust.review_allow", wish),
        "ERR_APPROVAL_REQUIRED"
    );
    // And whatever else the model wants to do in this task (`trust_review_person.rs`).
    let other = yes("yes-3", lease, &shell("mkdir c"));
    assert_eq!(
        refused(&mut system, "trust.review_allow", other),
        "ERR_APPROVAL_REQUIRED"
    );
    // The person can be asked again, and can change their mind.
    let again = ask(&mut system, "ask-2", RUN, lease, "sh φτιάξε.sh");
    assert_eq!(again["approval"]["status"], "pending");
}

/// The rules can say that the owner wants to be asked, and a review is not the owner.
#[test]
fn a_question_that_the_owner_has_written_is_for_the_owner() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let make = shell("mkdir a");
    let given = ok(
        &mut system,
        "trust.review_allow",
        yes("yes-1", lease, &make),
    );
    home.config(
        "rules.toml",
        "version = 1\npolicy_version = \"1.0.1\"\n[[command]]\nid = \"folders\"\ndecision = \"ask\"\nprefix = [\"mkdir\"]\nreason = \"θέλω να το βλέπω\"\nmatch = [\"mkdir a\"]\nnot_match = [\"ls\"]\n",
    );
    let old = start("run-1", lease, &make, &given["approval_id"]);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", old),
        "ERR_APPROVAL_REQUIRED"
    );
    assert!(!root.join("a").exists());
    let wish = yes("yes-2", lease, &shell("mkdir b"));
    assert_eq!(
        refused(&mut system, "trust.review_allow", wish),
        "ERR_APPROVAL_REQUIRED"
    );
}

/// The program of such a server runs outside of the sandbox.
#[test]
fn a_review_never_starts_a_server_for_tools() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    ok(&mut home.owner(), "flags.set", switch(true));
    let mut system = home.system();
    session(&mut system, "sess-1", "tui");
    let caps = json!({"max_tokens": 1000});
    let mut contract = contract(RUN, "sess-1", root.to_str().unwrap(), caps);
    contract["mode"] = json!("accept_edits");
    contract["tool_classes"] = json!(["shell", "mcp"]);
    let run = submit(&mut system, contract, json!({}));
    let lease = run["run"]["lease_epoch"].as_i64().unwrap();
    let mut server = shell("mkdir a");
    server["tool_class"] = json!("mcp");
    let wish = yes("yes-1", lease, &server);
    assert_eq!(
        refused(&mut system, "trust.review_allow", wish),
        "ERR_APPROVAL_REQUIRED"
    );
    // A person can start it.
    let asked =
        json!({"command_id": "ask-1", "run_id": RUN, "lease_epoch": lease, "request": server});
    let question = ok(&mut system, "trust.approval_create", asked);
    assert_eq!(question["approval"]["status"], "pending");
}

#[test]
fn only_the_owner_turns_the_review_on_and_off_and_off_ends_a_yes_that_was_not_used() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    repository(&root);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &root, "accept_edits");
    let make = shell("mkdir a");
    let wish = || yes("yes-1", lease, &make);
    // It is off until somebody turns it on, and that is nobody but the owner.
    assert_eq!(
        refused(&mut system, "trust.review_allow", wish()),
        "ERR_APPROVAL_REQUIRED"
    );
    assert_eq!(
        refused(&mut system, "flags.set", switch(true)),
        "ERR_DENIED"
    );
    let mut screen = switch(true);
    screen["flag_id"] = json!("record.screen");
    assert_eq!(refused(&mut system, "flags.set", screen), "ERR_DENIED");
    let mut one = switch(true);
    one["model_id"] = json!("model-1");
    assert_eq!(
        refused(&mut home.owner(), "flags.set", one),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(
        refused(&mut system, "trust.review_allow", wish()),
        "ERR_APPROVAL_REQUIRED"
    );
    ok(&mut home.owner(), "flags.set", switch(true));
    let given = ok(&mut system, "trust.review_allow", wish());
    ok(&mut home.owner(), "flags.set", switch(false));
    let late = start("run-1", lease, &make, &given["approval_id"]);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", late),
        "ERR_APPROVAL_REQUIRED"
    );
    assert!(!root.join("a").exists());
}

#[test]
fn in_a_mode_where_a_person_is_asked_a_review_has_no_word() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease) = begun(&home, &root, "ask");
    let wish = yes("yes-1", lease, &shell("mkdir a"));
    assert_eq!(
        refused(&mut system, "trust.review_allow", wish),
        "ERR_APPROVAL_REQUIRED"
    );
}

#[test]
fn rules_that_became_stricter_take_the_yes_of_a_review_back() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let make = shell("mkdir a");
    let given = ok(
        &mut system,
        "trust.review_allow",
        yes("yes-1", lease, &make),
    );
    home.config(
        "rules.toml",
        "version = 1\npolicy_version = \"1.0.1\"\n[[command]]\nid = \"no-folders\"\ndecision = \"deny\"\nprefix = [\"mkdir\"]\nreason = \"κανένας φάκελος\"\nmatch = [\"mkdir a\"]\nnot_match = [\"ls\"]\n",
    );
    let late = start("run-1", lease, &make, &given["approval_id"]);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", late),
        "ERR_DENIED"
    );
    assert!(!root.join("a").exists());
}
