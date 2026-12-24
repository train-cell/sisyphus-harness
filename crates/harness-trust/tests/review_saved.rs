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
    ]);
    let root = scene.root();
    let whole = " M a.ts\0?? νέο.md\0A  added.md\0!! dist/\0\0H a.ts\0H added.md\0h still.md\0";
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
        names(read(&root, done, whole, "")),
        ["a.ts", "νέο.md", "still.md"]
    );
    assert!(names(read(&root, done, "\0H a.ts\0", "")).is_empty());
    // What git may not open is held like a new file.
    let closed = "warning: could not open directory 'closed/': Operation not permitted\n";
    assert_eq!(names(read(&root, done, "\0H a.ts\0", closed)), ["closed"]);
    // The same words of a git that did not come to its end say nothing, and neither does half of them.
    for end in [
        End::Exited(1),
        End::Signal(9),
        End::Deadline,
        End::OutputLimit,
        End::Stopped,
    ] {
        assert!(read(&root, end, whole, "").is_err(), "{end:?}");
    }
    for (said, complaint) in [
        ("", ""),
        (" M a.ts\0", ""),
        (" M\0\0H a.ts\0", ""),
        (
            whole,
            "warning: unable to access '.gitignore': Input/output error\n",
        ),
        (" M ../../x\0\0H a.ts\0", ""),
    ] {
        assert!(
            read(&root, done, said, complaint).is_err(),
            "{said} {complaint}"
        );
    }
}
