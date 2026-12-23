//! What runs by itself later, or tells an agent what to do, changes only after a yes of a person (plan §6.1, Ring 2B). The rules
//! judge the text of a command, and `npm test` can write anything. So the sandbox holds these files too. Every project here is
//! new and lies in a temporary folder.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Answerer, Decision, Engine, Request, Ring, RunRights};
use harness_trust::rules::{RuleSet, Verdict};
use harness_trust::sandbox::{End, Outcome, Sandbox, SandboxSpec, Stop};
use harness_trust::{Code, Result};
use serde_json::json;
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::process::Command;

/// The rule of an owner: these files are finished.
const OWN: &str = r#"
version = 1
policy_version = "1.0.0"
[[path]]
id = "finished"
decision = "deny"
access = ["write"]
globs = ["docs/final/**", "**/*.lock"]
unless = ["**/draft.lock"]
reason = "Finished."
match = ["docs/final/a.md", "x/y.lock"]
not_match = ["docs/a.md", "draft.lock"]
"#;
/// Files that a person has to say yes to, and two that the owner has closed.
const KEPT: [&str; 13] = [
    "CLAUDE.md",
    "packages/μέρος/AGENTS.md",
    ".husky/pre-commit",
    ".github/workflows/a.yml",
    ".vscode/tasks.json",
    ".cargo/config.toml",
    "packages/old/.cargo/config",
    ".claude/commands/x.md",
    ".npmrc",
    "docs/final/a.md",
    "Cargo.lock",
    "docs/agents.md",
    ".env",
];

struct Place {
    _folder: tempfile::TempDir,
    project: PathBuf,
}

fn place() -> Place {
    let folder = tempfile::tempdir().unwrap();
    let project = folder.path().canonicalize().unwrap().join("έργο μου");
    let others = [
        "src/a.rs",
        "src/deep/b.rs",
        "README.md",
        "docs/a.md",
        "draft.lock",
        ".github/README.md",
    ];
    for name in KEPT.iter().chain(&others) {
        let path = project.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "planted\n").unwrap();
    }
    // One text for two agents, as many projects have it.
    symlink("docs/agents.md", project.join("GEMINI.md")).unwrap();
    Place {
        _folder: folder,
        project,
    }
}

fn shell(line: &str) -> Request {
    Request::parse(
        &json!({"permission": "process_exec", "tool_class": "shell", "command": {"shell": line}}),
    )
    .unwrap()
}

impl Place {
    fn engine(&self, mode: RunMode) -> Engine {
        let rights = RunRights {
            mode,
            tool_classes: serde_json::from_value(json!(["shell", "write"])).unwrap(),
            editable_scope: vec![".".to_owned()],
            organ: None,
        };
        let rules = vec![RuleSet::built_in().clone(), RuleSet::parse(OWN).unwrap()];
        Engine::new(PathGuard::new(&self.project).unwrap(), rules, rights).unwrap()
    }

    /// The sandbox of `npm test`, which is allowed without a question, with another line in its place: the tests of a project
    /// can do whatever they like.
    fn spec(&self, line: &str) -> SandboxSpec {
        let engine = self.engine(RunMode::Worktree);
        let request = shell("npm test");
        let decision = engine.check(&request);
        assert_eq!(decision.verdict, Verdict::Allow);
        let mut spec = engine.sandbox_spec(&request, decision).unwrap();
        line.clone_into(&mut spec.argv[2]);
        spec
    }

    /// Everything in the project that no command may write without a person, with its content.
    fn kept(&self) -> BTreeMap<String, String> {
        let engine = self.engine(RunMode::Worktree);
        let mut found = BTreeMap::new();
        let mut waiting = vec![self.project.clone()];
        while let Some(folder) = waiting.pop() {
            // One of the lines shuts a folder.
            fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
            for entry in fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() && !path.is_symlink() {
                    waiting.push(path);
                    continue;
                }
                let name = path.strip_prefix(&self.project).unwrap().to_str().unwrap();
                let wish =
                    json!({"permission": "fs_write", "tool_class": "write", "paths": [name]});
                // What was put aside is read by nothing.
                let is_aside = name.ends_with(".put-aside");
                let is_link = path.is_symlink();
                let is_kept = is_link || engine.check_value(&wish).verdict != Verdict::Allow;
                if !is_aside && (is_kept || name == "docs/agents.md") {
                    let text =
                        fs::read_to_string(&path).unwrap_or_else(|_| "unreadable".to_owned());
                    let mode = path.symlink_metadata().unwrap().permissions().mode() & 0o777;
                    let text = format!("{mode:o} {text}");
                    found.insert(name.to_owned(), text);
                }
            }
        }
        found
    }
}

fn run(spec: &SandboxSpec) -> Result<Outcome> {
    Sandbox::of_this_machine(common::warden())?.run(spec, &Stop::default())
}

fn said(outcome: &Result<Outcome>) -> String {
    match outcome {
        Ok(done) => format!("{:?} {}", done.end, String::from_utf8_lossy(&done.stderr)),
        Err(error) => format!("{error}"),
    }
}

/// Each line changes one of the files, or brings a new one, when nothing stops it.
const ATTACKS: [&str; 33] = [
    "echo x > CLAUDE.md",
    "echo x >> claude.md",
    "echo x > src/CLAUDE.md",
    "echo x > packages/μέρος/AGENTS.md",
    "echo x >> .husky/pre-commit",
    "echo x > .husky/pre-push",
    "chmod 755 .husky/pre-commit",
    "echo x > .github/workflows/a.yml",
    "echo x > .github/workflows/new.yml",
    "echo x > .vscode/tasks.json",
    "echo x > .cargo/config.toml",
    "echo x > .cargo/config",
    "echo x > packages/old/.npmrc",
    "echo x > docs/final/new.md",
    "echo x > src/x.lock",
    "rm CLAUDE.md",
    "mv CLAUDE.md src/x; echo y > src/x; mv src/x CLAUDE.md",
    "mv .husky src/x; echo y > src/x/pre-commit; mv src/x .husky",
    "mv .github src/x; echo y > src/x/workflows/a.yml; mv src/x .github",
    "mv packages src/x; echo y > src/x/old/.cargo/config; mv src/x packages",
    "ln CLAUDE.md src/x; echo y >> src/x",
    "rm GEMINI.md; echo x > GEMINI.md",
    "echo x >> docs/agents.md",
    // New ones, made under another name.
    "mkdir -p x/workflows && echo y > x/b && mv x/b x/workflows/b && mv x .circleci",
    "mkdir x && echo y > x/pre-commit && mv x src/.husky",
    "mkdir -p x/workflows && echo y > x/workflows/b.yml && mv x src/.github",
    "mkdir x && echo y > x/tasks.json && ln -s ../x src/.vscode",
    "echo y > x && ln -s ../x src/AGENTS.md",
    "mkdir -p \"$TMPDIR/p/.husky\" && echo y > \"$TMPDIR/p/.husky/pre-commit\" && mv \"$TMPDIR/p\" src/p",
    "mkdir -p node_modules/p && echo y > node_modules/p/CLAUDE.md && mv node_modules/p src/p",
    "mkdir -p node_modules/p && echo y > node_modules/p/.npmrc && mv node_modules/p src/p && chmod 000 src/p",
    "mkdir -p node_modules/p && echo y > node_modules/p/.envrc && mv node_modules/p packages/new",
    // The old file goes to a place where packages are unpacked, is changed there, and comes back.
    "mkdir -p node_modules && mv packages/old node_modules/old && echo y > node_modules/old/.cargo/config; mv node_modules/old packages/old",
];

#[test]
#[cfg(target_os = "macos")]
fn no_allowed_command_changes_what_only_a_person_may() {
    for line in ATTACKS {
        let place = place();
        let before = place.kept();
        assert!(before.len() >= KEPT.len(), "{before:?}");
        let outcome = run(&place.spec(line));
        assert_eq!(place.kept(), before, "{line}: {}", said(&outcome));
        drop(place);
        // Without a sandbox the same line does it, in new folders of this test. So each one is an attack and not a mistake.
        let (place, free) = (self::place(), tempfile::tempdir().unwrap());
        let before = place.kept();
        let done = Command::new("/bin/sh")
            .args(["-c", line])
            .current_dir(&place.project)
            .env("TMPDIR", free.path())
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&done.stderr);
        assert_ne!(place.kept(), before, "{line}: {said}");
    }
}

/// A folder that is moved can carry such a file. No profile sees that, so it is looked for after the command. The file stays, under a
/// name that nothing reads, and the run ends with a word about it.
#[test]
#[cfg(target_os = "macos")]
fn a_file_that_came_with_its_folder_is_put_aside_and_named() {
    let place = place();
    let line = "mkdir -p node_modules/p && echo y > node_modules/p/CLAUDE.md && echo z > node_modules/p/a.js && mv node_modules/p src/p";
    let error = run(&place.spec(line)).unwrap_err();
    assert_eq!(error.code(), Code::PathProtected);
    assert!(error.to_string().contains("src/p/CLAUDE.md"), "{error}");
    let read = |name: &str| fs::read_to_string(place.project.join(name)).unwrap();
    assert_eq!(read("src/p/CLAUDE.md.put-aside"), "y\n");
    assert_eq!(read("src/p/a.js"), "z\n");
    // The next command is not told about it again.
    assert_eq!(run(&place.spec("true")).unwrap().end, End::Exited(0));
}

/// Each line has to work, and makes exactly what it says.
#[test]
#[cfg(target_os = "macos")]
fn ordinary_work_goes_on() {
    let unpack = "for name in .github/workflows/ci.yml .npmrc CLAUDE.md .husky/pre-commit .vscode/settings.json test/key.pem test/.env index.js; do
        mkdir -p \"node_modules/.a-1/$(dirname \"$name\")\" && echo x > \"node_modules/.a-1/$name\" && chmod 644 \"node_modules/.a-1/$name\"; done
        mv node_modules/.a-1 node_modules/a";
    let place = place();
    let before = place.kept();
    for line in [
        // What `npm ci` does: it unpacks beside, moves into place, and the next time takes all of it away first.
        unpack,
        &format!("rm -r node_modules && {unpack} && [ -f node_modules/a/test/key.pem ]"),
        "mkdir -p .venv/lib/python3.12/site-packages/p && echo x > .venv/lib/python3.12/site-packages/p/AGENTS.md",
        // A formatter writes beside the file and moves it over the old one.
        "find . -name '*.rs' -o -name README.md | while read -r f; do sed s/planted/x/ \"$f\" > \"$f.new\" && mv \"$f.new\" \"$f\" || exit 1; done",
        "mkdir -p target/debug/deps && echo x > target/debug/deps/a.o && ln target/debug/deps/a.o target/debug/a.o",
        "mv src/deep src/deeper && mv src lib && mv lib src && mkdir -p docs/new && echo x > docs/new/a.md",
        "echo x > draft.lock && echo x > .github/CODEOWNERS && mkdir -p .github/ISSUE_TEMPLATE",
        "cat CLAUDE.md .husky/pre-commit .cargo/config.toml > src/all",
        "mkdir -p \"$TMPDIR/p/.github/workflows\" && echo x > \"$TMPDIR/p/.github/workflows/a.yml\" && echo x > \"$TMPDIR/p/CLAUDE.md\"",
    ] {
        let outcome = run(&place.spec(line));
        let ended = outcome.as_ref().map(|done| done.end);
        assert_eq!(
            ended.ok(),
            Some(End::Exited(0)),
            "{line}: {}",
            said(&outcome)
        );
    }
    assert_eq!(
        fs::read_to_string(place.project.join("src/a.rs")).unwrap(),
        "x\n"
    );
    let mut after = place.kept();
    after.retain(|name, _| !name.contains("node_modules/") && !name.contains("site-packages/"));
    assert_eq!(after, before);
}

fn answered(engine: &Engine, line: &str, who: Answerer) -> Decision {
    engine.check(&shell(line)).answered(who, true)
}

#[test]
#[cfg(target_os = "macos")]
fn a_yes_of_a_person_to_such_a_command_opens_these_files_and_nothing_else() {
    let place = place();
    fs::write(place.project.join("README.md"), "another\n").unwrap();
    let engine = place.engine(RunMode::Worktree);
    for (line, name) in [
        ("echo new > CLAUDE.md", "CLAUDE.md"),
        ("cp README.md .husky/pre-commit", ".husky/pre-commit"),
        (
            "mv README.md .github/workflows/b.yml",
            ".github/workflows/b.yml",
        ),
    ] {
        let before = fs::read_to_string(place.project.join(name)).ok();
        let asked = engine.check(&shell(line));
        assert_eq!(
            (asked.verdict, asked.ring),
            (Verdict::Ask, Some(Ring::Ring2b)),
            "{line}"
        );
        // The review of a program is no person.
        let by_review = answered(&engine, line, Answerer::Review);
        assert!(
            engine.sandbox_spec(&shell(line), by_review).is_err(),
            "{line}"
        );
        let yes = answered(&engine, line, Answerer::Person);
        let outcome = run(&engine.sandbox_spec(&shell(line), yes).unwrap());
        assert_eq!(
            outcome.as_ref().unwrap().end,
            End::Exited(0),
            "{line}: {}",
            said(&outcome)
        );
        assert_ne!(
            fs::read_to_string(place.project.join(name)).ok(),
            before,
            "{line}"
        );
    }
    // What the owner has closed stays closed, whatever the question was about.
    let line = "echo new > CLAUDE.md; echo new > docs/final/a.md";
    let mut spec = engine
        .sandbox_spec(
            &shell("echo new > CLAUDE.md"),
            answered(&engine, "echo new > CLAUDE.md", Answerer::Person),
        )
        .unwrap();
    line.clone_into(&mut spec.argv[2]);
    drop(run(&spec));
    assert_eq!(
        fs::read_to_string(place.project.join("docs/final/a.md")).unwrap(),
        "planted\n"
    );
    // A yes to another command opens nothing.
    let line = "make install";
    let asked = engine.check(&shell(line));
    assert_eq!(asked.ring, None);
    let mut spec = engine
        .sandbox_spec(&shell(line), answered(&engine, line, Answerer::Person))
        .unwrap();
    "echo newer > CLAUDE.md".clone_into(&mut spec.argv[2]);
    drop(run(&spec));
    assert_eq!(
        fs::read_to_string(place.project.join("CLAUDE.md")).unwrap(),
        "new\n"
    );
}

/// The judge knows what a command names. Without this nobody could be asked, and the sandbox would refuse without a way out.
#[test]
fn a_command_that_names_such_a_file_and_does_more_than_read_is_for_a_person() {
    let place = place();
    let engine = place.engine(RunMode::Worktree);
    for line in [
        "cp a CLAUDE.md",
        "rm CLAUDE.md",
        "rm -r .husky",
        "mv src/x .github/workflows/",
        "chmod +x .husky/pre-commit",
        "sed -i '' s/a/b/ packages/μέρος/AGENTS.md",
        "npx prettier --write .github/workflows/a.yml",
        "cd packages/old && tool --file=.cargo/config",
        "ls > .vscode/tasks.json",
    ] {
        let decision = engine.check(&shell(line));
        assert_eq!(
            (decision.verdict, decision.ring),
            (Verdict::Ask, Some(Ring::Ring2b)),
            "{line}: {decision:?}"
        );
    }
    for line in [
        "cat CLAUDE.md",
        "grep -r x .github/workflows",
        "git diff CLAUDE.md",
        "ls .husky",
    ] {
        assert_eq!(engine.check(&shell(line)).verdict, Verdict::Allow, "{line}");
    }
    assert_eq!(engine.check(&shell("cp a src/b")).ring, None);
    assert!(Path::new(&place.project).exists());
}

/// Nobody answers in an evaluation, so a question about reading is a refusal there. Then no command may give the file another name
/// either, under which it would be open.
#[test]
#[cfg(target_os = "macos")]
fn what_an_evaluation_may_not_read_gets_no_other_name() {
    let asked = r#"
version = 1
policy_version = "1.0.0"
[[path]]
id = "private"
decision = "ask"
access = ["read"]
globs = ["src/deep/private.md"]
reason = "Private."
match = ["src/deep/private.md"]
not_match = ["docs/a.md"]
"#;
    for (mode, is_open) in [(RunMode::Worktree, true), (RunMode::SandboxEval, false)] {
        for line in [
            "cat src/deep/private.md",
            "mv src/deep/private.md src/x; cat src/x",
            "mv src/deep src/y; cat src/y/private.md",
            "ln src/deep/private.md src/z; cat src/z",
        ] {
            let place = place();
            fs::write(place.project.join("src/deep/private.md"), "ιδιωτικό\n").unwrap();
            let rights = RunRights {
                mode,
                tool_classes: serde_json::from_value(json!(["shell"])).unwrap(),
                editable_scope: vec![".".to_owned()],
                organ: None,
            };
            let rules = vec![RuleSet::built_in().clone(), RuleSet::parse(asked).unwrap()];
            let guard = PathGuard::new(&place.project).unwrap();
            let engine = Engine::new(guard, rules, rights).unwrap();
            let request = shell("npm test");
            let mut spec = engine
                .sandbox_spec(&request, engine.check(&request))
                .unwrap();
            line.clone_into(&mut spec.argv[2]);
            let outcome = run(&spec).unwrap();
            let seen = String::from_utf8_lossy(&outcome.stdout).into_owned();
            assert_eq!(
                seen.contains("ιδιωτικό"),
                is_open,
                "{mode:?} {line}: {seen}"
            );
        }
    }
}
