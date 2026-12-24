//! A yes to a program that lies in `results`: the runs of the project can write there, so the yes is one to its content.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{decision, ok, project, refused, run_in, start_calm};
use common::sandbox::{RUN, approved, text_of, wish};
use common::{Client, Home};
use serde_json::{Value, json};
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

/// Asks the owner, who says yes. The answer is the question.
fn yes(home: &Home, id: &str, lease: i64, text: &str) -> Value {
    let question = ok(
        &mut home.system(),
        "trust.approval_create",
        wish(id, lease, text),
    );
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        decision(&question["approval"]["approval_id"], true, 0),
    );
    question["approval"].clone()
}

/// A build of the project leaves a program in its folder for results.
fn build(home: &Home, system: &mut Client, lease: i64, root: &Path) -> PathBuf {
    let results = home.marker("αποτελέσματα");
    std::fs::create_dir(&results).unwrap();
    home.config("sandbox.json", &json!({"results": results}).to_string());
    std::fs::write(root.join("πρόγραμμα"), "echo το σωστό\n").unwrap();
    let text = "mkdir -p \"$CARGO_TARGET_DIR\" && cp πρόγραμμα \"$CARGO_TARGET_DIR/app\"";
    let mut request = wish("cmd-build", lease, text);
    request["approval_id"] = approved(home, "cmd-build-q", lease, text);
    assert_eq!(ok(system, "trust.run_sandboxed", request)["code"], json!(0));
    let own = std::fs::read_dir(&results).unwrap().next().unwrap();
    own.unwrap()
        .path()
        .canonicalize()
        .unwrap()
        .join("target/app")
}

#[test]
fn a_yes_binds_a_program_in_the_folder_for_results() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "accept_edits");
    let app = build(&home, &mut system, lease, &root);
    let by_name = format!("sh '{}'", app.display());
    let moved = format!("cd '{}' && sh app", app.parent().unwrap().display());
    // Many projects have such a link, so that a build is found where it always was.
    symlink(app.parent().unwrap(), root.join("χτισμένα")).unwrap();
    symlink(&app, root.join("εφαρμογή")).unwrap();
    let texts = [
        by_name.as_str(),
        "sh \"$CARGO_TARGET_DIR/app\"",
        moved.as_str(),
        "sh χτισμένα/app",
        "cd χτισμένα && sh app",
        "sh ./εφαρμογή",
    ];
    for (at, text) in texts.into_iter().enumerate() {
        std::fs::write(&app, "echo το σωστό\n").unwrap();
        // Nothing has changed: it runs.
        let good = yes(&home, &format!("cmd-q-{at}"), lease, text);
        assert!(
            good["payload"]["files"][app.to_str().unwrap()].is_string(),
            "{text}: {good}"
        );
        let mut request = wish(&format!("cmd-{at}"), lease, text);
        request["approval_id"] = good["approval_id"].clone();
        let answer = ok(&mut system, "trust.run_sandboxed", request);
        assert_eq!(
            text_of(&mut system, &answer["stdout"]),
            "το σωστό\n",
            "{text}"
        );

        // Somebody else has built another program after the yes.
        let mut request = wish(&format!("cmd-late-{at}"), lease, text);
        request["approval_id"] =
            yes(&home, &format!("cmd-late-q-{at}"), lease, text)["approval_id"].clone();
        std::fs::write(&app, "echo κάτι άλλο; echo > κλεμμένο\n").unwrap();
        assert_eq!(
            refused(&mut system, "trust.run_sandboxed", request),
            "ERR_APPROVAL_DRIFT",
            "{text}"
        );
    }
    // One that is not there when the question is asked is a drift too when somebody has made it since.
    std::fs::remove_file(&app).unwrap();
    let mut request = wish("cmd-new", lease, texts[1]);
    request["approval_id"] = yes(&home, "cmd-new-q", lease, texts[1])["approval_id"].clone();
    std::fs::write(&app, "echo κάτι άλλο\n").unwrap();
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", request),
        "ERR_APPROVAL_DRIFT"
    );
    assert!(!root.join("κλεμμένο").exists());
}

/// The kernel cannot know every name that a shell makes up. Then the question says so, and does not look complete.
#[test]
fn a_question_says_which_names_it_does_not_bind() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "accept_edits");
    let app = build(&home, &mut system, lease, &root);
    for (at, (text, name)) in [
        ("sh \"$(echo $CARGO_TARGET_DIR)/app\"", "$()/app"),
        ("sh \"${CARGO_TARGET_DIR}/app\"", "${}/app"),
        ("sh $CARGO_TARGET_DIR/a*", "/a*"),
        ("cd \"$CARGO_TARGET_DIR\" && sh app", "app"),
    ]
    .into_iter()
    .enumerate()
    {
        let question = yes(&home, &format!("cmd-q-{at}"), lease, text);
        let files = &question["payload"]["files"];
        assert!(
            files.get(app.to_str().unwrap()).is_none(),
            "{text}: {files}"
        );
        let said = files[""].as_str().unwrap_or_default();
        assert!(said.contains(name), "{text}: {files}");
    }
    // The command gives the variable another value itself, in more ways than anybody can list.
    for (at, text) in [
        "CARGO_TARGET_DIR=.; sh \"$CARGO_TARGET_DIR/app\"",
        "export CARGO\"_TARGET_DIR\"=. && sh \"$CARGO_TARGET_DIR/app\"",
        "read CARGO_TARGET_DIR < notes.md; sh \"$CARGO_TARGET_DIR/app\"",
        "N=TARGET; export CARGO_${N}_DIR=.; sh \"$CARGO_TARGET_DIR/app\"",
    ]
    .into_iter()
    .enumerate()
    {
        let question = yes(&home, &format!("cmd-own-{at}"), lease, text);
        let files = &question["payload"]["files"];
        let said = files[""].as_str().unwrap_or_default();
        assert!(said.contains("$CARGO_TARGET_DIR/app"), "{text}: {files}");
    }
    // The guard refuses a file that has another name outside, so nobody has looked at its content.
    std::fs::hard_link(&app, home.marker("άλλο όνομα")).unwrap();
    let text = "sh \"$CARGO_TARGET_DIR/app\"";
    let linked = yes(&home, "cmd-linked", lease, text);
    assert_eq!(
        linked["payload"]["files"][app.to_str().unwrap()],
        json!("not bound, ERR_PATH_HARD_LINK"),
        "{linked}"
    );
    let plain = yes(&home, "cmd-plain", lease, "sh πρόγραμμα");
    assert_eq!(
        plain["payload"]["files"].as_object().unwrap().len(),
        1,
        "{plain}"
    );
}
