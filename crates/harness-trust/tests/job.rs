//! A run of a scheduled job does at most what the row of the job names. The contract, the mode and the rules stay what they are, so a row can only
//! take something away.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_protocol::contracts_generated::organ_generated::PermissionGrant;
use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Engine, Request, RunRights};
use harness_trust::rules::{RuleSet, Verdict};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;

struct Place {
    _folder: tempfile::TempDir,
    root: PathBuf,
}

fn place() -> Place {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().canonicalize().unwrap().join("έργο");
    for name in ["src", "docs/part"] {
        fs::create_dir_all(root.join(name)).unwrap();
    }
    for name in ["src/a.rs", "docs/a.md", "docs/part/b.md"] {
        fs::write(root.join(name), "text\n").unwrap();
    }
    Place {
        _folder: folder,
        root,
    }
}

impl Place {
    fn engine(&self, mode: RunMode, scope: &[&str]) -> Engine {
        let classes = json!([
            "read", "search", "edit", "write", "shell", "memory", "network"
        ]);
        let rights = RunRights {
            mode,
            tool_classes: serde_json::from_value(classes).unwrap(),
            editable_scope: scope.iter().map(|name| (*name).to_owned()).collect(),
            organ: None,
        };
        let guard = PathGuard::new(&self.root).unwrap();
        Engine::new(guard, vec![RuleSet::built_in().clone()], rights).unwrap()
    }
}

/// The permissions of a row, as pairs of a name and its scopes.
fn grants(rows: &[(&str, &[&str])]) -> Vec<PermissionGrant> {
    let row = |(permission, scopes): &(&str, &[&str])| json!({"permission": permission, "scopes": scopes});
    serde_json::from_value(rows.iter().map(row).collect()).unwrap()
}

fn verdict(engine: &Engine, request: Value) -> (Verdict, String) {
    let decision = engine.check(&Request::parse(&request).unwrap());
    (decision.verdict, decision.rule_id)
}

fn file(permission: &str, path: &str) -> Value {
    let class = if permission == "fs_read" {
        "read"
    } else {
        "write"
    };
    json!({"permission": permission, "tool_class": class, "paths": [path]})
}

fn shell(line: &str) -> Value {
    json!({"permission": "process_exec", "tool_class": "shell", "command": {"shell": line}})
}

fn refused() -> (Verdict, String) {
    (Verdict::Deny, "core:job".to_owned())
}

#[test]
fn a_row_takes_away_every_permission_and_every_place_that_it_does_not_name() {
    let place = place();
    let free = place.engine(RunMode::Worktree, &["."]);
    let row = grants(&[
        ("fs_read", &["docs", "src"]),
        ("fs_write", &["docs/part"]),
        ("process_exec", &["ls"]),
    ]);
    let held = free.clone().for_job(row);
    for allowed in [
        file("fs_read", "src/a.rs"),
        file("fs_write", "docs/part/b.md"),
        shell("ls docs"),
    ] {
        assert_eq!(verdict(&free, allowed.clone()).0, Verdict::Allow);
        assert_eq!(
            verdict(&held, allowed.clone()).0,
            Verdict::Allow,
            "{allowed}"
        );
    }
    let memory = json!({"permission": "memory_read", "tool_class": "memory"});
    for taken in [
        file("fs_write", "docs/a.md"),
        shell("cat docs/a.md"),
        shell("ls docs && cat docs/a.md"),
        memory,
    ] {
        assert_eq!(verdict(&free, taken.clone()).0, Verdict::Allow, "{taken}");
        assert_eq!(verdict(&held, taken.clone()), refused(), "{taken}");
    }
    // What a person would be asked about without the row is no question with it.
    let network =
        json!({"permission": "network_connect", "tool_class": "network", "target": "example.com"});
    assert_eq!(verdict(&free, network.clone()).0, Verdict::Ask);
    assert_eq!(verdict(&held, network), refused());
}

#[test]
fn a_row_without_a_permission_leaves_nothing() {
    let place = place();
    let held = place.engine(RunMode::Worktree, &["."]).for_job(Vec::new());
    for request in [
        file("fs_read", "docs/a.md"),
        file("fs_write", "docs/a.md"),
        shell("ls"),
        json!({"permission": "memory_read", "tool_class": "memory"}),
    ] {
        assert_eq!(verdict(&held, request.clone()), refused(), "{request}");
    }
}

/// A line that only makes a file names no program, and it is a command all the same. A name of a target is that target and no other one.
#[test]
fn a_command_needs_its_permission_and_a_target_its_name() {
    let place = place();
    let free = place.engine(RunMode::Worktree, &["."]);
    let makes = shell("> docs/new.md");
    assert_eq!(verdict(&free, makes.clone()).0, Verdict::Allow);
    let writes = free.clone().for_job(grants(&[("fs_write", &["."])]));
    assert_eq!(verdict(&writes, makes), refused());
    let network = |host: &str| json!({"permission": "network_connect", "tool_class": "network", "target": host});
    let reaches = free.for_job(grants(&[("network_connect", &["example.org"])]));
    assert_eq!(
        verdict(&reaches, network("example.org:443")).0,
        Verdict::Ask
    );
    assert_eq!(verdict(&reaches, network("example.com")), refused());
}

/// The row knows a program by the word that starts it. A file with that name at another place is another program, and so is one that starts it.
#[test]
fn a_program_is_the_word_that_the_row_has_and_no_path_to_it() {
    let place = place();
    let free = place.engine(RunMode::Worktree, &["."]);
    let row = grants(&[("fs_read", &["."]), ("process_exec", &["ls"])]);
    let held = free.for_job(row);
    assert_eq!(verdict(&held, shell("ls docs")).0, Verdict::Allow);
    for line in [
        "/bin/ls docs",
        "./ls docs",
        "docs/ls",
        "xls docs",
        "env ls docs",
        "command ls docs",
        "sh -c 'ls docs'",
        "ls docs | xargs ls",
        "ls $(cat docs/a.md)",
        "alias ls=cat; ls docs/a.md",
    ] {
        assert_eq!(verdict(&held, shell(line)).0, Verdict::Deny, "{line}");
    }
    // A command that names its program and not a line of a shell is held to the same word.
    let direct = |program: &str| json!({"permission": "process_exec", "tool_class": "shell", "command": {"argv": [program, "docs"]}});
    assert_eq!(verdict(&held, direct("ls")).0, Verdict::Allow);
    assert_eq!(verdict(&held, direct("/bin/ls")), refused());
}

/// A star and a dot are the widest row, and they give nothing that the contract, the mode or a rule does not give.
#[test]
fn the_widest_row_gives_no_more_than_the_run_has_without_a_job() {
    let place = place();
    let row = || {
        grants(&[
            ("fs_read", &["."]),
            ("fs_write", &["."]),
            ("process_exec", &["*"]),
            ("memory_read", &["*"]),
            ("network_connect", &["*"]),
        ])
    };
    for (mode, scope) in [
        (RunMode::Plan, &[][..]),
        (RunMode::Ask, &["docs"][..]),
        (RunMode::Worktree, &["docs"][..]),
    ] {
        let free = place.engine(mode, scope);
        let held = free.clone().for_job(row());
        for request in [
            file("fs_read", "src/a.rs"),
            file("fs_write", "docs/a.md"),
            file("fs_write", "src/a.rs"),
            file("fs_write", ".git/config"),
            shell("ls"),
            shell("rm -rf docs"),
            shell("echo a > src/a.rs"),
            shell("curl --version"),
            json!({"permission": "memory_read", "tool_class": "memory"}),
            json!({"permission": "network_connect", "tool_class": "network", "target": "example.com"}),
            json!({"permission": "network_connect", "tool_class": "network", "target": "no host"}),
        ] {
            assert_eq!(
                verdict(&held, request.clone()),
                verdict(&free, request.clone()),
                "{mode:?} {request}"
            );
        }
    }
}

/// A command can write without a name that anybody reads, so the sandbox has the row too. Of two places the smaller one is left.
#[test]
fn the_sandbox_of_a_command_opens_only_the_places_of_the_row() {
    let place = place();
    let free = place.engine(RunMode::Worktree, &["docs"]);
    let row = [
        ("fs_read", &["docs"][..]),
        ("fs_write", &["docs/part", "src"][..]),
        ("process_exec", &["*"][..]),
    ];
    let held = free.clone().for_job(grants(&row));
    let request = Request::parse(&shell("cargo test")).unwrap();
    let spec = |engine: &Engine| {
        engine
            .sandbox_spec(&request, engine.check(&request))
            .unwrap()
    };
    assert_eq!(spec(&free).writable, [place.root.join("docs")]);
    assert_eq!(spec(&free).project, std::slice::from_ref(&place.root));
    assert_eq!(spec(&held).writable, [place.root.join("docs/part")]);
    assert_eq!(spec(&held).project, [place.root.join("docs")]);
    // Two rows, when a job were ever below another one: both hold.
    let row = [
        ("fs_read", &["docs/part"][..]),
        ("process_exec", &["*"][..]),
    ];
    let twice = held.for_job(grants(&row));
    assert_eq!(spec(&twice).project, [place.root.join("docs/part")]);
    assert!(spec(&twice).writable.is_empty());
}
