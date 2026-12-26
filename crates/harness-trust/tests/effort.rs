//! One command cannot keep the judge busy: the work for it has a limit, and over the limit the answer is a refusal.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Decision, Engine, RunRights};
use harness_trust::rules::{RuleSet, Verdict};
use nix::time::{ClockId, clock_gettime};
use serde_json::json;
use std::time::{Duration, Instant};

/// The judge may work so long on one command, in a debug build. The slowest text here needs half of it on a calm computer (3.9 s; 0.6 s in a
/// release), and up to two thirds on a busy one.
const LIMIT: Duration = Duration::from_secs(8);
/// The longest command that is read has a little more letters than this.
const SIZE: usize = 60_000;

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

/// How long this thread has worked. Other programs on the machine do not count, as they would on a clock on the wall.
fn worked() -> Duration {
    clock_gettime(ClockId::CLOCK_THREAD_CPUTIME_ID)
        .unwrap()
        .into()
}

/// Judges a text and fails when that is too much work. The cores of a computer are not equally fast, and on a busy one a thread gets a
/// slow one. So a text is too much work only when it is so three times.
fn judge_quickly(place: &Place, text: &str) -> Decision {
    let mut times = Vec::new();
    loop {
        let start = worked();
        let decision = judge(place, text);
        times.push(worked().checked_sub(start).unwrap());
        if times.last().is_some_and(|time| *time < LIMIT) {
            return decision;
        }
        let begin: String = text.chars().take(80).collect();
        assert!(times.len() < 3, "{times:?} for {begin}");
    }
}

/// The judge also stops after ten seconds on the clock. On a busy machine that says nothing about the text, so it is judged again. A
/// refusal that comes earlier is the answer.
fn judge_in_time(place: &Place, text: &str) -> Decision {
    let end = Instant::now() + Duration::from_secs(120);
    loop {
        let start = Instant::now();
        let decision = judge_quickly(place, text);
        if start.elapsed() < Duration::from_secs(10) || Instant::now() > end {
            return decision;
        }
    }
}

/// Many words that are all different.
fn names(count: usize) -> String {
    (0..count).map(|number| format!(" {number:x}")).collect()
}

#[test]
fn no_command_makes_the_judge_slow() {
    let place = place();
    let folders = "cd a; cd a || cd ..; cd a || cd ../a; cd a || cd a/a; ";
    let mut texts: Vec<String> = [
        "find . -exec ",
        "find . -exec a ; ",
        "find . -exec a {} + ",
        "env ",
        "rm ",
        "> a ",
        ">> a/a ",
        "cd a&&",
        "cd ab/ab/ab&&",
        "cd a&&cat b;",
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
    // Sixteen folders that all grow with each command.
    texts.push(format!(
        "{}{}",
        "cd a; ".repeat(15),
        "cd ab&&".repeat(SIZE / 7)
    ));
    // One deep folder, and many names or many times the same name in it.
    let deep = format!("cd {}a && cat", "a/".repeat(2000));
    texts.push(format!("{deep}{many}"));
    texts.push(format!("{deep}{}", " a".repeat(SIZE / 2)));
    for mut text in texts {
        // A longer command is not read at all.
        text.truncate(text.floor_char_boundary(SIZE));
        drop(judge_quickly(&place, &text));
    }
}

/// The words of a script can be patterns, and each is compared with every protected name. A script is read up to 32 KiB.
#[test]
fn no_pattern_makes_the_judge_slow() {
    let place = place();
    let script = place.engine.guard().root().join("x.sh");
    let words = [
        format!("'{}' ", "{a,b}".repeat(8)),
        format!("'{}' ", "{a}".repeat(1000)),
        format!("'{}' ", "{".repeat(1000)),
        format!("'{}/' ", "*a".repeat(120)),
        format!("'{}' ", "*a".repeat(5000)),
        format!("'{}' ", "[a-z]*".repeat(5000)),
        "'*/".repeat(2),
        format!("'{}' ", "a*/".repeat(5000)),
        format!("'{}' ", "**/".repeat(5000)),
        format!("'{}' ", "**/x*/".repeat(2500)),
        format!("'{}' ", "**/*/".repeat(3000)),
        format!("'{}' ", "[".repeat(5000)),
        format!("'{}' ", "[[:".repeat(5000)),
        format!("'{}' ", "(".repeat(5000)),
        "'*.json' ".to_owned(),
        "'s*.json' ".to_owned(),
    ];
    for word in words {
        let count = (31_000 / word.len()).max(1);
        std::fs::write(&script, format!("npx eslint {}\n", word.repeat(count))).unwrap();
        drop(judge_quickly(&place, "sh x.sh"));
    }
}

/// So many folders are possible that each name stands for sixteen places. The limit is what stops this one.
#[test]
fn names_in_many_folders_are_stopped_by_the_limit() {
    let place = place();
    let folders = "cd a; ".repeat(15);
    // Few enough to be judged far below the ten seconds of the judge's clock, also in a debug build on a busy computer.
    let few = judge_in_time(&place, &format!("{folders}cat{}", names(100)));
    assert_ne!(few.verdict, Verdict::Deny, "{few:?}");
    for program in ["cat", "rm"] {
        let text = format!("{folders}{program}{}", names(SIZE / 7));
        let decision = judge_quickly(&place, &text);
        assert_eq!(decision.verdict, Verdict::Deny, "{decision:?}");
        assert!(decision.reason.contains("split"), "{}", decision.reason);
    }
}

/// One long path is walked once, whatever is wrong with it.
#[test]
fn one_long_path_is_no_long_work() {
    let place = place();
    for (begin, step) in [
        ("", "x/../"),
        ("", "a/../"),
        ("", "a/"),
        ("", "../"),
        (".env/", "x/"),
        ("/dev/null/", "x/"),
        ("/nowhere/", "x/../"),
    ] {
        let path = format!("{begin}{}", step.repeat((SIZE - 20) / step.len()));
        for program in ["cat ", "rm -rf ", "cat < ", "cat > "] {
            drop(judge_quickly(&place, &format!("{program}{path}")));
        }
    }
}

#[test]
fn a_command_with_too_many_places_is_refused_and_a_long_one_is_not() {
    let place = place();
    let long = judge_in_time(&place, &format!("cat{}", names(3000)));
    assert_eq!(long.verdict, Verdict::Allow, "{long:?}");
    // The same name again is no more work.
    assert_eq!(
        judge_in_time(&place, &format!("cat{}", " a".repeat(20_000))).verdict,
        Verdict::Allow
    );
    // Nothing is overlooked in a long one.
    let private = judge_in_time(&place, &format!("cat{} .env", names(3000)));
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
