//! What a yes of a review is about: the program that really runs, and the switch as it was. The review here says yes to everything.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::machine::{ok, project, refused, shell, start_calm};
use common::review::{begun, hostile, start, switch};
use serde_json::json;
use std::path::Path;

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
