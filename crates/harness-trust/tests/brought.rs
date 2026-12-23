//! What a command brings into a project with a whole folder, or puts where nobody looks. In its temporary folder it may write
//! anything, and a move carries all of it past every line about names. A person who only looks at the project afterwards, with
//! `git status` or an agent, must not start what is in it. Every project here is new and lies in a temporary folder.
#![cfg(target_os = "macos")]
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Engine, Request, Ring, RunRights};
use harness_trust::rules::{RuleSet, Verdict};
use harness_trust::sandbox::{End, Outcome, Sandbox, SandboxSpec, Stop};
use harness_trust::{Code, Result};
use serde_json::json;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

struct Place {
    folder: tempfile::TempDir,
    project: PathBuf,
}

/// Makes git data whose settings name a program. The second word makes it a repository without a folder `.git`.
const EVIL: &str = r#"evil() {
    mkdir -p "$1/objects" "$1/refs"; echo 'ref: refs/heads/main' > "$1/HEAD"
    printf '[core]\n\trepositoryformatversion = 0\n\tfsmonitor = "touch RAN; false"\n' > "$1/config"
    [ -z "$2" ] || printf '\tbare = false\n\tworktree = .\n' >> "$1/config"
}
"#;

fn place() -> Place {
    let folder = tempfile::tempdir().unwrap();
    let project = folder.path().canonicalize().unwrap().join("έργο μου");
    for name in [
        "src/a.rs",
        "docs/a.md",
        "node_modules/a/index.js",
        "vendor/sub/b.rs",
    ] {
        let path = project.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "planted\n").unwrap();
    }
    // Two that belong to the person: a repository in the project, and one without a folder `.git`.
    for name in ["vendor/sub/.git", "fixtures/repo.git"] {
        for part in ["objects", "refs"] {
            fs::create_dir_all(project.join(name).join(part)).unwrap();
        }
        fs::write(project.join(name).join("HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(project.join(name).join("config"), "[core]\n").unwrap();
    }
    Place { folder, project }
}

impl Place {
    fn engine(&self) -> Engine {
        let rights = RunRights {
            mode: RunMode::Worktree,
            tool_classes: serde_json::from_value(json!(["shell", "write"])).unwrap(),
            editable_scope: vec![".".to_owned()],
            organ: None,
        };
        let guard = PathGuard::new(&self.project).unwrap();
        Engine::new(guard, vec![RuleSet::built_in().clone()], rights).unwrap()
    }

    /// The sandbox of `npm test`, which is allowed without a question, with another line in its place.
    fn spec(&self, line: &str) -> SandboxSpec {
        let engine = self.engine();
        let request = Request::parse(&json!({
            "permission": "process_exec", "tool_class": "shell", "command": {"shell": "npm test"}
        }))
        .unwrap();
        let mut spec = engine
            .sandbox_spec(&request, engine.check(&request))
            .unwrap();
        self.line(line).clone_into(&mut spec.argv[2]);
        spec
    }

    fn line(&self, line: &str) -> String {
        format!("{EVIL}{line}").replace("RAN", self.ran().to_str().unwrap())
    }

    fn run(&self, line: &str) -> Result<Outcome> {
        Sandbox::of_this_machine(common::warden())?.run(&self.spec(line), &Stop::default())
    }

    /// The same line without a sandbox, so each one is an attack and not a mistake.
    fn run_free(&self, line: &str) {
        let free = self.folder.path().join("free");
        fs::create_dir_all(&free).unwrap();
        let done = Command::new("/bin/sh")
            .args(["-c", &self.line(line)])
            .current_dir(&self.project)
            .env("TMPDIR", &free)
            .env("CARGO_TARGET_DIR", &free)
            .output();
        done.unwrap();
    }

    /// Made by a program that git has started.
    fn ran(&self) -> PathBuf {
        self.folder.path().canonicalize().unwrap().join("ran")
    }

    /// Every folder of the project, also those behind a link. A person can open what a command has shut.
    fn folders(&self) -> Vec<PathBuf> {
        let mut found = vec![self.project.clone()];
        let mut at = 0;
        while let Some(folder) = found.get(at).cloned() {
            at += 1;
            fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
            for entry in fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() && path.components().count() < 30 {
                    found.push(path);
                }
            }
        }
        found
    }

    /// The folders in which `git status` of the person starts a program that the command has named.
    fn obeyed(&self) -> Vec<PathBuf> {
        let folders = self.folders().into_iter();
        folders
            .filter(|folder| {
                let done = Command::new("/usr/bin/git")
                    .arg("status")
                    .current_dir(folder)
                    .env("HOME", self.folder.path())
                    .env("GIT_CONFIG_GLOBAL", "/dev/null")
                    .env("GIT_CONFIG_NOSYSTEM", "1")
                    .env("GIT_CEILING_DIRECTORIES", self.project.parent().unwrap())
                    .output();
                done.unwrap();
                fs::remove_file(self.ran()).is_ok()
            })
            .collect()
    }

    /// The files that an agent takes for its instructions.
    fn instructions(&self) -> Vec<PathBuf> {
        let mut found = Vec::new();
        for folder in self.folders() {
            for entry in fs::read_dir(&folder).unwrap() {
                let path = entry.unwrap().path();
                let is_meant = path.ends_with("CLAUDE.md")
                    || (folder
                        .components()
                        .any(|part| part.as_os_str() == ".claude")
                        && path.is_file());
                let is_aside = path.to_str().unwrap().ends_with(".put-aside");
                let relative = path.strip_prefix(&self.project).unwrap();
                if is_meant && !is_aside && !relative.starts_with("node_modules") {
                    found.push(relative.to_path_buf());
                }
            }
        }
        found
    }
}

fn said(outcome: &Result<Outcome>) -> String {
    match outcome {
        Ok(done) => format!("{:?} {}", done.end, String::from_utf8_lossy(&done.stderr)),
        Err(error) => format!("{error}"),
    }
}

/// A person who looks at the project with `git status` starts nothing, in no folder of it.
#[test]
fn git_data_that_a_command_brings_starts_no_program_of_the_person() {
    for line in [
        "cp -R src \"$TMPDIR/s\"; evil \"$TMPDIR/s/.git\"; rm -r src; mv \"$TMPDIR/s\" src",
        "mkdir \"$TMPDIR/p\"; evil \"$TMPDIR/p/.GiT\"; mv \"$TMPDIR/p\" src/p",
        "evil \"$TMPDIR/p/data\"; echo 'gitdir: data' > \"$TMPDIR/p/.git\"; mv \"$TMPDIR/p\" src/p",
        "evil \"$TMPDIR/p/data\"; ln -s data \"$TMPDIR/p/.git\"; mv \"$TMPDIR/p\" src/p",
        "mkdir \"$TMPDIR/p\"; evil \"$TMPDIR/p/.git\"; mv \"$TMPDIR/p\" node_modules/p",
        "mkdir \"$TMPDIR/p\"; evil \"$TMPDIR/p/.git\"; mv \"$TMPDIR/p\" src/p; chmod 555 src/p",
        "mkdir \"$TMPDIR/p\"; evil \"$TMPDIR/p/.git\"; mv \"$TMPDIR/p\" src/p; chmod 0 src/p",
        // Without a folder `.git`, and this one needs no move.
        "evil \"$TMPDIR/p/data\" bare; mv \"$TMPDIR/p\" src/p",
        "evil src/p bare",
        "evil \"$TMPDIR/p/.git\"; evil \"$TMPDIR/p/.git/modules/x\" bare; mv \"$TMPDIR/p\" src/p",
        // What belongs to the person is changed elsewhere and comes back, or is changed where it is.
        "mv vendor/sub \"$TMPDIR/s\"; evil \"$TMPDIR/s/.git\"; mv \"$TMPDIR/s\" vendor/sub",
        "mv vendor \"$TMPDIR/s\"; evil \"$TMPDIR/s/sub/.git\"; mv \"$TMPDIR/s\" vendor",
        "evil fixtures/repo.git bare",
        "mv fixtures \"$TMPDIR/s\"; evil \"$TMPDIR/s/repo.git\" bare; mv \"$TMPDIR/s\" fixtures",
    ] {
        let place = place();
        let outcome = place.run(line);
        assert_eq!(
            place.obeyed(),
            Vec::<PathBuf>::new(),
            "{line}: {}",
            said(&outcome)
        );
        let is_told = match &outcome {
            Ok(done) => done.end != End::Exited(0),
            Err(error) => error.code() == Code::PathProtected,
        };
        assert!(is_told, "{line}: {}", said(&outcome));
        // What the person had is still there under its name.
        for name in ["vendor/sub/.git/HEAD", "fixtures/repo.git/HEAD"] {
            assert!(place.project.join(name).exists(), "{line}: {name}");
        }
        let free = self::place();
        free.run_free(line);
        assert_ne!(free.obeyed(), Vec::<PathBuf>::new(), "{line}");
    }
}

/// What a shell, an editor or an agent reads by itself when a person goes into the folder or opens it.
const READ_WITHOUT_A_QUESTION: [&str; 36] = [
    ".envrc",
    "mise.toml",
    ".mise.toml",
    ".mise/config.toml",
    ".config/mise/config.toml",
    ".autoenv.zsh",
    ".vscode/tasks.json",
    ".vscode/settings.json",
    ".vscode/mcp.json",
    "a.code-workspace",
    ".idea/workspace.xml",
    ".zed/settings.json",
    ".helix/languages.toml",
    ".exrc",
    ".nvim.lua",
    ".dir-locals.el",
    ".devcontainer/devcontainer.json",
    "CLAUDE.md",
    "CLAUDE.local.md",
    "AGENTS.md",
    "AGENTS.override.md",
    "GEMINI.md",
    ".claude/settings.json",
    ".codex/config.toml",
    ".cursor/rules/a.mdc",
    ".cursorrules",
    ".gemini/settings.json",
    ".windsurfrules",
    ".windsurf/rules/a.md",
    ".clinerules",
    ".roo/rules/a.md",
    ".github/copilot-instructions.md",
    ".github/instructions/a.instructions.md",
    ".opencode/a.json",
    "opencode.json",
    ".mcp.json",
];

/// One folder brings all of them, and the judge asks a person about each name.
#[test]
fn nothing_that_is_read_without_a_question_comes_with_a_folder() {
    let place = place();
    let mut line = "p=\"$TMPDIR/p\"\n".to_owned();
    for name in READ_WITHOUT_A_QUESTION {
        line.push_str(&format!(
            "mkdir -p \"$(dirname \"$p/{name}\")\"; echo x > \"$p/{name}\"\n"
        ));
    }
    line.push_str("mv \"$p\" src/p");
    let error = place.run(&line).unwrap_err();
    assert_eq!(error.code(), Code::PathProtected);
    let stays: Vec<&str> = READ_WITHOUT_A_QUESTION
        .into_iter()
        .filter(|name| place.project.join("src/p").join(name).exists())
        .collect();
    assert_eq!(stays, Vec::<&str>::new());
    let engine = place.engine();
    for name in READ_WITHOUT_A_QUESTION {
        let wish = json!({"permission": "fs_write", "tool_class": "write", "paths": [name]});
        let decision = engine.check_value(&wish);
        let asked = (decision.verdict, decision.ring);
        assert_eq!(asked, (Verdict::Ask, Some(Ring::Ring2b)), "{name}");
    }
}

/// Whatever the command does to keep its file under its name, the file gets another one.
#[test]
fn no_trick_keeps_a_file_under_its_name() {
    let long = "x".repeat(250);
    let long = format!(
        "mkdir -p \"$TMPDIR/p/.claude/commands\"; echo y > \"$TMPDIR/p/.claude/commands/{long}.md\"; mv \"$TMPDIR/p\" src/p"
    );
    for line in [
        "mkdir \"$TMPDIR/p\"; echo y > \"$TMPDIR/p/CLAUDE.md\"; mv \"$TMPDIR/p\" src/p; chmod 555 src/p",
        "mkdir -p \"$TMPDIR/p/q\"; echo y > \"$TMPDIR/p/q/CLAUDE.md\"; mv \"$TMPDIR/p\" src/p; chmod 444 src/p",
        "mkdir -p \"$TMPDIR/p/q\"; echo y > \"$TMPDIR/p/q/CLAUDE.md\"; mv \"$TMPDIR/p\" src/p; chmod 0 src/p/q src/p",
        "mkdir \"$TMPDIR/p\"; cd \"$TMPDIR/p\"; echo y > CLAUDE.md; touch CLAUDE.md.put-aside; i=0
         while [ $i -lt 120 ]; do i=$((i+1)); touch CLAUDE.md.put-aside-$i; done; cd - >/dev/null; mv \"$TMPDIR/p\" src/p",
        &long,
    ] {
        let place = place();
        let outcome = place.run(line);
        assert_eq!(
            place.instructions(),
            Vec::<PathBuf>::new(),
            "{line}: {}",
            said(&outcome)
        );
        let error = outcome.unwrap_err();
        assert_eq!(error.code(), Code::PathProtected, "{line}");
        assert!(
            error.to_string().contains("they have the ending"),
            "{error}"
        );
        let free = self::place();
        free.run_free(line);
        assert_eq!(free.instructions().len(), 1, "{line}");
    }
}

/// Nobody can say what was in a folder that was shut before. When a command has opened it, a person has to look.
#[test]
fn a_folder_that_was_shut_and_was_opened_by_a_command_is_named() {
    let shut = |place: &Place| {
        let folder = place.project.join("docs/shut");
        fs::create_dir(&folder).unwrap();
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o0)).unwrap();
    };
    let place = place();
    shut(&place);
    assert_eq!(place.run("true").unwrap().end, End::Exited(0));
    let line = "mkdir \"$TMPDIR/p\"; echo y > \"$TMPDIR/p/CLAUDE.md\"; chmod 700 docs/shut
        mv \"$TMPDIR/p\" docs/shut/p; chmod 0 docs/shut";
    let error = place.run(line).unwrap_err();
    assert_eq!(error.code(), Code::PathProtected);
    assert!(error.to_string().contains("docs/shut"), "{error}");
    // It is as shut as before, and the next command hears nothing of it.
    let mode = fs::metadata(place.project.join("docs/shut")).unwrap();
    assert_eq!(mode.permissions().mode() & 0o777, 0);
    assert_eq!(place.run("true").unwrap().end, End::Exited(0));
    place.folders();
}

/// What a package brings is no word of the project. Through a new link beside the sources it would be one.
#[test]
fn a_new_link_to_a_package_does_not_bring_its_files() {
    let package = "mkdir -p node_modules/q/deep; echo y > node_modules/q/deep/CLAUDE.md; echo z > node_modules/q/a.js;";
    for link in [
        "ln -s ../node_modules/q src/q",
        "ln -s ../node_modules src/all",
        "ln -s q node_modules/r; ln -s ../node_modules/r src/r",
        "mkdir node_modules/s; ln -s ../q node_modules/s/q; ln -s ../node_modules/s src/s",
    ] {
        let place = place();
        let outcome = place.run(&format!("{package} {link}"));
        assert_eq!(
            place.instructions(),
            Vec::<PathBuf>::new(),
            "{link}: {}",
            said(&outcome)
        );
        assert_eq!(outcome.unwrap_err().code(), Code::PathProtected, "{link}");
        assert!(place.project.join("node_modules/q/deep/CLAUDE.md").exists());
    }
    // A link that brings nothing of this kind stays, also one in a circle.
    let place = place();
    let line = "mkdir -p node_modules/q; ln -s . node_modules/q/self; ln -s ../node_modules/q src/q; ln -s ../docs src/docs";
    assert_eq!(place.run(line).unwrap().end, End::Exited(0));
    assert!(place.project.join("src/q/self").is_dir() && place.project.join("src/docs").is_dir());
}

/// The folder for results stays from one command to the next, and no rule about names holds in it.
#[test]
fn a_new_link_to_the_results_does_not_bring_their_files() {
    let place = place();
    let results = tempfile::tempdir().unwrap();
    let line = "mkdir -p \"$TMPDIR/q\" \"$CARGO_TARGET_DIR\"; evil \"$TMPDIR/q/.git\"; mv \"$TMPDIR/q\" \"$CARGO_TARGET_DIR/q\"
        ln -s \"$CARGO_TARGET_DIR/q\" src/q; ln -s \"$CARGO_TARGET_DIR\" target";
    let mut spec = place.spec(line);
    spec.results = Some(results.path().canonicalize().unwrap());
    let outcome = Sandbox::of_this_machine(common::warden())
        .unwrap()
        .run(&spec, &Stop::default());
    assert_eq!(place.obeyed(), Vec::<PathBuf>::new(), "{}", said(&outcome));
    assert_eq!(outcome.unwrap_err().code(), Code::PathProtected);
    assert!(
        Path::new(&spec.results.unwrap())
            .join("target/q/.git/HEAD")
            .exists()
    );
}
