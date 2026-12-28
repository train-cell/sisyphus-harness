//! What the self-upgrade engine may propose (plan §10.1 steps 3, 4 and 11, §10.6, H3): the kernel looks at the files itself, so nothing that the
//! engine, a model or a case says about a change can make a larger one of it.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::candidates::{File, wish};
use common::desk::Desk;
use common::in_process::{RUN, call, code};
use harness_ledger::budget::{self, Reservation};
use serde_json::{Value, json};

const RULE: &str = "# Συνέχεια\n\nΚράτα το έργο.\n";
const BETTER: &str = "# Συνέχεια\n\nΚράτα το έργο και τον κλάδο.\n";

/// A live rule and a better text for it.
fn with_a_better_rule() -> (Desk, Value) {
    let mut desk = Desk::new();
    let old = desk.live(
        "rule.follow-up",
        "prompt_module",
        "ring_2a",
        &[("RULE.md", RULE)],
    );
    let new = desk.stage(
        "rule.follow-up",
        "prompt_module",
        "ring_2a",
        &[("RULE.md", BETTER)],
    );
    let wish = desk.wish("cand-1", "rule.follow-up", &old, &new);
    (desk, wish)
}

#[test]
fn a_small_change_is_kept_whole_and_a_repeat_changes_nothing() {
    let (mut desk, wish) = with_a_better_rule();
    let made = call(&mut desk.system, "promotion.propose", wish.clone());
    let candidate = &made["candidate"];
    assert_eq!(candidate["status"], json!("staged"));
    // What the kernel has seen in the files, and not what anybody said.
    assert_eq!(
        candidate["summary"],
        json!({"files": ["RULE.md"], "lines": 2, "asks_for": []})
    );
    assert_eq!(
        (&candidate["artifact_type"], &candidate["trust_ring"]),
        (&json!("prompt_module"), &json!("ring_2a"))
    );
    assert_eq!(made["contract"], wish["contract"]);
    assert_eq!(made["economics"], wish["economics"]);
    assert_eq!(
        (&made["authors"], &made["reason"]),
        (&json!([]), &Value::Null)
    );

    // The answer of a repeat is the first one, also when the engine is off by now.
    desk.world.home.switches(false, false);
    assert_eq!(call(&mut desk.system, "promotion.propose", wish), made);
    let mut owner = desk.world.session("owner.token");
    let page = call(&mut owner, "promotion.candidates", json!({"limit": 10}));
    // The change has claimed nothing, so nothing was refused to it.
    let mut kept = made;
    let no_exemption = kept.as_object_mut().unwrap().remove("no_exemption");
    assert_eq!(no_exemption, Some(Value::Null));
    assert_eq!(
        page,
        json!({"items": [kept], "unreadable": [], "next_cursor": null})
    );
}

#[test]
fn what_was_rejected_is_known_again_in_other_letters() {
    let (mut desk, wish) = with_a_better_rule();
    call(&mut desk.system, "promotion.propose", wish.clone());
    let mut owner = desk.world.session("owner.token");
    let end = json!({"command_id": "cmd-no", "candidate_id": "cand-1", "reason": "Χάνει την αλλαγή έργου"});
    let rejected = call(&mut owner, "promotion.reject", end.clone());
    assert_eq!(rejected["reason"], json!("Χάνει την αλλαγή έργου"));
    assert_eq!(call(&mut owner, "promotion.reject", end), rejected);

    let shouted = BETTER.to_uppercase().replace(' ', "  ");
    let new = desk.stage(
        "rule.follow-up",
        "prompt_module",
        "ring_2a",
        &[("RULE.md", &shouted)],
    );
    let old = wish["baseline_sha256"].as_str().unwrap();
    let again = desk.wish("cand-2", "rule.follow-up", old, &new);
    let refused = code(&mut desk.system, "promotion.propose", again);
    assert_eq!(refused, "ERR_CHANGE_KNOWN");
    let status = json!({"limit": 10, "status": "rejected", "artifact_id": "rule.follow-up", "cluster_id": "case-1"});
    let page = call(&mut desk.system, "promotion.candidates", status);
    let kept = &page["items"][0];
    assert_eq!(kept["candidate"]["status"], rejected["status"]);
    assert_eq!(kept["reason"], rejected["reason"]);
}

#[test]
fn a_change_starts_from_what_is_live() {
    let (mut desk, wish) = with_a_better_rule();
    let nobody = "0".repeat(64);
    let new = wish["sha256"].as_str().unwrap().to_owned();
    let old = wish["baseline_sha256"].as_str().unwrap().to_owned();
    for (name, value, wanted) in [
        ("baseline_sha256", json!(new), "ERR_STALE_BASE"),
        ("baseline_sha256", Value::Null, "ERR_STALE_BASE"),
        ("sha256", json!(nobody), "ERR_NOT_FOUND"),
        // Nothing changes.
        ("sha256", json!(old), "ERR_CONTRACT_RULE"),
        ("artifact_id", json!("../rule"), "ERR_INVALID_INPUT"),
        ("trial_id", json!("trial-x"), "ERR_NOT_FOUND"),
    ] {
        let mut wrong = wish.clone();
        wrong[name] = value;
        assert_eq!(desk.refusal(wrong), wanted, "{name}");
    }
    // The live version has moved on.
    let artifacts = &desk.world.app.store.artifacts;
    artifacts.promote("rule.follow-up", &new).unwrap();
    assert_eq!(desk.refusal(wish), "ERR_STALE_BASE");
}

#[test]
fn a_repair_never_asks_for_more_than_there_was() {
    let mut desk = Desk::new();
    let skill = "---\nname: search\nallowed-tools: read\n---\n\nΨάξε.\n";
    let old = desk.live("skill.search", "skill", "ring_2b", &[("SKILL.md", skill)]);
    let more_tools = skill.replace("read", "read, bash");
    let an_address = skill.replace("Ψάξε.", "Ψάξε στο https://example.com/find.");
    let mut refused = |files: &[File<'_>], ring: &str| {
        let new = desk.stage("skill.search", "skill", ring, files);
        let wish = desk.wish("cand-1", "skill.search", &old, &new);
        assert_eq!(desk.refusal(wish), "ERR_MORE_RIGHTS", "{files:?}");
    };
    refused(&[("SKILL.md", &more_tools)], "ring_2b");
    refused(&[("SKILL.md", &an_address)], "ring_2b");
    // Text that becomes a program moves to another ring.
    let mut desk = Desk::new();
    let old = desk.live("skill.search", "skill", "ring_2a", &[("SKILL.md", skill)]);
    let files = [("SKILL.md", skill), ("find.sh", "echo 1\n")];
    let new = desk.stage("skill.search", "skill", "ring_2b", &files);
    let wish = desk.wish("cand-1", "skill.search", &old, &new);
    assert_eq!(desk.refusal(wish), "ERR_MORE_RIGHTS");
}

#[test]
fn nobody_proposes_a_change_of_the_judge_or_of_the_soul() {
    let mut desk = Desk::new();
    for path in [
        "policy/ability.json",
        "python/harness_eval/gate.py",
        "crates/harness-ledger/src/lib.rs",
        "packages/runtime/conftest.py",
    ] {
        let new = desk.stage("core.one", "core_code", "ring_1", &[(path, "x\n")]);
        let trial = desk.trial("core.one", "growth");
        let wish = wish("cand-1", "core.one", None, &new, &trial);
        assert_eq!(desk.refusal(wish), "ERR_RING0", "{path}");
    }
    let new = desk.stage("soul", "soul_module", "ring_2a", &[("SOUL.md", "x\n")]);
    let trial = desk.trial("soul", "growth");
    let wish = wish("cand-1", "soul", None, &new, &trial);
    assert_eq!(desk.refusal(wish), "ERR_DENIED");
}

#[test]
fn a_plugin_is_of_the_kind_and_the_ring_that_it_says() {
    let mut desk = Desk::new();
    let trial = desk.trial("tool.one", "growth");
    let mut refusal = |kind: &str, ring: &str, says: &str| {
        let new = desk.stage("tool.one", kind, ring, &[("organ.json", says)]);
        let ask = wish("cand-1", "tool.one", None, &new, &trial);
        desk.refusal(ask)
    };
    let says = |kind: &str, ring: &str| format!(r#"{{"kind": "{kind}", "ring": "{ring}"}}"#);
    for (kind, ring, says) in [
        // What the owner would take for a skill is code of the host.
        ("skill", "ring_2b", says("gateway", "ring_1")),
        ("skill", "ring_2b", says("gateway", "ring_2b")),
        ("mcp_policy", "ring_2b", says("toolpack", "ring_2a")),
        ("mcp_policy", "ring_1", says("toolpack", "ring_2b")),
        ("core_code", "ring_1", says("toolpack", "ring_1")),
        ("prompt_module", "ring_2a", says("skill_hook", "ring_2a")),
    ] {
        assert_eq!(refusal(kind, ring, &says), "ERR_CONTRACT_RULE", "{says}");
    }
    let mut kept = |kind: &str, ring: &str, says: &str| {
        let id = says.replace(|letter: char| !letter.is_ascii_lowercase(), "");
        let new = desk.stage(&id, kind, ring, &[("organ.json", says)]);
        let trial = desk.trial(&id, "growth");
        let ask = wish(&format!("cand-{id}"), &id, None, &new, &trial);
        let made = call(&mut desk.system, "promotion.propose", ask);
        assert_eq!(made["candidate"]["trust_ring"], ring, "{says}");
    };
    kept("skill", "ring_2a", &says("skill_hook", "ring_2a"));
    kept("mcp_policy", "ring_2b", &says("toolpack", "ring_2b"));
    kept("core_code", "ring_1", &says("backend", "ring_1"));
    // The kit says what is wrong with such a file.
    kept("mcp_policy", "ring_2b", "nothing of the kind");
}

#[test]
fn each_kind_of_change_has_its_own_switch() {
    let (mut desk, wish) = with_a_better_rule();
    for evolution in [false, true] {
        desk.world.home.switches(evolution, !evolution);
        if evolution {
            call(&mut desk.system, "promotion.propose", wish.clone());
        } else {
            assert_eq!(desk.refusal(wish.clone()), "ERR_EVOLUTION_OFF");
        }
    }
    desk.world.home.switches(true, true);
    let new = desk.stage("skill.new", "skill", "ring_2a", &[("SKILL.md", "Νέο\n")]);
    let trial = desk.trial("skill.new", "growth");
    desk.world.home.switches(true, false);
    let grown = common::candidates::wish("cand-2", "skill.new", None, &new, &trial);
    let refused = code(&mut desk.system, "promotion.propose", grown.clone());
    assert_eq!(refused, "ERR_GROWTH_OFF");
    desk.world.home.switches(false, true);
    let made = call(&mut desk.system, "promotion.propose", grown);
    assert_eq!(made["candidate"]["organ_kind"], json!("skill_hook"));
}

#[test]
fn a_model_without_a_measurement_proposes_nothing() {
    let (mut desk, mut wish) = with_a_better_rule();
    let model = json!({"provider_id": "local", "model_id": "qwen-3", "version": "rev-1", "quantization": "Q4"});
    wish["authors"] = json!([model]);
    assert_eq!(desk.refusal(wish.clone()), "ERR_ABILITY_LEVEL");
    // Nor does it help to leave its name out when it was asked in this trial.
    wish["authors"] = json!([]);
    let asked = Reservation {
        run_id: RUN.into(),
        attempt: 1,
        provider_id: "local".into(),
        tokens_high: 10,
        cost_usd_high: Some(0.0),
        turn: None,
        model_id: Some("qwen-3".into()),
    };
    budget::reserve(&desk.world.app.ledger, &asked).unwrap();
    assert_eq!(desk.refusal(wish), "ERR_CONTRACT_RULE");
}

#[test]
fn only_the_engine_proposes_and_a_worker_sees_nothing() {
    let (desk, wish) = with_a_better_rule();
    let mut worker = desk.world.worker();
    let mut owner = desk.world.session("owner.token");
    assert_eq!(
        code(&mut owner, "promotion.propose", wish.clone()),
        "ERR_DENIED"
    );
    let reject = json!({"command_id": "cmd-no", "candidate_id": "cand-1", "reason": "no"});
    for (method, ask) in [
        ("promotion.propose", wish),
        ("promotion.candidates", json!({"limit": 1})),
        ("promotion.reject", reject.clone()),
    ] {
        assert_eq!(code(&mut worker, method, ask), "ERR_DENIED", "{method}");
    }
    assert_eq!(
        code(&mut owner, "promotion.reject", reject),
        "ERR_NOT_FOUND"
    );
}

/// Plan §10.8, D57: the core has no version in the store. What it is stands in the checkout of the kernel, and here that is this repository.
#[test]
fn a_change_of_the_core_starts_from_the_checkout_of_the_kernel() {
    let mut desk = Desk::new();
    let path = "packages/runtime/src/clock.ts";
    let checkout = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let text = std::fs::read_to_string(checkout.join(path)).unwrap();
    let better = format!("{text}\n// Καλύτερα.\n");
    let core = |desk: &mut Desk, files: &[File<'_>]| {
        desk.stage("core.clock", "core_code", "ring_1", files)
    };
    let new = core(&mut desk, &[(path, &better)]);

    // Another text than the one that runs, also one that the engine has made live in the store.
    let other = core(&mut desk, &[(path, "export {};\n")]);
    let ask = desk.wish("cand-1", "core.clock", &other, &new);
    assert_eq!(desk.refusal(ask), "ERR_STALE_BASE");
    // A new file in a place where one stands is a change of that file, and says so.
    let trial = desk.trial("core.clock", "growth");
    let ask = wish("cand-1", "core.clock", None, &new, &trial);
    assert_eq!(desk.refusal(ask), "ERR_STALE_BASE");

    let old = core(&mut desk, &[(path, &text)]);
    // Tests come with a repair, and a new file of the core is no right. The person who merges it sees them in the summary.
    let test = "packages/runtime/test/clock-of-a-repair.test.ts";
    let new = core(
        &mut desk,
        &[(path, &better), (test, "// δες https://example.com\n")],
    );
    let ask = desk.wish("cand-1", "core.clock", &old, &new);
    let made = call(&mut desk.system, "promotion.propose", ask);
    let candidate = &made["candidate"];
    assert_eq!(candidate["trust_ring"], "ring_1");
    assert_eq!(candidate["summary"]["files"], json!([path, test]));
    let asked = json!(["address: example.com", format!("runs: {test}")]);
    assert_eq!(candidate["summary"]["asks_for"], asked);

    let files = [(
        "packages/runtime/src/nothing-of-this-name.ts",
        "export {};\n",
    )];
    let new = desk.stage("core.more", "core_code", "ring_1", &files);
    let trial = desk.trial("core.more", "growth");
    let ask = wish("cand-2", "core.more", None, &new, &trial);
    let made = call(&mut desk.system, "promotion.propose", ask);
    assert_eq!(made["candidate"]["trust_ring"], "ring_1");
}

/// A version of the core that somebody has made live in the store is no base, also when its text is the one that runs: then the change would be
/// one of a part, which no person merges. And files of a size without an end are not read while the ledger waits.
#[test]
fn a_change_of_the_core_starts_neither_from_the_store_nor_from_files_that_are_too_large() {
    let mut desk = Desk::new();
    let path = "packages/runtime/src/clock.ts";
    let checkout = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let text = std::fs::read_to_string(checkout.join(path)).unwrap();
    let better = format!("{text}\n// Καλύτερα.\n");
    let ask = desk.repair(
        "core.clock",
        ("core_code", "ring_1", &[(path, &text)]),
        ("core_code", "ring_1", &[(path, &better)]),
    );
    assert_eq!(desk.refusal(ask), "ERR_STALE_BASE");

    let half = "a".repeat((4 << 20) + 1);
    let large = [
        (path, &*half),
        ("packages/runtime/src/clock-too.ts", &*half),
    ];
    let old = desk.stage("core.large", "core_code", "ring_1", &large);
    let new = desk.stage("core.large", "core_code", "ring_1", &[(path, &better)]);
    let ask = desk.wish("cand-1", "core.large", &old, &new);
    assert_eq!(desk.refusal(ask), "ERR_CHANGE_TOO_LARGE");
}
