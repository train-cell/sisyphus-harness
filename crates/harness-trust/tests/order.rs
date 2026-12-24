//! The place of a rule in a file, or of a file among others, says nothing: the strictest rule decides, and a question for a person
//! stays one.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::Code;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Answerer, Decision, Engine, Ring, RunRights};
use harness_trust::rules::{RuleSet, Verdict};
use serde_json::{Value, json};
use std::path::PathBuf;

const HEAD: &str = "version = 1\npolicy_version = \"1.0.0\"\n";

struct Place {
    _folder: tempfile::TempDir,
    root: PathBuf,
}

fn place() -> Place {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().canonicalize().unwrap().join("έργο");
    std::fs::create_dir_all(root.join("docs")).unwrap();
    std::fs::write(root.join("docs/οδηγός.md"), "text").unwrap();
    std::fs::write(root.join("x"), "text").unwrap();
    Place {
        _folder: folder,
        root,
    }
}

fn command(id: &str, head: &str, prefix: &str) -> String {
    format!(
        "[[command]]\nid = \"{id}\"\n{head}\nprefix = {prefix}\nreason = \"why {id}\"\nmatch = [\"touch install\"]\nnot_match = [\"ls\"]\n"
    )
}

fn path(id: &str, head: &str, glob: &str) -> String {
    format!(
        "[[path]]\nid = \"{id}\"\n{head}\nglobs = [\"{glob}\"]\nreason = \"why {id}\"\nmatch = [\"docs/οδηγός.md\"]\nnot_match = [\"src\"]\n"
    )
}

fn decide(place: &Place, mode: RunMode, files: &[String], request: &Value) -> Decision {
    let mut rules = vec![RuleSet::built_in().clone()];
    rules.extend(
        files
            .iter()
            .map(|text| RuleSet::parse(&format!("{HEAD}{text}")).unwrap()),
    );
    let rights = RunRights {
        mode,
        tool_classes: serde_json::from_value(json!(["edit", "shell"])).unwrap(),
        editable_scope: vec![".".into()],
        organ: None,
    };
    let guard = PathGuard::new(&place.root).unwrap();
    Engine::new(guard, rules, rights)
        .unwrap()
        .check_value(request)
}

fn shell(text: &str) -> Value {
    json!({"permission": "process_exec", "tool_class": "shell", "command": {"shell": text}})
}

/// Every order of some things.
fn orders(all: &[String]) -> Vec<Vec<String>> {
    if all.is_empty() {
        return vec![Vec::new()];
    }
    let mut found = Vec::new();
    for at in 0..all.len() {
        let mut rest = all.to_vec();
        let first = rest.remove(at);
        for mut order in orders(&rest) {
            order.insert(0, first.clone());
            found.push(order);
        }
    }
    found
}

/// The rules in every order, in one file and spread over two or more.
fn files(rules: &[String]) -> Vec<Vec<String>> {
    let mut found = Vec::new();
    for order in orders(rules) {
        for cut in 0..order.len() {
            let (one, two) = order.split_at(cut);
            found.push(vec![one.concat(), two.concat()]);
        }
        found.push(order);
    }
    found
}

/// What decides: the verdict, who may answer, and the ring.
fn says(decision: &Decision) -> (Verdict, Option<Answerer>, Option<Ring>) {
    (decision.verdict, decision.answered_by, decision.ring)
}

const PERSON: (Verdict, Option<Answerer>, Option<Ring>) =
    (Verdict::Ask, Some(Answerer::Person), Some(Ring::Ring2b));

#[test]
fn the_strictest_rule_decides_in_every_order() {
    const ALLOW: &str = "decision = \"allow\"";
    const ASK: &str = "decision = \"ask\"";
    const OWN: &str = "decision = \"ask\"\nring_2b = true";
    const DENY: &str = "decision = \"deny\"";
    let place = place();
    let write =
        json!({"permission": "fs_write", "tool_class": "edit", "paths": ["docs/οδηγός.md"]});
    let review = (Verdict::Ask, Some(Answerer::Review), None);
    for (heads, expected) in [
        (&[ALLOW, ASK][..], review),
        (&[ASK, OWN], PERSON),
        (&[ALLOW, OWN], PERSON),
        (&[ALLOW, ASK, OWN], PERSON),
        (&[ASK, OWN, ASK], PERSON),
        (&[ALLOW, ASK, OWN, DENY], (Verdict::Deny, None, None)),
    ] {
        let rules = |rule: &dyn Fn(usize, &str) -> String| -> Vec<String> {
            heads
                .iter()
                .enumerate()
                .map(|(number, head)| rule(number, head))
                .collect()
        };
        // The rules have different widths, as they have in a real file.
        let commands = rules(&|number, head| {
            command(
                &format!("c{number}"),
                head,
                ["[\"touch\"]", "[\"touch\", \"install\"]"][number % 2],
            )
        });
        let paths = rules(&|number, head| {
            path(
                &format!("p{number}"),
                head,
                ["docs/**", "docs/οδηγός.md"][number % 2],
            )
        });
        for files in files(&commands) {
            let decision = decide(&place, RunMode::Worktree, &files, &shell("touch install"));
            assert_eq!(says(&decision), expected, "{files:#?}");
        }
        for files in files(&paths) {
            let decision = decide(&place, RunMode::Worktree, &files, &write);
            assert_eq!(says(&decision), expected, "{files:#?}");
            // A command that changes the file is the same question.
            for text in [
                "rm docs/οδηγός.md",
                "echo x > docs/οδηγός.md",
                "echo x | tee docs/οδηγός.md",
                "cp x docs/οδηγός.md",
                "mv docs/οδηγός.md x",
            ] {
                let by_command = decide(&place, RunMode::Worktree, &files, &shell(text));
                assert!(
                    (by_command.verdict, by_command.answered_by) >= (expected.0, expected.1),
                    "{text}: {by_command:?} {files:#?}"
                );
            }
        }
    }
}

/// One allowance says that the command only reads, and one says nothing about it. Each rule counts as if it were alone, and the
/// stricter answer wins, so a run that only plans does not get the command.
#[test]
fn two_allowances_give_what_both_give() {
    let place = place();
    let reads = command(
        "reads",
        "decision = \"allow\"\nreads_only = true",
        "[\"touch\"]",
    );
    let allows = command("allows", "decision = \"allow\"", "[\"touch\", \"install\"]");
    for (mode, alone, both) in [
        (RunMode::Plan, Verdict::Allow, Verdict::Deny),
        (RunMode::Ask, Verdict::Allow, Verdict::Ask),
        (RunMode::Worktree, Verdict::Allow, Verdict::Allow),
    ] {
        let request = shell("touch install");
        assert_eq!(
            decide(&place, mode, std::slice::from_ref(&reads), &request).verdict,
            alone
        );
        for files in files(&[reads.clone(), allows.clone()]) {
            assert_eq!(
                decide(&place, mode, &files, &request).verdict,
                both,
                "{mode:?} {files:#?}"
            );
        }
    }
}

/// Of two rules that are equally strict the first one gives its name and its reason.
#[test]
fn the_first_of_equal_rules_gives_the_reason() {
    let place = place();
    for decision in ["allow", "ask", "deny"] {
        let head = format!("decision = \"{decision}\"");
        let [one, two] = ["one", "two"].map(|id| command(id, &head, "[\"touch\"]"));
        for files in [vec![format!("{one}{two}")], vec![one, two]] {
            let decision = decide(&place, RunMode::Worktree, &files, &shell("touch install"));
            assert_eq!(
                (decision.rule_id.as_str(), decision.reason.as_str()),
                ("one", "why one")
            );
        }
    }
}

#[test]
fn only_a_question_can_be_for_a_person() {
    for decision in ["allow", "deny"] {
        let head = format!("decision = \"{decision}\"\nring_2b = true");
        for rule in [
            command("odd", &head, "[\"touch\"]"),
            path("odd", &head, "docs/**"),
        ] {
            let error = RuleSet::parse(&format!("{HEAD}{rule}")).unwrap_err();
            assert_eq!(error.code(), Code::RulesInvalid);
            assert!(
                error.message().contains("odd") && error.message().contains("ring_2b"),
                "{error}"
            );
        }
    }
    let head = "decision = \"ask\"\nring_2b = true";
    for rule in [
        command("own", head, "[\"touch\"]"),
        path("own", head, "docs/**"),
    ] {
        RuleSet::parse(&format!("{HEAD}{rule}")).unwrap();
    }
}

/// A person said yes, and then a hook asks again. The new question is about the same action, so it is for a person again.
#[test]
fn a_hook_that_asks_again_does_not_ask_the_review() {
    let place = place();
    let own = command("own", "decision = \"ask\"\nring_2b = true", "[\"touch\"]");
    for (files, text, ring) in [
        (vec![own], "touch install", Ring::Ring2b),
        (Vec::new(), "git push", Ring::Ring3),
    ] {
        let first = decide(&place, RunMode::Worktree, &files, &shell(text));
        let yes = first.answered(Answerer::Person, true);
        assert_eq!(yes.verdict, Verdict::Allow);
        let again = yes.narrowed(Verdict::Ask, "hook-1", "why");
        assert_eq!(
            says(&again),
            (Verdict::Ask, Some(Answerer::Person), Some(ring))
        );
        assert_eq!(again.answered(Answerer::Review, true).verdict, Verdict::Ask);
    }
}
