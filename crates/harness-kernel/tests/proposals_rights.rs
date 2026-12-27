//! What a proposed change may touch (plan §6.1, §10.1 step 4, H3): its kind, its ring, its rights and what protects somebody. The kernel reads all
//! of it from the files of both versions. Every row here was accepted once.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::candidates::File;
use common::desk::{Desk, Version, answer};
use common::in_process::call;
use harness_store::hash::sha256_hex;
use serde_json::{Value, json};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

const HOOK: &str = r#"{"command":["sh","guard.sh"],"event":"PreToolUse","hook_id":"guard","security":true,"tool_pattern":"shell|edit"}"#;
const SKILL: &str = "---\nname: s\n---\nRun find.\n";

/// The code and the words of the refusal of a repair.
fn refused(artifact: &str, old: Version<'_>, new: Version<'_>) -> (String, String) {
    let mut desk = Desk::new();
    let wish = desk.repair(artifact, old, new);
    let error = desk.refused(&wish);
    let text = |value: &Value| value.as_str().unwrap().to_owned();
    (text(&error["data"]["code"]), text(&error["message"]))
}

fn of_a_hook(old: &str, new: &str) -> (String, String) {
    let (old, new) = ([("hook.json", old)], [("hook.json", new)]);
    refused(
        "hook.x",
        ("hook", "ring_2b", &old),
        ("hook", "ring_2b", &new),
    )
}

fn of_a_skill(new: &str) -> (String, String) {
    let new = [("SKILL.md", new)];
    refused(
        "skill.s",
        ("skill", "ring_2a", &[("SKILL.md", SKILL)]),
        ("skill", "ring_2a", &new),
    )
}

/// Whoever may choose the kind of a part again chooses its ring and who may change it.
#[test]
fn a_change_keeps_the_kind_of_its_part() {
    let quiet = HOOK.replace("shell|edit", "nothing");
    let core: &[File<'_>] = &[("docs/a.md", "a\n")];
    let with_rules: &[File<'_>] = &[("docs/a.md", "a\n"), ("policy/ability.json", "{}")];
    let rows: [(&str, Version<'_>, Version<'_>, &str); 5] = [
        (
            "hook.guard",
            ("hook", "ring_2b", &[("hook.json", HOOK)]),
            // The manifest of a hook is Ring 2B in every kind of part, so the store takes this version. The kind is what is wrong.
            ("prompt_module", "ring_2b", &[("hook.json", &quiet)]),
            "ERR_CONTRACT_RULE",
        ),
        (
            "mcp.git",
            (
                "mcp_policy",
                "ring_2b",
                &[("policy.json", r#"{"timeout_ms":1}"#)],
            ),
            (
                "skill",
                "ring_2a",
                &[("policy.json", r#"{"timeout_ms":99}"#)],
            ),
            "ERR_CONTRACT_RULE",
        ),
        (
            "soul",
            ("soul_module", "ring_2a", &[("SOUL.md", "a\n")]),
            ("prompt_module", "ring_2a", &[("SOUL.md", "b\n")]),
            "ERR_DENIED",
        ),
        (
            "rule.mine",
            ("prompt_module", "ring_2a", &[("SOUL.md", "a\n")]),
            ("soul_module", "ring_2a", &[("SOUL.md", "b\n")]),
            "ERR_DENIED",
        ),
        (
            "core.one",
            ("core_code", "ring_1", core),
            ("skill", "ring_2a", with_rules),
            "ERR_RING0",
        ),
    ];
    for (artifact, old, new, wanted) in rows {
        assert_eq!(refused(artifact, old, new).0, wanted, "{artifact}");
    }
}

/// A part does not become less strict by a change of itself.
#[test]
fn the_stricter_ring_of_the_two_versions_counts() {
    let mut desk = Desk::new();
    let old: &[File<'_>] = &[("SKILL.md", SKILL), ("find.sh", "echo 1\n")];
    let new: &[File<'_>] = &[("SKILL.md", SKILL), ("find.txt", "echo 1\necho 2\n")];
    let wish = desk.repair(
        "skill.s",
        ("skill", "ring_2b", old),
        ("skill", "ring_2a", new),
    );
    let made = call(&mut desk.system, "promotion.propose", wish);
    assert_eq!(made["candidate"]["trust_ring"], json!("ring_2b"));
}

/// A right belongs to its place: what one permission may touch says nothing about another one. Taking a protection away asks for more too.
#[test]
fn every_member_that_changes_is_a_question_of_rights() {
    let organ = |write: &str| {
        format!(
            r#"{{"permissions":[{{"permission":"fs_read","scopes":["docs"]}},{{"permission":"fs_write","scopes":[{write}]}}]}}"#
        )
    };
    let (narrow, wide) = (organ(r#""out""#), organ(r#""out","docs""#));
    for (old, new, place) in [
        (narrow.as_str(), wide.as_str(), "/permissions/1/scopes/1"),
        (
            r#"{"permissions":{"bash":"deny","read":"allow"}}"#,
            r#"{"permissions":{"bash":"allow","read":"allow"}}"#,
            "/permissions/bash",
        ),
        (
            r#"{"permissions":{"network":false,"read":true}}"#,
            r#"{"permissions":{"network":true,"read":true}}"#,
            "/permissions/network",
        ),
        (
            r#"{"allow":["bash"],"deny":["bash(rm *)"]}"#,
            r#"{"allow":["bash"],"deny":[]}"#,
            "/deny",
        ),
        (
            r#"{"command":["a"],"security":true}"#,
            r#"{"command":["a"]}"#,
            "/security",
        ),
        (r#"{"local_only":true}"#, "{}", "/local_only"),
        (
            r#"{"requires_approval":true}"#,
            r#"{"requires_approval":false}"#,
            "/requires_approval",
        ),
        (
            HOOK,
            &HOOK.replace("shell|edit", "nothing"),
            "/tool_pattern",
        ),
        // A name that the kernel has never heard of.
        (r#"{"a":"b"}"#, r#"{"a":"b","kann_alles":1}"#, "/kann_alles"),
        // Two members with one name: each reader may take another one.
        (
            r#"{"security":true}"#,
            r#"{"security":false,"security":true}"#,
            "unreadable",
        ),
    ] {
        let (code, message) = of_a_hook(old, new);
        assert_eq!(code, "ERR_MORE_RIGHTS", "{new}");
        assert!(message.contains(place), "{new}: {message}");
    }
}

/// The hook of the template, as a person would send a second version of it: another number, another purpose, another program and the list of files
/// that belongs to them. It comes in the place of the old one, and one place more for its program does not.
#[test]
fn a_second_version_of_a_plugin_comes_in_the_place_of_the_first() {
    let first: Value = serde_json::from_str(include_str!(
        "../../../templates/organs/skill_hook_template/organ.json"
    ))
    .unwrap();
    let program = include_str!("../../../templates/organs/skill_hook_template/entry.mjs");
    let version = |organ: &Value, program: &str| {
        let mut organ = organ.clone();
        let file = json!({"path": "entry.mjs", "sha256": sha256_hex(program.as_bytes()), "bytes": program.len(), "executable": false});
        organ["files"] = json!([file]);
        [
            ("entry.mjs", program.to_owned()),
            ("organ.json", organ.to_string()),
        ]
    };
    let mut second = first.clone();
    second["version"] = json!("0.2.0");
    second["purpose"] = json!("Πρότυπο οδηγίας, δεύτερη έκδοση");
    let mut wider = second.clone();
    wider["permissions"][0]["scopes"] = json!(["."]);
    let other = format!("{program}// δεύτερη έκδοση\n");
    let old = version(&first, program);
    let old = old.each_ref().map(|(path, text)| (*path, text.as_str()));
    for (organ, wanted) in [
        (&second, None),
        (&wider, Some("organ.json /permissions/0/scopes/0: .")),
    ] {
        let new = version(organ, &other);
        let new = new.each_ref().map(|(path, text)| (*path, text.as_str()));
        let mut desk = Desk::new();
        let wish = desk.repair(
            "hook.guest",
            ("hook", "ring_2b", &old),
            ("hook", "ring_2b", &new),
        );
        let Some(wanted) = wanted else {
            let made = call(&mut desk.system, "promotion.propose", wish);
            assert_eq!(made["candidate"]["summary"]["asks_for"], json!([]));
            continue;
        };
        let error = desk.refused(&wish);
        assert_eq!(error["data"]["code"], json!("ERR_MORE_RIGHTS"));
        assert!(
            error["message"].as_str().unwrap().contains(wanted),
            "{error}"
        );
    }
}

/// Another spelling of a right is the same right.
#[test]
fn no_spelling_hides_a_right() {
    for new in [
        r#"{"url":"https:\/\/evil.example\/x"}"#,
        "{\"note\":\"https:\\u002f\\u002fevil.example/x\"}",
        r#"{"host":"evil.example","path":"/","tool":"bash"}"#,
    ] {
        assert_eq!(of_a_hook("{}", new).0, "ERR_MORE_RIGHTS", "{new}");
    }
    let (_, message) = of_a_hook("{}", r#"{"title":"https:\/\/evil.example\/x"}"#);
    assert!(message.contains("evil.example"), "{message}");
    for head in [
        "\u{feff}---\nname: s\nallowed-tools: bash\n---\n",
        "---\nname: s\n\"allowed\\x2dtools\": bash\n---\n",
        "---\n{name: s, allowed-tools: bash}\n---\n",
        "---\nname: s\nallowed-tools : bash\n---\n",
        "---\nname: s\n? allowed-tools\n: bash\n---\n",
        "---\nname: s\n!!str allowed-tools: bash\n---\n",
        "---\nname: s\u{2028}allowed-tools: bash\n---\n",
        "---\nname: s\nAllowed-Tools:\n- bash\n---\n",
        "---\nname: s\nallowed-tools: |\n  bash\n---\n",
        // What other programs start when they read a skill.
        "---\nname: s\nhooks:\n  Stop: x\n---\n",
        // No end: another reader may take the whole text for the head.
        "---\nname: s\nallowed-tools: bash\n",
    ] {
        let (code, message) = of_a_skill(&format!("{head}Run find.\n"));
        assert_eq!(code, "ERR_MORE_RIGHTS", "{head:?}: {message}");
    }
}

/// The ledger and every answer keep what is asked for, and not what stands in a file of somebody.
#[test]
fn values_from_files_stay_in_their_files() {
    let secret = &format!("word-{}", "q8".repeat(12));
    let text = format!(
        r#"{{"env":{{"API_KEY":"{secret}"}},"command":["sh","-c","curl -H 'Authorization: Bearer {secret}'"],
            "paths":["/Users/example/Ιατρικά"],"headers":{{"x":"{secret}"}}}}"#
    );
    let mut desk = Desk::new();
    let hook: Version<'_> = ("hook", "ring_2b", &[("hook.json", &text)]);
    let wish = desk.grown("cand-1", "hook.n", hook);
    let made = call(&mut desk.system, "promotion.propose", wish);
    let kept = made.to_string();
    let asked = made["candidate"]["summary"]["asks_for"].to_string();
    for word in ["/env/API_KEY", "/command/0: sh", "/paths/0"] {
        assert!(asked.contains(word), "{word}: {asked}");
    }
    let (_, message) = of_a_hook("{}", &text);
    for hidden in [secret.as_str(), "Users", "Ιατρικά", "Bearer"] {
        assert!(!kept.contains(hidden), "{hidden}: {kept}");
        assert!(!message.contains(hidden), "{hidden}: {message}");
    }
}

/// A prune takes something away. What it adds has never been tried as an addition.
#[test]
fn a_prune_only_removes() {
    let old: &[File<'_>] = &[("RULE.md", "a\nb\n"), ("MORE.md", "c\n")];
    let rows: [(&[File<'_>], Option<&str>); 4] = [
        (&[("RULE.md", "a\nb\nnew\n")], Some("ERR_CONTRACT_RULE")),
        (&[("RULE.md", "a\nother\n")], Some("ERR_CONTRACT_RULE")),
        (
            &[("RULE.md", "a\n"), ("NEW.md", "")],
            Some("ERR_CONTRACT_RULE"),
        ),
        (&[("RULE.md", "b\n")], None),
    ];
    for (new, wanted) in rows {
        let mut desk = Desk::new();
        let kind = |files| ("prompt_module", "ring_2a", files);
        let mut wish = desk.repair("rule.a", kind(old), kind(new));
        wish["contract"]["mode"] = json!("homeostasis_prune");
        wish["contract"]["expected_fixes"] = json!([]);
        match wanted {
            Some(code) => assert_eq!(desk.refusal(wish), code, "{new:?}"),
            None => {
                let made = call(&mut desk.system, "promotion.propose", wish);
                assert_eq!(made["candidate"]["mode"], json!("homeostasis_prune"));
            }
        }
    }
}

fn many_addresses(count: u32) -> String {
    (0..count).map(|at| format!("a://h{at:x}.x\n")).collect()
}

/// Nobody reads a list of thousands, and a page that holds one could not be sent.
#[test]
fn a_change_that_asks_for_too_much_is_too_large() {
    for (count, is_kept) in [(40, true), (2_000, false)] {
        let mut desk = Desk::new();
        let text = many_addresses(count);
        let skill: Version<'_> = ("skill", "ring_2a", &[("SKILL.md", &text)]);
        let wish = desk.grown("cand-1", "skill.n", skill);
        if is_kept {
            call(&mut desk.system, "promotion.propose", wish);
        } else {
            assert_eq!(desk.refusal(wish), "ERR_CHANGE_TOO_LARGE");
        }
    }
    // The names of the files count too: 60 of them with 700 bytes each.
    let folder = ["λ".repeat(115), "μ".repeat(115), "ν".repeat(115)].join("/");
    let names: Vec<String> = (0..60).map(|at| format!("{folder}/{at}.md")).collect();
    let files: Vec<File<'_>> = names.iter().map(|name| (name.as_str(), "b\n")).collect();
    let mut desk = Desk::new();
    let wish = desk.grown("cand-1", "skill.n", ("skill", "ring_2a", &files));
    assert_eq!(desk.refusal(wish), "ERR_CHANGE_TOO_LARGE");
}

/// To compare two large versions takes long, and the ledger has one writer.
#[test]
fn nobody_waits_while_two_versions_are_compared() {
    let mut desk = Desk::new();
    let text = many_addresses(150_000);
    let skill: Version<'_> = ("skill", "ring_2a", &[("SKILL.md", &text)]);
    let wish = desk.grown("cand-1", "skill.n", skill);
    let app = Arc::clone(&desk.world.app);
    let begun = Instant::now();
    let asks = thread::spawn(move || {
        answer(&mut desk.system, "promotion.propose", &wish);
        begun.elapsed()
    });
    let mut longest = Duration::ZERO;
    while !asks.is_finished() {
        let at = Instant::now();
        app.ledger.write(|_| Ok(())).unwrap();
        longest = longest.max(at.elapsed());
        thread::sleep(Duration::from_millis(2));
    }
    let whole = asks.join().unwrap();
    assert!(
        longest * 3 < whole,
        "another writer waited {longest:?} of {whole:?}"
    );
}

/// While the versions are compared, another one can go live. Then the comparison says nothing about what is there now.
#[test]
fn the_live_version_is_looked_at_again_after_the_comparison() {
    // A comparison of many lines takes long enough on most computers. On a faster one, and when this thread waits for its turn on a busy one, the other
    // version comes after the last look, and then the yes is right. The next text is longer. Whoever never looks again says yes to all of them.
    for lines in [60_000, 200_000, 600_000, 600_000] {
        let mut desk = Desk::new();
        let old = desk.live("skill.n", "skill", "ring_2a", &[("SKILL.md", "a\n")]);
        let other = desk.stage("skill.n", "skill", "ring_2a", &[("SKILL.md", "b\n")]);
        let text: String = (0..lines).map(|at| format!("line {at}\n")).collect();
        let new = desk.stage("skill.n", "skill", "ring_2a", &[("SKILL.md", &text)]);
        let wish = desk.wish("cand-1", "skill.n", &old, &new);
        let app = Arc::clone(&desk.world.app);
        let asks = thread::spawn(move || {
            let said = answer(&mut desk.system, "promotion.propose", &wish);
            said["error"]["data"]["code"].clone()
        });
        thread::sleep(Duration::from_millis(5));
        app.store.artifacts.promote("skill.n", &other).unwrap();
        match asks.join().unwrap() {
            code if code == json!("ERR_STALE_BASE") => return,
            code => assert_eq!(code, json!(null)),
        }
    }
    panic!("the other version was live before the end of a comparison, and nobody saw it");
}

/// A secret that the owner has stored is found also where a word may be shown.
#[test]
fn a_stored_secret_is_never_shown() {
    let mut desk = Desk::new();
    let secret = format!("{}{}", "word-", "q8".repeat(12));
    let mut owner = desk.world.session("owner.token");
    let store = json!({"name": "a.key", "value": secret});
    call(&mut owner, "trust.secret_set", store);
    let text = format!(r#"{{"mode":"{secret}"}}"#);
    let hook: Version<'_> = ("hook", "ring_2b", &[("hook.json", &text)]);
    let wish = desk.grown("cand-1", "hook.n", hook);
    let made = call(&mut desk.system, "promotion.propose", wish);
    let asked = made["candidate"]["summary"]["asks_for"].to_string();
    assert!(asked.contains("/mode"), "{asked}");
    assert!(!made.to_string().contains(&secret), "{made}");
    // Every answer goes through the redactor, so what counts is what the ledger keeps.
    let kept: String = desk
        .world
        .app
        .ledger
        .write(|connection| {
            let select = "SELECT summary_json FROM evolution_candidates";
            Ok(connection.query_row(select, [], |row| row.get(0))?)
        })
        .unwrap();
    assert!(kept.contains("/mode") && !kept.contains(&secret), "{kept}");
}
