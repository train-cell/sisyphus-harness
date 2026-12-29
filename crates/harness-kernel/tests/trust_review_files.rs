//! What the yes of a review is bound to: every file of the project that the command starts, also when it names none of them.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::machine::{ok, project, refused, shell, start_calm};
use common::review::{RUN, begun, files, seen, start, yes};
use serde_json::{Value, json};

#[test]
fn the_yes_is_about_the_files_that_the_review_has_read() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    std::fs::write(root.join("φτιάξε.sh"), "mkdir a\n").unwrap();
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let make = shell("sh φτιάξε.sh");
    let mut wish = yes("yes-1", lease, &make);
    // Whoever names no file has read none.
    assert_eq!(
        refused(&mut system, "trust.review_allow", wish.clone()),
        "ERR_APPROVAL_DRIFT"
    );
    wish["files"] = files(&mut system, &make);
    std::fs::write(root.join("φτιάξε.sh"), "mkdir b\n").unwrap();
    assert_eq!(
        refused(&mut system, "trust.review_allow", wish.clone()),
        "ERR_APPROVAL_DRIFT"
    );
    wish["files"] = files(&mut system, &make);
    let given = ok(&mut system, "trust.review_allow", wish);
    // It changes once more after the yes.
    std::fs::write(root.join("φτιάξε.sh"), "mkdir c\n").unwrap();
    let late = start("run-1", lease, &make, &given["approval_id"]);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", late),
        "ERR_APPROVAL_DRIFT"
    );
    // A file that is too large to be read whole is one that nobody has read.
    let large = std::fs::File::create(root.join("large.sh")).unwrap();
    large.set_len((64 << 20) + 1).unwrap();
    for text in ["sh large.sh", "npx eslint large.sh"] {
        let run = shell(text);
        let mut wish = yes("yes-2", lease, &run);
        wish["files"] = files(&mut system, &run);
        assert_eq!(
            refused(&mut system, "trust.review_allow", wish),
            "ERR_APPROVAL_REQUIRED",
            "{text}"
        );
    }
    // About what is refused nothing is told. A question about anything but a command has no files.
    std::fs::write(root.join(".env"), "x\n").unwrap();
    let ask = |request: Value| json!({"run_id": RUN, "request": request, "files": true});
    let closed = ok(
        &mut system,
        "trust.check_permission",
        ask(shell("cat .env")),
    );
    assert_eq!(
        (&closed["verdict"], closed.get("files")),
        (&json!("deny"), None)
    );
    let read = json!({"permission": "fs_read", "tool_class": "read", "paths": ["notes.md"]});
    assert_eq!(
        ok(&mut system, "trust.check_permission", ask(read))["files"],
        json!([])
    );
}

/// Who keeps the files of a command before it runs has to know whether it can change them at all: the sandbox gives a command that only reads no
/// place to write, so what changes meanwhile is of somebody else.
#[test]
fn the_answer_says_whether_a_command_only_reads() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    std::fs::write(root.join("τοπικό.log"), "μία\n").unwrap();
    let (mut system, _) = begun(&home, &root, "accept_edits");
    let mut ask = |text: &str, files: bool| {
        let question = json!({"run_id": RUN, "request": shell(text), "files": files});
        ok(&mut system, "trust.check_permission", question)
    };
    for (text, only_reads) in [
        ("cat τοπικό.log", true),
        ("sleep 1; tail -n 1 τοπικό.log | sort", true),
        ("echo x > τοπικό.log", false),
        ("tail τοπικό.log; echo x > notes.md", false),
        ("rm τοπικό.log", false),
        ("sh missing.sh", false),
    ] {
        assert_eq!(ask(text, true)["only_reads"], json!(only_reads), "{text}");
    }
    // It belongs to the files: whoever asks for none, or about what is refused, hears nothing of it.
    assert_eq!(ask("cat τοπικό.log", false).get("only_reads"), None);
    assert_eq!(ask("cat .env", true).get("only_reads"), None);
}

/// The kernel says which files run, so a reader shows the text of these, whatever they are called.
#[test]
fn every_file_that_a_command_starts_is_bound() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    std::fs::create_dir(root.join("εργαλεία")).unwrap();
    let package =
        |own: &str| json!({"scripts": {"prebuild": "sh one.sh", "build": own}}).to_string();
    let texts = [
        ("package.json", package("tsc -p .")),
        ("one.sh", "sh εργαλεία/two.txt\n".to_owned()),
        ("εργαλεία/two.txt", "mkdir α\n".to_owned()),
        ("εργαλεία/three.py", "print('Σύνολο')\n".to_owned()),
        ("run.txt", "#!/bin/sh\nmkdir β\n".to_owned()),
        ("conf.json", "{}\n".to_owned()),
    ];
    for (name, text) in &texts {
        std::fs::write(root.join(name), text).unwrap();
    }
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    for (number, (text, names, other)) in [
        (
            "npm run build",
            vec!["one.sh", "package.json", "εργαλεία/two.txt"],
            None,
        ),
        (
            "cd εργαλεία && python3 three.py",
            vec!["εργαλεία/three.py"],
            None,
        ),
        ("./run.txt", vec!["run.txt"], None),
        (
            "npx tsc -p conf.json && sh one.sh",
            vec!["one.sh", "εργαλεία/two.txt"],
            Some("conf.json"),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let run = shell(text);
        let all = seen(&mut system, &run);
        let named = |runs: bool| -> Vec<&str> {
            all.iter()
                .filter(|file| file["runs"] == json!(runs))
                .map(|file| file["name"].as_str().unwrap())
                .collect()
        };
        assert_eq!(named(true), names, "{text}");
        assert_eq!(named(false), Vec::from_iter(other), "{text}");
        let bound = files(&mut system, &run).as_array().unwrap().clone();
        // Whoever leaves one of them out has not read what runs.
        for left_out in 0..bound.len() {
            let mut wish = yes(&format!("yes-{number}-{left_out}"), lease, &run);
            let mut some = bound.clone();
            some.remove(left_out);
            wish["files"] = json!(some);
            assert_eq!(
                refused(&mut system, "trust.review_allow", wish),
                "ERR_APPROVAL_DRIFT",
                "{text}"
            );
        }
        let mut wish = yes(&format!("yes-{number}"), lease, &run);
        wish["files"] = json!(bound);
        let given = ok(&mut system, "trust.review_allow", wish);
        // Each of them can change after the yes, and then it is another command.
        for (at, name) in names.iter().enumerate() {
            let before = std::fs::read_to_string(root.join(name)).unwrap();
            std::fs::write(root.join(name), format!("{before}\n")).unwrap();
            let late = start(
                &format!("run-{number}-{at}"),
                lease,
                &run,
                &given["approval_id"],
            );
            assert_eq!(
                refused(&mut system, "trust.run_sandboxed", late),
                "ERR_APPROVAL_DRIFT",
                "{text}: {name}"
            );
            std::fs::write(root.join(name), before).unwrap();
        }
    }
    // The scripts are other ones after a yes, and what they do now is for a person.
    let run = shell("npm run build");
    let mut wish = yes("yes-last", lease, &run);
    wish["files"] = files(&mut system, &run);
    std::fs::write(root.join("package.json"), package("npm publish")).unwrap();
    assert_eq!(
        refused(&mut system, "trust.review_allow", wish),
        "ERR_APPROVAL_REQUIRED"
    );
}
