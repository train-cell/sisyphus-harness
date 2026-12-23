//! One command cannot keep the judge busy: the work for it has a limit, and over the limit the answer is a refusal.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Decision, Engine, RunRights};
use harness_trust::rules::{RuleSet, Verdict};
use serde_json::json;
use std::time::{Duration, Instant};

struct Place {
    _folder: tempfile::TempDir,
    engine: Engine,
}

fn place() -> Place {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().canonicalize().unwrap().join("έργο");
    std::fs::create_dir_all(root.join("a/a/a")).unwrap();
    std::fs::write(root.join(".env"), "x").unwrap();
    let rights = RunRights {
        mode: RunMode::Worktree,
        tool_classes: serde_json::from_value(json!(["shell"])).unwrap(),
        editable_scope: vec![".".into()],
        organ: None,
    };
    let rules = vec![RuleSet::built_in().clone()];
    let engine = Engine::new(PathGuard::new(&root).unwrap(), rules, rights).unwrap();
    Place {
        _folder: folder,
        engine,
    }
}

fn judge(place: &Place, text: &str) -> Decision {
    place.engine.check_value(
        &json!({"permission": "process_exec", "tool_class": "shell", "command": {"shell": text}}),
    )
}

/// Many words that are all different.
fn names(count: usize) -> String {
    (0..count).map(|number| format!(" {number:x}")).collect()
}

#[test]
fn no_command_makes_the_judge_slow() {
    const SIZE: usize = 60_000;
    let place = place();
    let folders = "cd a; cd a || cd ..; cd a || cd ../a; cd a || cd a/a; ";
    let mut texts: Vec<String> = [
        "find . -exec ",
        "find . -exec a ; ",
        "env ",
        "rm ",
        "> a ",
        ">> a/a ",
        "cd a&&",
        "cd a;",
        "cd a || ",
        "cat a/ ",
        "cat < a;",
        "a=b ",
        "find a -delete;",
        "xargs cat ",
        "sh -c a ",
        "rm -rf a/../a ",
    ]
    .iter()
    .map(|part| part.repeat(SIZE / part.len()))
    .collect();
    let many = names(SIZE / 6);
    texts.push(format!("cat{many}"));
    texts.push(format!("rm{many}"));
    texts.push(format!("{folders}cat{many}"));
    texts.push(format!("{folders}rm{many}"));
    texts.push(format!("{}cat{many}", "find . -exec ".repeat(20)));
    texts.push(format!("cat{}", many.replace(' ', " --a=")));
    texts.push(many.replace(' ', " > "));
    texts.push(many.replace(' ', ";cd "));
    for mut text in texts {
        // A longer command is not read at all.
        text.truncate(text.floor_char_boundary(SIZE));
        let start = Instant::now();
        drop(judge(&place, &text));
        let time = start.elapsed();
        let begin: String = text.chars().take(80).collect();
        assert!(time < Duration::from_secs(10), "{time:?} for {begin}");
    }
}

#[test]
fn a_command_with_too_many_places_is_refused_and_a_long_one_is_not() {
    let place = place();
    let long = judge(&place, &format!("cat{}", names(3000)));
    assert_eq!(long.verdict, Verdict::Allow, "{long:?}");
    // The same name again is no more work.
    assert_eq!(
        judge(&place, &format!("cat{}", " a".repeat(20_000))).verdict,
        Verdict::Allow
    );
    // Nothing is overlooked in a long one.
    let private = judge(&place, &format!("cat{} .env", names(3000)));
    assert_eq!(
        (private.verdict, private.rule_id.as_str()),
        (Verdict::Deny, "environment-files")
    );
    for text in [
        format!("cat{}", names(9000)),
        format!("cat{} .env", names(9000)),
        format!("rm{}", names(9000)),
    ] {
        let decision = judge(&place, &text);
        assert_eq!(
            (decision.verdict, decision.rule_id.as_str()),
            (Verdict::Deny, "core:unclear")
        );
        assert!(decision.reason.contains("split"), "{}", decision.reason);
    }
}

/// What is known about a name for one use says nothing about another use of it.
#[test]
fn a_name_is_judged_for_each_use_of_it() {
    let place = place();
    for (harmless, text) in [
        ("find . -delete", "rm -rf ."),
        ("rm ./*.tmp", "rm -rf ./"),
        ("cat a", "cd a && cat ../.env"),
    ] {
        let alone = judge(&place, text);
        assert_eq!(alone.verdict, Verdict::Deny, "{text}: {alone:?}");
        assert_ne!(judge(&place, harmless).verdict, Verdict::Deny, "{harmless}");
        for both in [format!("{harmless}; {text}"), format!("{text}; {harmless}")] {
            assert_eq!(judge(&place, &both).verdict, Verdict::Deny, "{both}");
        }
    }
}
