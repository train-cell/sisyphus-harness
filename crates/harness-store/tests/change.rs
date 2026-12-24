//! What a candidate changes: how much, what it asks for beyond the version before it, and when two contents count as the same change.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::{Env, Part, exec_part, part, write_candidate};
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, TrustRing};
use harness_store::{Change, ErrorCode};

const SKILL: &str =
    "---\nname: greek\nallowed-tools: read\n---\n\n# Ελληνικά\n\nΨάξε με και χωρίς τόνους.\n";

/// The digest of a new version with these files.
fn stage(env: &Env, name: &str, parts: &[Part<'_>]) -> String {
    let folder = env.scratch(name);
    let manifest = write_candidate(
        &folder,
        "skill.one",
        ArtifactKind::Skill,
        TrustRing::Ring1,
        None,
        parts,
    );
    env.store().artifacts.stage(&folder, &manifest).unwrap()
}

fn between(old: &[Part<'_>], new: &[Part<'_>]) -> Change {
    let env = Env::new();
    let (from, to) = (stage(&env, "old", old), stage(&env, "new", new));
    let artifacts = &env.store().artifacts;
    artifacts.change("skill.one", Some(&from), &to).unwrap()
}

fn text(old: &str, new: &str) -> Change {
    between(
        &[part("SKILL.md", old.as_bytes())],
        &[part("SKILL.md", new.as_bytes())],
    )
}

#[test]
fn one_line_in_one_file_is_a_small_change() {
    let change = text(SKILL, &SKILL.replace("με και χωρίς", "πάντα χωρίς"));
    assert_eq!(change.files, ["SKILL.md"]);
    assert_eq!(change.lines, 2, "one line went and one came");
    assert_eq!(change.asks_for, [""; 0]);
    assert_eq!(text("a\nb\nc\nd\n", "a\nd\n").lines, 2);
    assert_eq!(
        text("a\nb\n", "b\na\n").lines,
        2,
        "another order is a change"
    );
}

/// Nobody hides a long text in one line, or in a file that is no text.
#[test]
fn much_in_one_line_is_much() {
    let long = "x".repeat(24_000);
    assert!(text("a\n", &format!("a\n{long}\n")).lines >= 100);
    let raw = vec![0xff_u8; 24_000];
    let change = between(
        &[part("SKILL.md", b"a\n")],
        &[part("SKILL.md", b"a\n"), part("data.bin", &raw)],
    );
    assert!(change.lines >= 100, "{}", change.lines);
    assert_eq!(change.files, ["data.bin"]);
}

#[test]
fn a_new_artifact_is_new_as_a_whole() {
    let env = Env::new();
    let to = stage(&env, "new", &[part("SKILL.md", SKILL.as_bytes())]);
    let change = env.store().artifacts.change("skill.one", None, &to);
    let change = change.unwrap();
    assert_eq!((change.lines, change.files.len()), (8, 1));
    assert_eq!(change.asks_for, ["allowed-tools: read"]);
}

#[test]
fn whatever_asks_for_more_is_named() {
    let more = |new: &str| text(SKILL, new).asks_for;
    assert_eq!(
        more(&SKILL.replace("read", "read, Bash(rm:*)")),
        ["allowed-tools: bash(rm:*)"]
    );
    assert_eq!(
        more(&SKILL.replace("allowed-tools: read", "allowed-tools:\n  - read\n  - write")),
        ["allowed-tools: write"]
    );
    assert_eq!(
        more(&SKILL.replace("τόνους.", "τόνους στο https://User@Example.com:8443/x.")),
        ["address: example.com:8443"]
    );
    // Where a lesson came from is a place in our own record. Nothing else may look like it.
    let from = |place: &str| more(&SKILL.replace("τόνους.", place));
    assert_eq!(from("τόνους: session://session-7/0/entry-1"), [""; 0]);
    assert_eq!(from("(\"session://session-7/0/entry-1\")"), [""; 0]);
    assert_eq!(from("xsession://evil.example"), ["address: evil.example"]);
    assert_eq!(from("ws+session://evil.example"), ["address: evil.example"]);
    // Less, and the same in another order, ask for nothing.
    assert_eq!(more(&SKILL.replace("allowed-tools: read\n", "")), [""; 0]);

    let json = |old: &str, new: &str| {
        between(
            &[part("hook.json", old.as_bytes())],
            &[part("hook.json", new.as_bytes())],
        )
        .asks_for
    };
    let hook = r#"{"command":["sh","guard.sh"],"security":true,"timeout_ms":1000}"#;
    assert_eq!(json(hook, &hook.replace("1000", "2000")), [""; 0]);
    assert_eq!(
        json(hook, &hook.replace("true", "false")),
        ["security: false"]
    );
    assert_eq!(
        json(hook, &hook.replace("guard.sh", "other.sh")),
        ["command: other.sh"]
    );
    assert_eq!(
        json(
            r#"{"permissions":[{"permission":"fs_read","scopes":["docs"]}]}"#,
            r#"{"permissions":[{"permission":"fs_read","scopes":["docs",".."]}]}"#
        ),
        ["scopes: .."]
    );
    // What nobody can read could ask for anything.
    assert_eq!(json("{}", "{\"permissions\": ["), ["hook.json: unreadable"]);
}

#[test]
fn a_file_that_can_run_asks_for_that() {
    let text = || part("SKILL.md", b"a\n");
    for (new, wanted) in [
        (exec_part("tool", b"echo 1\n"), "runs: tool"),
        (part("x.sh", b"echo 1\n"), "runs: x.sh"),
        (part("notes", b"#!/bin/sh\necho 1\n"), "runs: notes"),
    ] {
        let change = between(&[text()], &[text(), new]);
        assert_eq!(change.asks_for, [wanted]);
    }
    // The bit alone is a change, and a program that was there before asks for nothing new.
    let (old, new) = (part("x", b"echo 1\n"), exec_part("x", b"echo 1\n"));
    let change = between(&[old], &[new]);
    assert_eq!(
        (change.files, change.asks_for),
        (vec!["x".into()], vec!["runs: x".into()])
    );
    let change = between(&[part("x.sh", b"echo 1\n")], &[part("x.sh", b"echo 2\n")]);
    assert_eq!(change.asks_for, [""; 0]);
}

#[test]
fn the_same_words_in_other_letters_and_spaces_are_the_same_change() {
    let key = |new: &str| text("old\n", new).key;
    let first = key("Ψάξε  πάντα\nχωρίς τόνους.\n");
    assert_eq!(first, key("ψάξε πάντα χωρίς ΤΌΝΟΥΣ.\n\n"));
    // The same letters in the other form of Unicode.
    assert_eq!(
        first,
        key("Ψα\u{301}ξε πα\u{301}ντα χωρι\u{301}ς το\u{301}νους.")
    );
    assert_ne!(first, key("Ψάξε ποτέ χωρίς τόνους.\n"));
    let json = |new: &str| {
        let env = Env::new();
        let to = stage(&env, "new", &[part("policy.json", new.as_bytes())]);
        let change = env.store().artifacts.change("skill.one", None, &to);
        change.unwrap().key
    };
    assert_eq!(
        json(r#"{"a":1,"b":2}"#),
        json("{\n \"b\": 2,\n \"a\": 1\n}\n")
    );
    assert_ne!(json(r#"{"a":1,"b":2}"#), json(r#"{"a":1,"b":3}"#));
}

#[test]
fn a_version_that_is_not_there_is_not_guessed_about() {
    let env = Env::new();
    let to = stage(&env, "new", &[part("SKILL.md", b"a\n")]);
    let artifacts = &env.store().artifacts;
    for (from, to) in [(None, "0".repeat(64)), (Some("0".repeat(64)), to)] {
        let error = artifacts
            .change("skill.one", from.as_deref(), &to)
            .unwrap_err();
        assert_eq!(error.code(), ErrorCode::NotFound);
    }
}
