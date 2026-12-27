//! How an answer of git is read (plan §6.2). The bytes are those of a real git; `harness-kernel/tests/trust_review_saved.rs` asks one. Nothing
//! here starts a command.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::scene::scene;
use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Engine, RunRights, Saved};
use harness_trust::rules::RuleSet;
use harness_trust::sandbox::{End, Outcome};
use std::path::Path;
use std::time::Duration;

fn read(root: &Path, end: End, stdout: &str, stderr: &str) -> Result<Saved, String> {
    let rights = RunRights {
        mode: RunMode::AcceptEdits,
        tool_classes: Vec::new(),
        editable_scope: vec![".".to_owned()],
        organ: None,
    };
    let guard = PathGuard::new(root).unwrap();
    let engine = Engine::new(guard, vec![RuleSet::built_in().clone()], rights).unwrap();
    let answer = Outcome {
        end,
        stdout: stdout.into(),
        stderr: stderr.into(),
        left_behind: 0,
        has_begun: true,
        duration: Duration::ZERO,
    };
    engine.saved(root, &answer)
}

#[test]
fn an_answer_of_git_counts_only_when_it_is_whole() {
    let scene = scene(&[
        ("a.ts", "1\n"),
        ("νέο.md", "1\n"),
        ("added.md", "1\n"),
        ("still.md", "1\n"),
        ("closed/x", "1\n"),
        ("βιβλιοθήκη/x", "1\n"),
        (".worktrees/w1/x", "1\n"),
    ]);
    let root = scene.root();
    let has =
        |state: &str, mode: &str, name: &str| format!("{state} {mode} e69de29bb2 0\t{name}\0");
    let one = has("H", "100644", "a.ts");
    let all = format!(
        "{one}{}{}{}",
        has("H", "100644", "added.md"),
        has("h", "100644", "still.md"),
        has("H", "160000", "βιβλιοθήκη"),
    );
    let top = root.display();
    // Another checkout can be anywhere. Only one in the project is held.
    let places = format!(
        "worktree {top}\0HEAD e69de29bb2\0\0worktree {top}/.worktrees/w1\0detached\0\0worktree /private\0\0"
    );
    let whole = format!(" M a.ts\0?? νέο.md\0A  added.md\0!! dist/\0\0{all}\0{places}");
    let nothing_new = format!("\0{one}\0{places}");
    let names = |saved: Result<Saved, String>| -> Vec<String> {
        let saved = saved.unwrap();
        let below = |path: &std::path::PathBuf| {
            path.strip_prefix(&root)
                .unwrap()
                .to_str()
                .unwrap()
                .to_owned()
        };
        saved.unsaved().iter().map(below).collect()
    };
    let done = End::Exited(0);
    assert_eq!(
        names(read(&root, done, &whole, "")),
        ["a.ts", "νέο.md", "still.md", "βιβλιοθήκη", ".worktrees/w1"]
    );
    assert_eq!(
        names(read(&root, done, &nothing_new, "")),
        [".worktrees/w1"]
    );
    // What git may not open is held like a new file.
    let closed = "warning: could not open directory 'closed/': Operation not permitted\n";
    assert_eq!(
        names(read(&root, done, &nothing_new, closed)),
        ["closed", ".worktrees/w1"]
    );
    // The same words of a git that did not come to its end say nothing, and neither does half of them.
    for end in [
        End::Exited(1),
        End::Signal(9),
        End::Deadline,
        End::OutputLimit,
        End::Stopped,
    ] {
        assert!(read(&root, end, &whole, "").is_err(), "{end:?}");
    }
    for (said, complaint) in [
        (String::new(), ""),
        (" M a.ts\0".to_owned(), ""),
        (format!(" M\0{nothing_new}"), ""),
        (format!("\0H a.ts\0\0{places}"), ""),
        (format!("\0{one}"), ""),
        (format!("\0{one}\0"), ""),
        (
            whole.clone(),
            "warning: unable to access '.gitignore': Input/output error\n",
        ),
        (format!(" M ../../x\0{nothing_new}"), ""),
    ] {
        assert!(
            read(&root, done, &said, complaint).is_err(),
            "{said} {complaint}"
        );
    }
}
