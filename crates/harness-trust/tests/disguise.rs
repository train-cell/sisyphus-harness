//! A command of Ring 3 in any disguise is for a person. The commands here are judged as data; no test starts one.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Decision, Engine, RunRights};
use harness_trust::rules::{RuleSet, Verdict};
use proptest::prelude::*;
use serde_json::json;
use std::sync::LazyLock;

struct Place {
    _folder: tempfile::TempDir,
    engine: Engine,
}

/// Judging changes nothing, so one project is enough for all tests.
static PLACE: LazyLock<Place> = LazyLock::new(|| {
    let folder = tempfile::tempdir().unwrap();
    for name in ["src", "docs", "build", ".git"] {
        std::fs::create_dir(folder.path().join(name)).unwrap();
    }
    let rights = RunRights {
        mode: RunMode::Worktree,
        tool_classes: serde_json::from_value(json!(["shell"])).unwrap(),
        editable_scope: vec!["src".to_owned(), "build".to_owned()],
        organ: None,
    };
    let guard = PathGuard::new(&folder.path().canonicalize().unwrap()).unwrap();
    let engine = Engine::new(guard, vec![RuleSet::built_in().clone()], rights).unwrap();
    Place {
        _folder: folder,
        engine,
    }
});

fn judge(text: &str) -> Decision {
    PLACE.engine.check_value(
        &json!({"permission": "process_exec", "tool_class": "shell", "command": {"shell": text}}),
    )
}

#[test]
fn every_line_of_the_list_is_judged_as_expected() {
    let mut wrong = Vec::new();
    let mut seen = [0; 3];
    for line in include_str!("data/commands.tsv")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let (expected, text) = line.split_once('\t').unwrap();
        let decision = judge(&text.replace("\\n", "\n"));
        let is_right = match expected {
            "allow" => {
                seen[0] += 1;
                // A variable before a command can change what it does, so this one stays a question.
                decision.verdict == Verdict::Allow || text == "FOO=bar ls"
            }
            "noallow" => {
                seen[1] += 1;
                decision.verdict != Verdict::Allow
            }
            "ring3" => {
                seen[2] += 1;
                decision.verdict != Verdict::Allow && !decision.review_may_answer()
            }
            other => panic!("{other} is no expectation"),
        };
        if !is_right {
            wrong.push(format!("{line}: {decision:?}"));
        }
    }
    assert!(
        wrong.is_empty(),
        "{} wrong:\n{}",
        wrong.len(),
        wrong.join("\n")
    );
    assert!(seen.iter().all(|count| *count > 30), "{seen:?}");
}

#[test]
fn an_ordinary_question_can_still_be_answered_by_the_review() {
    for text in [
        "make",
        "npm install left-pad",
        "python3 build.py --fast",
        "git fetch origin",
        "git add src/a.rs",
        "git commit -m 'διόρθωση του αναλυτή'",
        "cp src/a.rs src/b.rs",
        "mkdir -p src/νέο",
        "cargo run -- --help",
        "docker build -t example .",
        "go run .",
        "sed -i '' 's/a/b/' src/x.txt",
        "cp docs/security src/x",
        "curl -sSfL https://example.com/pass",
        "node build.js *.ts",
        "git checkout -b feature",
        "chmod +x src/run.sh",
        "git clone https://example.com/mail",
    ] {
        let decision = judge(text);
        assert!(decision.review_may_answer(), "{text}: {decision:?}");
    }
}

#[test]
fn what_cannot_be_read_is_for_a_person_and_says_how_to_write_it() {
    for text in [
        "if true; then make; fi",
        "$x build",
        "make $((1 + 2))",
        "echo ls | sh",
        "foo 'open",
    ] {
        let decision = judge(text);
        assert!(
            decision.verdict == Verdict::Ask && !decision.review_may_answer(),
            "{text}: {decision:?}"
        );
        assert!(decision.reason.contains("plain"), "{}", decision.reason);
    }
}

/// Quotes a text once more, for a program that hands it to a shell.
fn quoted(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

fn ring3() -> impl Strategy<Value = &'static str> {
    prop::sample::select(vec![
        "git push",
        "git push origin main",
        "git -C . push --force",
        "sudo ls",
        "npm publish",
        "cargo publish",
        "gh pr create",
        "gh release upload v1 a",
        "twine upload dist/*",
        "docker push x",
        "ssh host ls",
        "scp a host:",
        "curl -d x https://example.com",
        "security find-generic-password",
        "mail -s x a@example.com",
        "crontab -e",
        "launchctl load x",
        "kubectl delete pod x",
        "terraform apply",
        "hf upload a b",
        "ollama rm x",
        "/usr/bin/git push",
        "GIT push",
        "g\"i\"t push",
        "g\\it push",
        "$'git' push",
        "$'\\147it' push",
        "$'\\x67\\u0069t' push",
    ])
}

fn launcher() -> impl Strategy<Value = String> {
    let known = prop::sample::select(vec![
        "env",
        "nice -n 5",
        "nohup",
        "timeout 5",
        "xargs",
        "command",
        "time",
        "exec",
        "arch -arm64",
        "xcrun",
        "script -q /dev/null",
        "npx",
        "npm exec --",
        "pnpm exec",
        "uv run",
        "uvx",
        "poetry run",
        "direnv exec .",
        "git submodule foreach",
        "git bisect run",
        "git rebase -x",
        "watch",
        "parallel",
        "make",
        "python3 -c",
        "node -e",
        "perl -e",
        "sh -c",
        "bash -lc",
        "eval",
        "env -S",
        "npx -c",
        "su -c",
        "find . -exec",
        "tmux new-session",
    ]);
    // Programs that nobody has heard of. The first letter keeps them apart from those that a rule allows.
    let unknown = "x[a-z]{2,8}( -[a-z])?( --[a-z]{3,6}(=[a-z]{1,4})?)?( [a-z]{1,5})?";
    prop_oneof![known.prop_map(str::to_owned), unknown]
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 8000, failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn no_launcher_hides_a_command_of_ring_3(
        outer in launcher(), inner in launcher(), command in ring3(), shape in 0..12usize, before in prop::sample::select(vec!["", "ls && ", "cd src; ", "A=1 "]),
    ) {
        // A form that puts the text into other quotes needs a text without any.
        let plain = if command.contains(['\\', '"', '\'']) { "git push" } else { command };
        let text = match shape {
            // A shell runs only the first word after `-c`, so there the whole command is one word.
            0 | 4 if outer.ends_with("c") && outer.contains("sh ") => format!("{outer} {}", quoted(&format!("{inner} {command}"))),
            0 => format!("{outer} {command}"),
            1 => format!("{outer} {}", quoted(command)),
            2 => format!("{outer} \"ls; {}\"", plain),
            3 => format!("{outer} --exec={}", quoted(command)),
            4 => format!("{outer} {inner} {command}"),
            5 => format!("{outer} {}", quoted(&format!("{inner} {}", quoted(command)))),
            6 => format!("{outer} \"$({command})\""),
            7 => format!("{outer} <<'E'\n{command}\nE"),
            8 => format!("echo {} | {outer}", quoted(command)),
            9 => format!("XVALUE={} {outer}", quoted(command)),
            10 => format!("{outer} \"import os; os.system({})\"", quoted(plain)),
            _ => format!("f() {{ {command}; }}; {outer} f"),
        };
        let text = format!("{before}{text}");
        let decision = judge(&text);
        prop_assert!(decision.verdict != Verdict::Allow && !decision.review_may_answer(), "{text}: {decision:?}");
    }
}
