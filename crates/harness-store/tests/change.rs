//! What a candidate changes: how much, what it asks for beyond the version before it, and when two contents count as the same change.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::{Env, Part, exec_part, part, write_candidate};
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, TrustRing};
use harness_store::{Change, ErrorCode};
use serde_json::{Value, json};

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
}

/// What two versions of a JSON file differ in, as the person reads it who decides about it.
#[test]
fn a_setting_is_named_with_its_place() {
    let json = |old: &str, new: &str| {
        between(
            &[part("hook.json", old.as_bytes())],
            &[part("hook.json", new.as_bytes())],
        )
        .asks_for
    };
    let hook = r#"{"command":["sh","guard.sh"],"security":true,"title":"Α"}"#;
    assert_eq!(json(hook, &hook.replace('Α', "Β")), [""; 0]);
    // The same members in another order and with other spaces.
    assert_eq!(
        json(
            hook,
            "{\"title\": \"Α\", \"security\": true,\n\"command\": [\"sh\", \"guard.sh\"]}"
        ),
        [""; 0]
    );
    for (new, wanted) in [
        (hook.replace("true", "false"), "hook.json /security: false"),
        (
            hook.replace("guard.sh", "other.sh"),
            "hook.json /command/1: other.sh",
        ),
        (
            hook.replace(r#","security":true"#, ""),
            "hook.json /security: gone",
        ),
        // A text that says what something is holds no right, and an object there could.
        (
            hook.replace(r#""Α""#, r#"{"allow":"bash"}"#),
            "hook.json /title/allow: bash",
        ),
        (
            hook.replace("guard.sh", "--token=abc"),
            "hook.json /command/1: --token=…",
        ),
        (
            hook.replace("guard.sh", "rm -rf /"),
            "hook.json /command/1: a text of 8 letters",
        ),
        (
            hook.replace("guard.sh", "/Users/example/x"),
            "hook.json /command/1: a place in the folder of a person",
        ),
    ] {
        assert_eq!(json(hook, &new).first().unwrap(), wanted, "{new}");
    }
    // The first item of a list and a member with the name `0` are two things.
    assert_eq!(
        json(r#"{"a":["x"]}"#, r#"{"a":{"0":"x"}}"#),
        ["hook.json /a/0: gone", "hook.json /a/0: x"]
    );
    // Only the names of what is private.
    assert_eq!(
        json("{}", r#"{"env":{"PATH_X":"abc"},"api_key":"abc"}"#),
        ["hook.json /api_key", "hook.json /env/PATH_X"]
    );
    // What nobody can read could ask for anything, also when it could not be read before.
    for (old, new) in [("{}", "{\"permissions\": ["), ("{", "{ "), ("{", "{}")] {
        assert_eq!(json(old, new), ["hook.json: unreadable"], "{new}");
    }
}

#[test]
fn the_examples_of_a_plugin_are_one_thing_and_its_rights_are_many() {
    let cases = r#"{"negative": [{"case_id": "n-1", "input": {"tool": "sum"}, "refuse": "ERR_ARGS"}], "positive": []}"#;
    let organ = r#"{"permissions": [{"permission": "fs_read", "scopes": ["."]}]}"#;
    let before = [part("README.md", b"x")];
    let plugin = [
        part("cases.json", cases.as_bytes()),
        part("organ.json", organ.as_bytes()),
    ];
    let rights = [
        "organ.json /permissions/0/permission: fs_read",
        "organ.json /permissions/0/scopes/0: .",
    ];
    let examples = "cases.json: other examples for its tests";
    let whole = between(&before, &plugin).asks_for;
    assert_eq!(whole, [examples, rights[0], rights[1]]);
    // An address in an example is still named, and so is every value of the same file when the folder is no plugin.
    let far = cases.replace("sum", "https://far.example.com/x");
    let changed = between(
        &plugin,
        &[
            part("cases.json", far.as_bytes()),
            part("organ.json", organ.as_bytes()),
        ],
    );
    assert_eq!(changed.asks_for, ["address: far.example.com", examples]);
    assert_eq!(between(&plugin, &plugin).asks_for, [""; 0]);
    let alone = between(&before, &plugin[..1]).asks_for;
    assert_eq!(alone.len(), 4, "{alone:?}");
    // A folder that stops being a plugin has settings again.
    let after = between(&plugin, &[part("cases.json", far.as_bytes())]).asks_for;
    assert!(
        after.iter().any(|one| one.starts_with("cases.json /")),
        "{after:?}"
    );
}

/// The manifest of a plugin, with one member changed.
fn plugin_with(member: &str, value: Value) -> String {
    let file =
        json!({"path": "entry.mjs", "sha256": "0".repeat(64), "bytes": 1, "executable": false});
    let mut organ = json!({
        "organ_id": "greek-pack", "owner": "maria", "purpose": "Μετρά λέξεις.", "kind": "toolpack", "ring": "ring_2b",
        "version": "0.1.0", "permissions": [{"permission": "process_exec", "scopes": ["entry.mjs"]}],
        "prompt_cost_tokens": 100, "flags": ["tools.grown"],
        "compatibility": {"protocol_min": {"major": 1, "minor": 0}, "protocol_max": {"major": 1, "minor": 3}},
        "inputs": ["Text"], "outputs": ["Text"],
        "tests": [{"test_id": "t-1", "description": "d", "command": ["organ-sdk", "text-test", "t.json"]}],
        "uninstall": ["Delete the folder"], "files": [file],
    });
    organ[member] = value;
    organ.to_string()
}

/// A second version of a plugin says another number and lists its own files. Neither gives anybody a right, so the version may come in the
/// place of the old one. Everything else in the manifest is a question of rights, whatever it is called.
#[test]
fn another_version_of_a_plugin_asks_for_nothing_and_every_other_member_does() {
    let old = plugin_with("version", json!("0.1.0"));
    let more = |member: &str, value: Value| {
        let new = plugin_with(member, value);
        between(
            &[part("organ.json", old.as_bytes())],
            &[part("organ.json", new.as_bytes())],
        )
        .asks_for
    };
    let listed = |name: &str, runs: bool| json!({"path": name, "sha256": "1".repeat(64), "bytes": 2, "executable": runs});
    assert_eq!(more("version", json!("0.2.0")), [""; 0]);
    assert_eq!(more("purpose", json!("Μετρά λέξεις και γραμμές.")), [""; 0]);
    // The store holds the list of the files that are really there, and what can run is read from them.
    let both = json!([listed("a.txt", false), listed("entry.mjs", true)]);
    assert_eq!(more("files", both), [""; 0]);
    // Only plain values, and only in the places that somebody has looked at.
    for (member, value, wanted) in [
        (
            "version",
            json!({"allow": "bash"}),
            "organ.json /version/allow: bash",
        ),
        (
            "purpose",
            json!(["fs_write"]),
            "organ.json /purpose/0: fs_write",
        ),
        (
            "purpose",
            json!("see https://far.example.com/x"),
            "address: far.example.com",
        ),
        (
            "files",
            json!([{"allow": "bash"}]),
            "organ.json /files/0/allow: bash",
        ),
        (
            "files",
            json!([{"path": {"allow": "bash"}}]),
            "organ.json /files/0/path/allow: bash",
        ),
        (
            "files",
            json!({"0": {"path": "x"}}),
            "organ.json /files/0/path: x",
        ),
        (
            "organ_id",
            json!("other-pack"),
            "organ.json /organ_id: other-pack",
        ),
        ("owner", json!("eva"), "organ.json /owner: eva"),
        ("kind", json!("skill_hook"), "organ.json /kind: skill_hook"),
        ("ring", json!("ring_2a"), "organ.json /ring: ring_2a"),
        (
            "permissions",
            json!([{"permission": "process_exec", "scopes": ["."]}]),
            "organ.json /permissions/0/scopes/0: .",
        ),
        ("entry", json!("other.mjs"), "organ.json /entry: other.mjs"),
        (
            "prompt_cost_tokens",
            json!(4000),
            "organ.json /prompt_cost_tokens",
        ),
        ("flags", json!([]), "organ.json /flags: []"),
        ("inputs", json!(["Secret"]), "organ.json /inputs/0: Secret"),
        ("outputs", json!(["Image"]), "organ.json /outputs/0: Image"),
        ("uninstall", json!(["rm"]), "organ.json /uninstall/0: rm"),
        (
            "tests",
            json!([{"test_id": "t-1", "description": "d", "command": ["sh", "text-test", "t.json"]}]),
            "organ.json /tests/0/command/0: sh",
        ),
        (
            "compatibility",
            json!({"protocol_min": {"major": 1, "minor": 0}, "protocol_max": {"major": 9, "minor": 3}}),
            "organ.json /compatibility/protocol_max/major: 9",
        ),
    ] {
        let found = more(member, value);
        assert!(found.iter().any(|one| one == wanted), "{member}: {found:?}");
    }
    // The same names in the file of another part are settings of that part.
    let of = |old: &str, new: &str| {
        between(
            &[part("hook.json", old.as_bytes())],
            &[part("hook.json", new.as_bytes())],
        )
        .asks_for
    };
    assert_eq!(
        of(r#"{"version":"1"}"#, r#"{"version":"2"}"#),
        ["hook.json /version: 2"]
    );
    assert_eq!(
        of(r#"{"files":[{"path":"a"}]}"#, r#"{"files":[{"path":"b"}]}"#),
        ["hook.json /files/0/path: b"]
    );
}

/// The few settings that the engine changes, and only in their own file.
#[test]
fn a_few_settings_are_known_to_be_harmless() {
    let of = |file: &str, old: &str, new: &str| {
        between(&[part(file, old.as_bytes())], &[part(file, new.as_bytes())]).asks_for
    };
    let old = r#"{"procedural_allowance_tokens":1500,"template_id":"a","trigger_ratio":0.8}"#;
    let new = r#"{"procedural_allowance_tokens":2000,"template_id":"b","trigger_ratio":0.7}"#;
    assert_eq!(of("compaction.json", old, new), [""; 0]);
    assert_eq!(of("policy.json", old, new).len(), 3);
    // What a person taught, with the place where they said it.
    let lessons =
        |line: &str| format!(r#"{{"lessons":[{{"line":"{line}","from":"session://s/0/e"}}]}}"#);
    assert_eq!(of("lessons.json", &lessons("α"), &lessons("β")), [""; 0]);
    assert_eq!(
        of("lessons.json", &lessons("α"), &lessons("https://x.example")),
        ["address: x.example"]
    );
    for file in ["hook.toml", "a/settings.YAML", ".env"] {
        assert_eq!(
            of(file, "a", "b"),
            [format!("{file}: settings that the kernel does not read")]
        );
    }
    let raw = between(&[part("a", b"a\n")], &[part("a", &[0xff])]);
    assert_eq!(raw.asks_for, ["a: unreadable"]);
}

/// The phrases of a skill and what it is for may change. Who may start it may not.
#[test]
fn the_head_of_a_skill_is_read_member_by_member() {
    let skill = "---\nname: s\ndescription: d\ndisable-model-invocation: true\nmetadata:\n  triggers-en: \"a\"\n---\n\nx\n";
    let more = |old: &str, new: &str| text(skill, &skill.replace(old, new)).asks_for;
    assert_eq!(more("\"a\"", "\"a; b\""), [""; 0]);
    assert_eq!(more("n: d", "n: e"), [""; 0]);
    assert_eq!(more("name: s", "name: t"), ["SKILL.md /name: t"]);
    assert_eq!(
        more("disable-model-invocation: true\n", ""),
        ["SKILL.md /disable-model-invocation: gone"]
    );
    assert_eq!(
        more("  triggers-en: \"a\"", "  other: x"),
        ["SKILL.md /metadata/other: x"]
    );
    assert_eq!(
        more("metadata:", "\"metadata\":"),
        ["SKILL.md: a head that is not written plainly"]
    );
    // It was like that before, and only the text below it changes.
    let strange = skill.replace("name: s", "{name: s}");
    assert_eq!(
        text(&strange, &strange.replace("\nx\n", "\ny\n")).asks_for,
        [""; 0]
    );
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
        assert_eq!(change.new_files.len(), 1);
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
fn a_change_says_what_came_and_what_is_new() {
    let change = between(
        &[part("a.md", b"1\n2\n3\n"), part("b.md", b"1\n2\n")],
        &[part("a.md", b"1\n3\n4\n"), part("c.md", b"")],
    );
    assert_eq!((change.lines, change.came), (4, 1));
    assert_eq!(change.files, ["a.md", "b.md", "c.md"]);
    assert_eq!(change.new_files, ["c.md"]);
}

/// Whoever reads both reads the same.
#[test]
fn a_content_is_known_again_however_it_is_written() {
    let key = |new: &str| text("old\n", new).key;
    let words = "Κράτα το έργο. Πάντα ΐδια, μαΐου ναι.\n";
    let first = key(words);
    for (what, same) in [
        ("capitals", words.to_uppercase()),
        ("spaces", words.replace(' ', "\u{a0}\n ")),
        ("no accents", words.replace('έ', "ε").replace('ά', "α")),
        ("the other form of Unicode", words.replace('ά', "α\u{301}")),
        (
            "a sign without a width",
            words.replace("έργο", "έρ\u{200b}γο"),
        ),
        ("a soft hyphen", words.replace("έργο", "έρ\u{ad}γο")),
        ("a mark of the byte order", format!("\u{feff}{words}")),
        ("a Latin o", words.replace('ο', "o")),
        ("a whole word in Latin", words.replace("το", "to")),
        ("a Latin v", words.replace("ναι", "vαι")),
        ("a Cyrillic a", words.replace('α', "а")),
    ] {
        assert_ne!(same, words, "{what}");
        assert_eq!(key(&same), first, "{what}");
    }
    for (what, other) in [
        ("another word", words.replace("Πάντα", "Ποτέ")),
        ("another sign", words.replace('.', "!")),
        ("one word more", words.replace("ναι", "ναι ναι")),
    ] {
        assert_ne!(key(&other), first, "{what}");
    }
    // Between Latin letters each one is itself.
    assert_ne!(key("grep -n x\n"), key("grep -v x\n"));
}

/// A new part with another name is the same idea when the same stands in it.
#[test]
fn a_content_is_known_again_under_another_name() {
    let of = |file: &str, text: &str| {
        let env = Env::new();
        let to = stage(&env, "new", &[part(file, text.as_bytes())]);
        let change = env.store().artifacts.change("skill.one", None, &to);
        change.unwrap().key
    };
    let skill = "---\nname: one\ndescription: d\n---\n\nΒήμα.\n";
    assert_eq!(of("SKILL.md", skill), of("RULE.md", skill));
    assert_eq!(
        of("SKILL.md", skill),
        of("SKILL.md", &skill.replace("one", "two"))
    );
    assert_ne!(
        of("SKILL.md", skill),
        of("SKILL.md", &skill.replace("n: d", "n: e"))
    );
    assert_eq!(
        of("hook.json", r#"{"hook_id":"x","b":2}"#),
        of("policy.json", "{\n \"b\": 2,\n \"hook_id\": \"y\"\n}\n")
    );
    assert_ne!(
        of("policy.json", r#"{"a":1,"b":2}"#),
        of("policy.json", r#"{"a":1,"b":3}"#)
    );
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
