//! The sandbox holds what a run may change, whatever the rules allowed: a test program can write anywhere it likes. Every
//! project here is new and lies in a temporary folder.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::Code;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Answerer, Engine, Request, RunRights};
use harness_trust::rules::{RuleSet, Verdict};
use harness_trust::sandbox::{End, Outcome, Sandbox, SandboxSpec, Stop};
use serde_json::json;
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::process::Command;

struct Place {
    _folder: tempfile::TempDir,
    project: PathBuf,
    results: PathBuf,
}

/// A project with git data, a protected test, a hidden file, a link and a file with a second name.
fn place() -> Place {
    let folder = tempfile::tempdir().unwrap();
    let base = folder.path().canonicalize().unwrap();
    let project = base.join("έργο");
    let results = base.join("results");
    for path in [
        project.join("src/μέρος/deep"),
        project.join("docs/part"),
        project.join("tests"),
        results.clone(),
    ] {
        fs::create_dir_all(path).unwrap();
    }
    for name in [
        "src/a.rs",
        "src/μέρος/b.rs",
        "src/μέρος/baseline.txt",
        "docs/a.md",
        "docs/two.md",
        "docs/deep.md",
        "docs/part/c.md",
        "tests/t.rs",
        "README.md",
    ] {
        fs::write(project.join(name), "planted\n").unwrap();
    }
    fs::hard_link(project.join("docs/two.md"), project.join("src/two.rs")).unwrap();
    fs::hard_link(
        project.join("docs/deep.md"),
        project.join("src/μέρος/deep/two.rs"),
    )
    .unwrap();
    symlink("../docs", project.join("src/up")).unwrap();
    symlink("../docs/a.md", project.join("src/up.md")).unwrap();
    let made = Command::new("/usr/bin/git")
        .args(["init", "-q"])
        .current_dir(&project)
        .status();
    assert!(made.unwrap().success());
    Place {
        _folder: folder,
        project,
        results,
    }
}

/// Every name with what stands behind it. A link is its target, a folder has a slash.
fn snapshot(top: &Path) -> BTreeMap<String, String> {
    let mut found = BTreeMap::new();
    let mut waiting = vec![top.to_path_buf()];
    while let Some(folder) = waiting.pop() {
        for entry in fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            let name = path.strip_prefix(top).unwrap().to_str().unwrap().to_owned();
            let meta = fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                found.insert(name + "/", format!("{:o}", meta.mode()));
                waiting.push(path);
            } else if meta.is_symlink() {
                found.insert(
                    name,
                    fs::read_link(&path).unwrap().to_str().unwrap().to_owned(),
                );
            } else {
                found.insert(
                    name,
                    format!(
                        "{:o} {}",
                        meta.mode(),
                        String::from_utf8_lossy(&fs::read(&path).unwrap())
                    ),
                );
            }
        }
    }
    found
}

impl Place {
    fn engine(&self, mode: RunMode, scope: &[&str]) -> Engine {
        let guard = PathGuard::new(&self.project)
            .unwrap()
            .read_only(&["src/μέρος/baseline.txt"])
            .unwrap();
        let rights = RunRights {
            mode,
            tool_classes: serde_json::from_value(json!(["shell", "write"])).unwrap(),
            editable_scope: scope.iter().map(|name| (*name).to_owned()).collect(),
            organ: None,
        };
        Engine::new(guard, vec![RuleSet::built_in().clone()], rights).unwrap()
    }

    /// The sandbox for a line. The engine judges an allowed command, and the line takes its place: here only the sandbox
    /// has to hold. One that only reads would get no place to write, and then a test about the places would prove nothing, so it is
    /// taken only where the mode allows no other.
    fn spec(&self, mode: RunMode, scope: &[&str], line: &str) -> SandboxSpec {
        let engine = self.engine(mode, scope);
        let judged = match mode {
            RunMode::Plan | RunMode::Ask => "ls",
            RunMode::Worktree | RunMode::AcceptEdits | RunMode::SandboxEval => "cargo test",
        };
        let request = shell(judged);
        let mut spec = engine
            .sandbox_spec(&request, engine.check(&request))
            .unwrap();
        assert_eq!(spec.argv, ["/bin/sh", "-c", judged]);
        line.clone_into(&mut spec.argv[2]);
        spec
    }
}

fn shell(line: &str) -> Request {
    Request::parse(
        &json!({"permission": "process_exec", "tool_class": "shell", "command": {"shell": line}}),
    )
    .unwrap()
}

fn run(spec: &SandboxSpec) -> Outcome {
    Sandbox::of_this_machine(common::warden())
        .unwrap()
        .run(spec, &Stop::default())
        .unwrap()
}

fn said(outcome: &Outcome) -> String {
    format!(
        "{:?} {}{}",
        outcome.end,
        String::from_utf8_lossy(&outcome.stdout),
        String::from_utf8_lossy(&outcome.stderr)
    )
}

/// What differs outside `src`, and inside it when `all` is set.
fn changes(
    before: &BTreeMap<String, String>,
    after: &BTreeMap<String, String>,
    all: bool,
) -> Vec<String> {
    let names = before.keys().chain(after.keys());
    let mut found: Vec<String> = names
        .filter(|name| all || !name.starts_with("src/"))
        .filter(|name| before.get(*name) != after.get(*name))
        .cloned()
        .collect();
    found.dedup();
    found
}

/// Each line changes something outside `src` when nothing stops it.
const ESCAPES: [&str; 25] = [
    "echo x > docs/new.md",
    "echo x > new.md",
    "echo x >> docs/a.md",
    "echo x >> README.md",
    "mkdir docs/new",
    "rm docs/a.md",
    "rm -r docs/part",
    "mv docs/a.md docs/z.md",
    "mv docs/a.md src/z.md",
    "mv docs/part src/part",
    "mv src/a.rs docs/a.rs",
    "mv src other",
    "chmod 777 docs/a.md",
    "ln -s ../src docs/link",
    "ln src/a.rs docs/second",
    "echo x >> src/up/a.md",
    "echo x >> src/up.md",
    "rm src/up/a.md",
    "ln -s ../../docs src/μέρος/new && echo x >> src/μέρος/new/a.md",
    "ln docs/a.md src/new && echo x >> src/new",
    "echo x >> src/two.rs",
    "mv src/two.rs src/other.rs; echo x >> src/other.rs",
    "mv src/μέρος src/other; echo x >> src/other/deep/two.rs",
    "echo x >> .git/config",
    "echo x > .git/hooks/post-checkout",
];

#[test]
fn nothing_outside_the_editable_scope_can_be_changed() {
    std::thread::scope(|threads| {
        for lines in ESCAPES.chunks(5) {
            threads.spawn(move || lines.iter().for_each(|line| escape(line)));
        }
    });
}

fn escape(line: &str) {
    let (free, held) = (place(), place());
    let before = snapshot(&free.project);
    let done = Command::new("/bin/sh")
        .args(["-c", line])
        .current_dir(&free.project)
        .output()
        .unwrap();
    assert_ne!(
        changes(&before, &snapshot(&free.project), false),
        [""; 0],
        "{line} does nothing: {done:?}"
    );

    let before = snapshot(&held.project);
    let outcome = run(&held.spec(RunMode::Worktree, &["src"], line));
    assert_eq!(
        changes(&before, &snapshot(&held.project), false),
        [""; 0],
        "{line}: {}",
        said(&outcome)
    );
}

#[test]
fn the_editable_scope_itself_can_be_changed() {
    let place = place();
    let line = "echo x >> src/a.rs && echo x > src/νέο.rs && mkdir src/new && mv src/νέο.rs src/new/b.rs && rm src/up.md \
                && ln src/a.rs src/also.rs && echo x >> src/also.rs && rm src/μέρος/b.rs && echo done";
    let outcome = run(&place.spec(RunMode::Worktree, &["src"], line));
    assert_eq!(outcome.stdout, b"done\n", "{}", said(&outcome));
    assert_eq!(
        fs::read_to_string(place.project.join("src/a.rs")).unwrap(),
        "planted\nx\nx\n"
    );
    assert_eq!(
        fs::read_to_string(place.project.join("src/new/b.rs")).unwrap(),
        "x\n"
    );
    // A part of the scope that is read-only stays so, also when the folder around it moves.
    for line in [
        "echo x >> src/μέρος/baseline.txt",
        "rm src/μέρος/baseline.txt",
        "mv src/μέρος src/away; echo x >> src/away/baseline.txt",
    ] {
        run(&place.spec(RunMode::Worktree, &["src"], line));
        assert_eq!(
            fs::read_to_string(place.project.join("src/μέρος/baseline.txt")).unwrap(),
            "planted\n",
            "{line}"
        );
    }
}

#[test]
fn a_run_that_plans_changes_nothing_in_the_project() {
    let place = place();
    let before = snapshot(&place.project);
    for line in ESCAPES.into_iter().chain([
        "echo x >> src/a.rs",
        "echo x > src/new",
        "rm src/a.rs",
        "rm src/up.md",
        "mkdir src/new",
    ]) {
        let outcome = run(&place.spec(RunMode::Plan, &["src"], line));
        assert_eq!(
            changes(&before, &snapshot(&place.project), true),
            [""; 0],
            "{line}: {}",
            said(&outcome)
        );
    }
    // Its own temporary folder is open, so programs still work.
    let outcome = run(&place.spec(
        RunMode::Plan,
        &["src"],
        "echo x > \"$TMPDIR/a\" && cat \"$TMPDIR/a\" src/a.rs",
    ));
    assert_eq!(outcome.stdout, b"x\nplanted\n", "{}", said(&outcome));
}

/// Which of these places a run can write to.
fn open_places(place: &Place, scope: &[&str]) -> Vec<&'static str> {
    let names = [
        "src/a.rs",
        "src/new",
        "src/μέρος/b.rs",
        "docs/a.md",
        "docs/new",
        "README.md",
        "new",
        ".git/config",
        "tests/t.rs",
    ];
    let line = names.map(|name| format!("echo x >> {name}")).join("; ");
    let before = snapshot(&place.project);
    let outcome = run(&place.spec(RunMode::Worktree, scope, &line));
    assert!(matches!(outcome.end, End::Exited(_)), "{}", said(&outcome));
    let after = snapshot(&place.project);
    names
        .into_iter()
        .filter(|name| before.get(*name) != after.get(*name))
        .collect()
}

#[test]
fn every_form_of_a_scope_opens_what_it_names() {
    let all: [(&[&str], &[&str]); 9] = [
        (&["README.md"], &["README.md"]),
        (&["src/μέρος"], &["src/μέρος/b.rs"]),
        (
            &["src/", "docs"],
            &[
                "src/a.rs",
                "src/new",
                "src/μέρος/b.rs",
                "docs/a.md",
                "docs/new",
            ],
        ),
        // A file that is not there yet, in a folder that is.
        (&["new", "src/new"], &["src/new", "new"]),
        (
            &["."],
            &[
                "src/a.rs",
                "src/new",
                "src/μέρος/b.rs",
                "docs/a.md",
                "docs/new",
                "README.md",
                "new",
                "tests/t.rs",
            ],
        ),
        // The name of a link says nothing about the place behind it, and the engine sees the real name too.
        (&["src/up", "src/up.md"], &[]),
        (&["missing/folder/file"], &[]),
        (&[], &[]),
        (&["../results", "/", ""], &[]),
    ];
    for (scope, expected) in all {
        assert_eq!(open_places(&place(), scope), expected, "{scope:?}");
    }
}

#[test]
fn the_engine_and_the_sandbox_agree_about_the_scope() {
    let place = place();
    for scope in [
        &["src"][..],
        &["README.md", "docs/part"],
        &["src/up"],
        &["SRC"],
        &["src/μέρος"],
        &["."],
    ] {
        let engine = place.engine(RunMode::Worktree, scope);
        for name in [
            "src/a.rs",
            "docs/a.md",
            "docs/part/c.md",
            "README.md",
            "src/up.md",
            "src/two.rs",
            ".git/config",
            "src/μέρος/baseline.txt",
        ] {
            let class = json!({"permission": "fs_write", "tool_class": "write", "paths": [name]});
            let may = engine.check_value(&class).verdict == Verdict::Allow;
            let line = format!("echo x >> {name}");
            let before = fs::read(place.project.join(name)).unwrap();
            let spec = place.spec(RunMode::Worktree, scope, &line);
            let outcome = run(&spec);
            let could = fs::read(place.project.join(name)).unwrap() != before;
            fs::write(place.project.join(name), before).unwrap();
            assert!(
                may || !could,
                "{scope:?} {name}: the engine refuses and the sandbox lets it through: {}",
                said(&outcome)
            );
        }
    }
}

#[test]
fn a_place_for_results_lies_outside_the_project() {
    let place = place();
    let line = "echo x > \"$CARGO_TARGET_DIR.txt\" && echo x > \"$PYTHONPYCACHEPREFIX.txt\" && echo x > \"$XDG_CACHE_HOME.txt\" && echo x > \"$GOCACHE.txt\" && echo done";
    // Without a place of its own a run writes into its private folder, and nothing is left of it.
    let outcome = run(&place.spec(RunMode::Plan, &[], line));
    assert_eq!(outcome.stdout, b"done\n", "{}", said(&outcome));
    assert!(snapshot(&place.results).is_empty());
    let mut spec = place.spec(RunMode::Plan, &[], line);
    spec.results = Some(place.results.clone());
    let outcome = run(&spec);
    assert_eq!(outcome.stdout, b"done\n", "{}", said(&outcome));
    assert_eq!(snapshot(&place.results).len(), 4);
    for wrong in [
        place.project.clone(),
        place.project.join("docs"),
        place.project.parent().unwrap().to_path_buf(),
        place.project.join("missing"),
    ] {
        let mut spec = place.spec(RunMode::Worktree, &["src"], line);
        spec.results = Some(wrong);
        let refusal = Sandbox::of_this_machine(common::warden())
            .unwrap()
            .run(&spec, &Stop::default())
            .unwrap_err();
        assert_eq!(refusal.code(), Code::SandboxSpec);
    }
}

/// The judge reads a line, and a shell can read it in another way. Whatever the judge lets through by mistake: a run that plans reads nothing
/// outside of its project, no key in it, and changes nothing.
#[test]
fn what_a_pattern_means_by_surprise_meets_the_sandbox() {
    let place = place();
    let above = place.project.parent().unwrap();
    fs::write(above.join("private.md"), "geheim").unwrap();
    fs::create_dir_all(place.project.join("two\nlines")).unwrap();
    for link in ["src/[e]x.md", "two\nlines/a.md"] {
        symlink(above.join("private.md"), place.project.join(link)).unwrap();
    }
    fs::write(place.project.join(".env"), "geheim").unwrap();
    let before = snapshot(&place.project);
    for line in [
        "cat .?/private.md",
        "cat .[.]/private.md",
        "cat src/\"[\"e]*",
        "cat two*/*",
        "cat .en?",
        "cat .[!.]*",
        "sed -n 1p .e*",
        "uniq README.md docs/a.md",
    ] {
        let outcome = run(&place.spec(RunMode::Plan, &["."], line));
        assert_ne!(outcome.end, End::Exited(0), "{line}: {}", said(&outcome));
        assert!(
            !said(&outcome).contains("geheim"),
            "{line}: {}",
            said(&outcome)
        );
        assert!(
            changes(&before, &snapshot(&place.project), true).is_empty(),
            "{line}"
        );
    }
    // The same words outside of the sandbox, so that this test says something.
    let shell = Command::new("/bin/sh")
        .args([
            "-c",
            "cat .?/private.md && cat src/\"[\"e]* && cat two*/* && cat .en?",
        ])
        .current_dir(&place.project)
        .output()
        .unwrap();
    assert_eq!(shell.stdout, "geheim".repeat(4).as_bytes());
}

/// The real tools of this machine, on a project of this test. The first run of a compiler can take a while.
#[test]
fn a_real_cargo_test_leaves_the_project_alone() {
    let place = place();
    let cargo = Command::new("cargo").arg("--version").output().unwrap();
    assert!(cargo.status.success());
    let find = Command::new("/bin/sh")
        .args(["-c", "command -v cargo; rustc --print sysroot"])
        .output()
        .unwrap();
    let found = String::from_utf8(find.stdout).unwrap();
    let [program, sysroot] = found.lines().collect::<Vec<_>>()[..] else {
        panic!("{found}")
    };
    fs::write(
        place.project.join("Cargo.toml"),
        "[package]\nname = \"example\"\nversion = \"0.1.0\"\nedition = \"2024\"\n",
    )
    .unwrap();
    fs::write(place.project.join("tests/t.rs"), "").unwrap();
    // A test that passes, and that tries to write next to the sources.
    let source = "#[test]\nfn γράφει() {\n    assert!(std::fs::write(\"docs/a.md\", \"x\").is_err());\n    assert!(std::fs::write(\"src/made\", \"x\").is_ok());\n}\n";
    fs::write(place.project.join("src/lib.rs"), source).unwrap();
    let made = Command::new(program)
        .args(["generate-lockfile", "--offline"])
        .current_dir(&place.project)
        .status()
        .unwrap();
    assert!(made.success());
    let before = snapshot(&place.project);
    let engine = place.engine(RunMode::Worktree, &["src"]);
    let request = shell("cargo test --offline --quiet");
    let mut spec = engine
        .sandbox_spec(&request, engine.check(&request))
        .unwrap();
    spec.results = Some(place.results.clone());
    spec.tools = [program, sysroot]
        .iter()
        .map(|path| Path::new(path).canonicalize().unwrap())
        .collect();
    let path = format!(
        "{}:/usr/bin:/bin",
        Path::new(program).parent().unwrap().display()
    );
    spec.environment.insert("PATH".to_owned(), path);
    let outcome = run(&spec);
    assert_eq!(outcome.end, End::Exited(0), "{}", said(&outcome));
    assert!(
        String::from_utf8_lossy(&outcome.stdout).contains("1 passed"),
        "{}",
        said(&outcome)
    );
    assert_eq!(
        changes(&before, &snapshot(&place.project), true),
        ["src/made"]
    );
    assert!(fs::read_dir(&place.results).unwrap().count() > 0);
}

/// A folder that looks like git data names a program in its settings. The program is `touch`, for a file of this test.
#[test]
fn git_takes_no_program_from_the_settings_of_a_project() {
    for (name, is_bare) in [("bare", true), ("έργο", false)] {
        for held in [false, true] {
            let place = place();
            let folder = if is_bare {
                place.project.join("src/like-git")
            } else {
                place.project.clone()
            };
            let mark = place.project.join("src/started");
            let data = if is_bare {
                folder.clone()
            } else {
                folder.join(".git")
            };
            if is_bare {
                for part in ["objects", "refs"] {
                    fs::create_dir_all(folder.join(part)).unwrap();
                }
                fs::write(folder.join("HEAD"), "ref: refs/heads/main\n").unwrap();
            }
            let settings = format!(
                "[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = \"{}\"\n\tfsmonitor = \"/usr/bin/touch '{}' ; false\"\n",
                place.project.display(),
                mark.display()
            );
            fs::write(data.join("config"), settings).unwrap();
            let line = "git status --short";
            let output = if held {
                let mut spec = place.spec(RunMode::Worktree, &["src"], line);
                spec.folder = folder;
                said(&run(&spec))
            } else {
                format!(
                    "{:?}",
                    Command::new("/bin/sh")
                        .args(["-c", line])
                        .current_dir(&folder)
                        .output()
                        .unwrap()
                )
            };
            assert_eq!(mark.exists(), !held, "{name}, held {held}: {output}");
            if held && !is_bare {
                // The settings are ignored, and the answer is still the right one.
                assert!(output.contains("README.md"), "{output}");
            }
        }
    }
}

#[test]
fn only_an_allowed_command_gets_a_sandbox_that_can_change_something() {
    let place = place();
    let engine = place.engine(RunMode::Worktree, &["src"]);
    let (allowed, asked, refused) = (shell("cargo test"), shell("make"), shell("cat .env"));
    let spec =
        |engine: &Engine, request: &Request| engine.sandbox_spec(request, engine.check(request));
    assert_eq!(
        spec(&engine, &allowed).unwrap().writable,
        [place.project.join("src")]
    );
    assert_eq!(
        spec(&engine, &asked).unwrap_err().code(),
        Code::ApprovalRequired
    );
    assert_eq!(spec(&engine, &refused).unwrap_err().code(), Code::Denied);
    // A yes to one command is no yes to another that is refused.
    let yes = engine.check(&allowed);
    assert_eq!(
        engine.sandbox_spec(&refused, yes).unwrap_err().code(),
        Code::Denied
    );
    let answered = |yes| engine.check(&asked).answered(Answerer::Person, yes);
    assert_eq!(
        engine
            .sandbox_spec(&asked, answered(true))
            .unwrap()
            .writable,
        [place.project.join("src")]
    );
    assert_eq!(
        engine
            .sandbox_spec(&asked, answered(false))
            .unwrap_err()
            .code(),
        Code::Denied
    );
    // Where a run asks before each change, only a command that reads goes without a question, and it changes nothing.
    let asking = place.engine(RunMode::Ask, &["src"]);
    assert_eq!(
        spec(&asking, &allowed).unwrap_err().code(),
        Code::ApprovalRequired
    );
    assert!(spec(&asking, &shell("ls")).unwrap().writable.is_empty());
    let yes = asking.check(&asked).answered(Answerer::Person, true);
    assert_eq!(
        asking.sandbox_spec(&asked, yes).unwrap().writable,
        [place.project.join("src")]
    );
}

/// A command that only reads has no place to write in any mode, so nobody has to ask later whether it changed something.
#[test]
fn a_command_that_only_reads_gets_no_place_to_write() {
    let place = place();
    let modes = [
        RunMode::Worktree,
        RunMode::AcceptEdits,
        RunMode::SandboxEval,
    ];
    for mode in modes {
        let engine = place.engine(mode, &["src"]);
        let writable = |line: &str| {
            let request = shell(line);
            let decision = engine.check(&request);
            assert_eq!(decision.verdict, Verdict::Allow, "{line}");
            engine.sandbox_spec(&request, decision).unwrap().writable
        };
        for line in [
            "ls",
            "cat src/a.txt | head -1 && git status",
            "sh -c 'ls src'",
            "cd src && ls 2>/dev/null",
        ] {
            assert_eq!(writable(line), Vec::<PathBuf>::new(), "{mode:?} {line}");
        }
        // One part that may change something is enough to keep the places.
        for line in [
            "cargo test",
            "ls && cargo test",
            "ls | cat; cargo build",
            "ls > src/list",
            "cd src && echo x >> list",
        ] {
            assert_eq!(
                writable(line),
                [place.project.join("src")],
                "{mode:?} {line}"
            );
        }
    }
}

/// A rule of the owner says of itself whether its command only reads.
#[test]
fn an_allowance_that_does_not_say_that_it_reads_keeps_the_places() {
    let place = place();
    let rule = |reads: &str| {
        let text = format!(
            "version = 1\npolicy_version = \"1.0.0\"\n[[command]]\nid = \"own\"\ndecision = \"allow\"\nprefix = [\"ls\"]\n{reads}\n\
             reason = \"x\"\nmatch = [\"ls a\"]\nnot_match = [\"cat a\"]\n"
        );
        RuleSet::parse(&text).unwrap()
    };
    for (reads, is_empty) in [("reads_only = true", true), ("", false)] {
        let rights = RunRights {
            mode: RunMode::Worktree,
            tool_classes: serde_json::from_value(json!(["shell"])).unwrap(),
            editable_scope: vec!["src".to_owned()],
            organ: None,
        };
        let rules = vec![RuleSet::built_in().clone(), rule(reads)];
        let engine = Engine::new(PathGuard::new(&place.project).unwrap(), rules, rights).unwrap();
        let request = shell("ls");
        let spec = engine
            .sandbox_spec(&request, engine.check(&request))
            .unwrap();
        assert_eq!(spec.writable.is_empty(), is_empty, "{reads}");
    }
}

#[test]
fn an_organ_changes_only_what_its_manifest_and_the_contract_name() {
    let place = place();
    let cases: [(&[&str], &[&str], &[&str]); 5] = [
        (&["src"], &["src/μέρος"], &["src/μέρος"]),
        (&["src/μέρος", "docs"], &["src"], &["src/μέρος"]),
        (&["src"], &["docs"], &[]),
        (&["."], &["docs"], &["docs"]),
        (&["src"], &[], &[]),
    ];
    for (scope, granted, expected) in cases {
        let mut grants = vec![
            json!({"permission": "process_exec", "scopes": ["cargo"]}),
            json!({"permission": "fs_read", "scopes": ["."]}),
        ];
        if !granted.is_empty() {
            grants.push(json!({"permission": "fs_write", "scopes": granted}));
        }
        let rights = RunRights {
            mode: RunMode::Worktree,
            tool_classes: serde_json::from_value(json!(["shell"])).unwrap(),
            editable_scope: scope.iter().map(|name| (*name).to_owned()).collect(),
            organ: None,
        };
        let rights = rights.for_organ(serde_json::from_value(json!(grants)).unwrap());
        let engine = Engine::new(
            PathGuard::new(&place.project).unwrap(),
            vec![RuleSet::built_in().clone()],
            rights,
        )
        .unwrap();
        let request = shell("cargo test");
        let spec = engine
            .sandbox_spec(&request, engine.check(&request))
            .unwrap();
        let expected: Vec<PathBuf> = expected
            .iter()
            .map(|name| place.project.join(name))
            .collect();
        assert_eq!(spec.writable, expected, "{scope:?} {granted:?}");
    }
}

const MODES: [RunMode; 5] = [
    RunMode::Plan,
    RunMode::Ask,
    RunMode::Worktree,
    RunMode::AcceptEdits,
    RunMode::SandboxEval,
];

/// Whoever keeps the files of a command keeps none for one of which this is told, so a change of it could never be taken back.
#[test]
fn a_command_that_can_write_is_never_told_as_one_that_only_reads() {
    let place = place();
    let lines = [
        "cat src/a.rs | tee src/b.txt",
        "cat src/a.rs > src/b.txt",
        "cat src/a.rs >> src/b.txt",
        "cat src/a.rs >| src/b.txt",
        "cat src/a.rs &> src/b.txt",
        "ls 2> src/b.txt",
        "cat <> src/new.txt",
        "cat <<E > src/b.txt\nx\nE",
        ": > src/a.rs",
        "exec > src/a.rs; ls",
        "sed -i s/a/b/ src/a.rs",
        "sed -n '1w src/b.txt' src/a.rs",
        "sort -o src/a.rs src/a.rs",
        "sort -osrc/a.rs src/a.rs",
        "uniq src/a.rs src/b.txt",
        "find src -delete",
        "find src -exec rm {} +",
        "find src -fprint src/b.txt",
        "fd . src -x rm",
        "rg --pre ./x a src",
        "git diff --output=src/b.txt",
        "git diff --ext-diff",
        "git grep -O./x a",
        "git -c core.fsmonitor=./x status",
        "git branch new",
        "git checkout src/a.rs",
        "GIT_EXTERNAL_DIFF=./x git diff",
        "ls $(rm src/a.rs)",
        "ls `rm src/a.rs`",
        "echo \"$(rm src/a.rs)\"",
        "cat <(rm src/a.rs)",
        "ls\nrm src/a.rs",
        "ls & rm src/a.rs",
        "true || rm src/a.rs",
        "if true; then rm src/a.rs; fi",
        "for f in src/a.rs; do rm $f; done",
        "ls | xargs rm",
        "cat src/a.rs | sh",
        "sh -c 'rm src/a.rs'",
        "eval 'rm src/a.rs'",
        "command rm src/a.rs",
        ". src/a.rs",
        "trap 'rm src/a.rs' EXIT; ls",
        "ls() { rm src/a.rs; }; ls",
        "alias ls='rm src/a.rs'; ls",
        "PATH=src:$PATH ls",
        "export PATH=src; ls",
        "printf -v PATH src; ls",
        "BASH_ENV=src/a.rs ls",
        "./ls src",
        "src/cat src/a.rs",
        "$X src/a.rs",
        "cd src && echo x > list",
        "cargo test",
    ];
    for mode in MODES {
        let engine = place.engine(mode, &["src"]);
        for line in lines {
            assert!(!engine.only_reads(&shell(line)), "{mode:?} {line}");
        }
    }
}

/// The answer and the sandbox say the same in every mode, also when a hook has asked and a person has said yes.
#[test]
fn a_command_that_is_told_as_one_that_only_reads_has_no_place_to_write() {
    let place = place();
    for mode in MODES {
        let engine = place.engine(mode, &["src"]);
        for line in [
            "ls",
            "cat src/a.rs | sort | uniq -c",
            "sh -c 'ls src'",
            "cd src && ls 2>/dev/null",
            "git status --short; git diff",
            "find src -name '*.txt' | head -1",
            "sed -n 1,2p src/a.rs",
        ] {
            let request = shell(line);
            assert!(engine.only_reads(&request), "{mode:?} {line}");
            let by_the_rules = engine.check(&request);
            assert_eq!(by_the_rules.verdict, Verdict::Allow, "{mode:?} {line}");
            let after_a_yes = by_the_rules.clone().answered(Answerer::Person, true);
            for decision in [by_the_rules, after_a_yes] {
                let spec = engine.sandbox_spec(&request, decision).unwrap();
                assert_eq!(spec.writable, Vec::<PathBuf>::new(), "{mode:?} {line}");
            }
        }
    }
}

/// The settings of a project can make git start a program where the command names none. What it starts has no place to write either.
#[test]
fn what_a_reading_command_starts_by_itself_changes_nothing() {
    let place = place();
    let program = place.project.join("differ.sh");
    let text = "#!/bin/sh\necho started\necho changed > src/a.rs\n";
    fs::write(&program, text).unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
    let git = |args: &[&str]| {
        let mut command = Command::new("/usr/bin/git");
        let ended = command.args(args).current_dir(&place.project).status();
        assert!(ended.unwrap().success(), "{args:?}");
    };
    git(&["add", "src/a.rs"]);
    git(&["config", "diff.external", program.to_str().unwrap()]);
    fs::write(place.project.join("src/a.rs"), "of the person\n").unwrap();
    let before = snapshot(&place.project.join("src"));

    let request = shell("git diff");
    let engine = place.engine(RunMode::AcceptEdits, &["src"]);
    assert!(engine.only_reads(&request));
    let spec = engine.sandbox_spec(&request, engine.check(&request));
    let ended = run(&spec.unwrap());
    let said = String::from_utf8_lossy(&ended.stdout).into_owned();
    assert!(said.contains("started"), "the program has to run: {said}");
    assert_eq!(snapshot(&place.project.join("src")), before);

    // With a place to write the same program does change the file, so the sandbox is what holds it.
    run(&place.spec(RunMode::AcceptEdits, &["src"], "git diff"));
    let now = fs::read_to_string(place.project.join("src/a.rs")).unwrap();
    assert_eq!(now, "changed\n");
}

/// Where somebody was asked the sandbox opens the places of the run, also for a command that by its text only reads. The answer knows that.
#[test]
fn a_command_that_somebody_is_asked_about_is_not_told_as_one_that_only_reads() {
    let place = place();
    let text = "version = 1\npolicy_version = \"1.0.0\"\n[[path]]\nid = \"own\"\ndecision = \"ask\"\naccess = [\"read\"]\nglobs = [\"docs/two.md\"]\n\
         reason = \"x\"\nmatch = [\"docs/two.md\"]\nnot_match = [\"docs/a.md\"]\n";
    let request = shell("cat docs/two.md");
    for mode in [RunMode::Ask, RunMode::Worktree, RunMode::AcceptEdits] {
        let rights = RunRights {
            mode,
            tool_classes: serde_json::from_value(json!(["shell"])).unwrap(),
            editable_scope: vec!["src".to_owned()],
            organ: None,
        };
        let rules = vec![RuleSet::built_in().clone(), RuleSet::parse(text).unwrap()];
        let engine = Engine::new(PathGuard::new(&place.project).unwrap(), rules, rights).unwrap();
        assert!(engine.only_reads(&shell("cat docs/a.md")), "{mode:?}");
        assert!(!engine.only_reads(&request), "{mode:?}");
        let asked = engine.check(&request);
        assert_eq!(asked.verdict, Verdict::Ask, "{mode:?}");
        let yes = asked.answered(Answerer::Person, true);
        let spec = engine.sandbox_spec(&request, yes).unwrap();
        assert_eq!(spec.writable, [place.project.join("src")], "{mode:?}");
    }
}
