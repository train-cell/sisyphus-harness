//! What whoever proposes a change says about it (plan §10.1, §10.5, §10.6, J3): its cost, its result, its authors, its words, and that it is new.
//! The kernel believes only what it can look up. Every row here was accepted once.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::candidates::{File, wish, written};
use common::desk::{Desk, answer};
use common::in_process::{RUN, call, code};
use common::machine::{contract, ok, session, start_calm, submit};
use common::models::{EACH, measured, measured_as, suite};
use common::seen::{WRONG_TOOL, failed};
use common::{Client, Home};
use harness_ledger::ability::{self, NewExam};
use harness_ledger::budget::{self, Reservation};
use harness_ledger::{Clock, FixedClock, Ledger, RandomIds, SystemClock};
use serde_json::{Value, json};
use std::sync::Arc;

const KIND: (&str, &str) = ("prompt_module", "ring_2a");
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// A live rule and the call for a better one.
fn a_wish(desk: &mut Desk) -> Value {
    let (kind, ring) = KIND;
    let old: &[File<'_>] = &[("RULE.md", "a\n")];
    desk.repair(
        "rule.a",
        (kind, ring, old),
        (kind, ring, &[("RULE.md", "b\n")]),
    )
}

/// What was used in the run of a trial is in the ledger. What a change saves is not known before anybody has compared it.
#[test]
fn nobody_states_a_result_or_a_cost_below_what_was_spent() {
    let mut desk = Desk::new();
    let wish = a_wish(&mut desk);
    let spent = Reservation {
        run_id: RUN.into(),
        attempt: 1,
        provider_id: "local".into(),
        tokens_high: 500,
        cost_usd_high: Some(0.01),
        turn: None,
        model_id: None,
    };
    // What was used counts. What is only set aside is the most that the trial can cost.
    let ledger = &desk.world.app.ledger;
    let entry = budget::reserve(ledger, &spent).unwrap();
    budget::settle(ledger, &entry.entry_id, 0, Some(500), Some(0.01)).unwrap();
    let more = Reservation {
        attempt: 2,
        tokens_high: 9_000,
        ..spent
    };
    budget::reserve(ledger, &more).unwrap();
    for (name, value) in [
        ("measured_saving_30d_tokens", json!(1_000_000_000)),
        ("measured_saving_30d_usd", json!(5.0)),
        ("measured_saving_30d_minutes", json!(0.0)),
        ("trial_cost_tokens", json!(0)),
        ("trial_cost_tokens", json!(499)),
        ("trial_cost_usd", json!(0.009)),
        ("candidate_id", json!("cand-2")),
    ] {
        let mut wrong = wish.clone();
        wrong["economics"][name] = value.clone();
        assert_eq!(desk.refusal(wrong), "ERR_CONTRACT_RULE", "{name} {value}");
    }
    let mut wrong = wish.clone();
    wrong["economics"]["exempt_reason"] = json!("convenience");
    assert_eq!(desk.refusal(wrong), "ERR_SCHEMA_ENUM");
    let mut right = wish;
    right["economics"]["trial_cost_tokens"] = json!(500);
    right["economics"]["trial_cost_usd"] = json!(0.01);
    call(&mut desk.system, "promotion.propose", right);
}

/// What repairs something wrong need not pay for itself. The engine can say so, and only what has happened makes it true.
#[test]
fn a_change_need_not_pay_only_when_the_kernel_knows_what_went_wrong() {
    let mut desk = Desk::new();
    let (kind, ring) = KIND;
    for (id, part, is_known) in [("cand-1", "rule.a", false), ("cand-2", "rule.b", true)] {
        if is_known {
            for seq in [1, 2] {
                call(&mut desk.system, "ledger.record_telemetry", failed(seq));
            }
        }
        let old = desk.live(part, kind, ring, &[("RULE.md", "a\n")]);
        let new = desk.stage(part, kind, ring, &[("RULE.md", "b\n")]);
        let trial = desk.trial_for(WRONG_TOOL, part, "evolution");
        let mut ask = wish(id, part, Some(&old), &new, &trial);
        ask["cluster_id"] = json!(WRONG_TOOL);
        ask["economics"]["exempt_reason"] = json!("safety");
        let made = call(&mut desk.system, "promotion.propose", ask);
        let known = made["economics"].get("exempt_reason");
        assert_eq!(known, is_known.then_some(&json!("correctness")), "{made}");
        assert_eq!(made["no_exemption"].is_null(), is_known, "{made}");
    }
}

/// A person decides after these words, and goes back after these steps.
#[test]
fn a_contract_says_something_and_says_it_once() {
    let mut desk = Desk::new();
    let wish = a_wish(&mut desk);
    let fix = |task: &str, outcome: &str| json!({"task_id": task, "outcome": outcome});
    let step = |number: u32, action: &str| json!({"step": number, "action": action});
    for (name, value) in [
        ("weakness", json!(" \n")),
        ("change", json!("\u{200b}\u{3164}")),
        ("expected_fixes", json!([fix("x", " ")])),
        (
            "expected_fixes",
            json!([fix("x", "solved"), fix("x", "λύθηκε")]),
        ),
        ("expected_risks", json!([{"task_id": "x", "risk": "…"}])),
        ("undo", json!([step(1, "\u{a0}")])),
        ("undo", json!([step(2, "a"), step(2, "b")])),
    ] {
        let mut wrong = wish.clone();
        wrong["contract"][name] = value.clone();
        assert_eq!(desk.refusal(wrong), "ERR_CONTRACT_RULE", "{name} {value}");
    }
    call(&mut desk.system, "promotion.propose", wish);
}

/// Growing the same skill again under another name is the same idea.
#[test]
fn a_rejected_new_part_is_known_again_under_another_name() {
    let mut desk = Desk::new();
    let skill = |name: &str| format!("---\nname: {name}\ndescription: Βρίσκει.\n---\n\nΨάξε.\n");
    let (one, two) = (skill("one"), skill("two").replace("Ψάξε", "ΨΑΞΕ"));
    let first = desk.grown(
        "cand-1",
        "skill.one",
        ("skill", "ring_2a", &[("SKILL.md", &one)]),
    );
    call(&mut desk.system, "promotion.propose", first);
    let end = json!({"command_id": "no", "candidate_id": "cand-1", "reason": "δεν βοηθά"});
    call(&mut desk.system, "promotion.reject", end);
    let again = desk.grown(
        "cand-2",
        "skill.two",
        ("skill", "ring_2a", &[("SKILL.md", &two)]),
    );
    let refused = desk.refused(&again);
    assert_eq!(refused["data"]["code"], json!("ERR_CHANGE_KNOWN"));
    assert!(
        refused["message"].to_string().contains("cand-1"),
        "{refused}"
    );
}

/// One row that nobody can read says nothing about the others, and its artifact is not closed for good.
#[test]
fn a_damaged_proposal_is_named_and_can_be_ended() {
    // Refused, or its trial was over before anybody had tried it.
    for (is_untried, status) in [(false, "rejected"), (true, "undecided")] {
        ends_what_is_damaged(is_untried, status);
    }
}

fn ends_what_is_damaged(is_untried: bool, status: &str) {
    let (kind, ring) = KIND;
    for damage in [
        "UPDATE evolution_candidates SET authors_json = '[{' WHERE candidate_id = 'cand-a'",
        "UPDATE evolution_candidates SET authors_json = NULL WHERE candidate_id = 'cand-a'",
        "UPDATE evolution_candidates SET summary_json = '{' WHERE candidate_id = 'cand-a'",
        "DELETE FROM evolution_economics WHERE candidate_id = 'cand-a'",
        "DELETE FROM change_contracts WHERE candidate_id = 'cand-a'",
    ] {
        let mut desk = Desk::new();
        for (id, artifact) in [("cand-a", "rule.a"), ("cand-b", "rule.b")] {
            let rule = (kind, ring, &[("RULE.md", artifact)][..]);
            let wish = desk.grown(id, artifact, rule);
            call(&mut desk.system, "promotion.propose", wish);
        }
        let ledger = &desk.world.app.ledger;
        ledger
            .write(|tx| {
                tx.execute(damage, [])?;
                Ok(())
            })
            .unwrap();
        let all = json!({"limit": 10});
        let page = call(&mut desk.system, "promotion.candidates", all.clone());
        assert_eq!(page["items"].as_array().unwrap().len(), 1, "{damage}");
        assert_eq!(
            page["items"][0]["candidate"]["candidate_id"],
            json!("cand-b")
        );
        assert_eq!(page["unreadable"][0]["candidate_id"], json!("cand-a"));
        let named = &page["unreadable"][0];
        assert_eq!(named["status"], json!("staged"));
        assert_eq!(named["cluster_id"], json!("case-1"));
        assert_eq!(named["candidate_sha256"].as_str().unwrap().len(), 64);
        // The page after it is found too.
        let after = json!({"limit": 1, "cursor": "cand-a"});
        call(&mut desk.system, "promotion.candidates", after);
        let end = json!({"command_id": "no", "candidate_id": "cand-a", "reason": "χάλασε", "is_untried": is_untried});
        let ended = call(&mut desk.system, "promotion.reject", end);
        assert_eq!(
            ended,
            json!({"candidate_id": "cand-a", "status": status, "reason": "χάλασε"})
        );
        let over = json!({"limit": 10, "status": status});
        let page = call(&mut desk.system, "promotion.candidates", over);
        assert_eq!(page["unreadable"][0]["candidate_id"], json!("cand-a"));
        // Its place is free, and it is ended only once.
        let end = json!({"command_id": "no-2", "candidate_id": "cand-a", "reason": "χάλασε", "is_untried": is_untried});
        let refused = code(&mut desk.system, "promotion.reject", end);
        assert_eq!(refused, "ERR_INVALID_TRANSITION", "{damage}");
        let next = desk.grown("cand-c", "rule.a", (kind, ring, &[("RULE.md", "new")]));
        call(&mut desk.system, "promotion.propose", next);
    }
}

/// A name that looks like another one is none.
#[test]
fn a_file_with_a_sign_that_nobody_sees_is_not_stored() {
    let mut desk = Desk::new();
    for name in ["find.sh\u{200b}", "Οδηγός\u{202e}dm.hs"] {
        let files: &[File<'_>] = &[("SKILL.md", "a\n"), (name, "echo 1\n")];
        let manifest = written(&desk.world.home, "skill.s", "skill", "ring_2a", files);
        let ask = json!({"candidate": "skill.s", "manifest": manifest});
        let refused = answer(&mut desk.system, "store.stage_candidate", &ask);
        assert_eq!(
            refused["error"]["data"]["code"],
            json!("ERR_ARTIFACT_PATH"),
            "{name:?}"
        );
    }
}

fn nightly(client: &mut Client, run: &str) {
    let name = format!("sess-{run}");
    session(client, &name, "cron");
    let work = contract(run, &name, "/Users/example/p", json!({}));
    submit(client, work, json!({}));
}

fn ask_for_a_trial(client: &mut Client, command: &str, artifact: &str, case: &str) -> Value {
    let ask = json!({
        "command_id": command, "owner": "evolve", "locks": [{"kind": "artifact", "name": artifact}],
        "trial": {"cluster_id": case, "artifact_id": artifact, "part": "growth", "run_id": "run-n"},
    });
    let said = client.call("guards.acquire_lock", ask);
    let free = json!({"owner": "evolve", "locks": [{"kind": "artifact", "name": artifact}]});
    client.call("guards.release_lock", free);
    said
}

/// Three trials for a case are three, however its name is written.
#[test]
fn the_letters_of_a_case_are_no_other_case() {
    let home = Home::new();
    home.switches(true, true);
    let _kernel = start_calm(&home);
    let mut client = home.system();
    nightly(&mut client, "run-n");
    let rows = [
        ("case-1", None),
        ("Case-1", None),
        ("CASE-1", None),
        ("casE-1", Some("ERR_TRIAL_LIMIT")),
        ("case 1", Some("ERR_SCHEMA_PATTERN")),
        ("case-1\u{200b}", Some("ERR_SCHEMA_PATTERN")),
    ];
    for (at, (case, wanted)) in rows.into_iter().enumerate() {
        let (command, part) = (format!("t-{at}"), format!("rule.{at}"));
        let said = ask_for_a_trial(&mut client, &command, &part, case);
        let refused = said["error"]["data"]["code"].as_str();
        assert_eq!(refused, wanted, "{case:?}: {said}");
    }
}

/// A measurement of another version of the measured model begins, and has no result.
fn began(home: &Home, version: &str, clock: Arc<dyn Clock>) {
    let path = home.path().join("state/ledger.sqlite");
    let ledger = Ledger::open(&path, clock, Arc::new(RandomIds)).unwrap();
    let suite = suite();
    let exam = NewExam {
        exam_id: &format!("exam-{version}"),
        provider_id: "local",
        model_id: "qwen:27b",
        version,
        revision: Some(version),
        quantization: Some("Q4"),
        suite_sha256: suite["sha256"].as_str().unwrap(),
    };
    ledger
        .write(|tx| ability::begin_in(&ledger, tx, &exam))
        .unwrap();
}

/// The ledger knows which model was asked, and not in which version. So nobody takes the better one by its name.
#[test]
fn the_name_of_a_version_never_helps() {
    let home = Home::new();
    home.switches(true, true);
    let _kernel = start_calm(&home);
    let mut client = home.system();
    // The version of the month before is not in use any more, and other exercises are another ruler.
    let old = FixedClock::new(SystemClock.now_ms() - 31 * DAY_MS);
    began(&home, "rev-0", Arc::new(old));
    let other = "e".repeat(64);
    measured_as(&home, &mut client, "o", [0; 3], EACH, ("rev-o", &other));
    measured(&home, &mut client, "m", [EACH, EACH, 0]);
    nightly(&mut client, "run-n");
    let files: &[File<'_>] = &[("SKILL.md", "1\n")];
    let manifest = written(&home, "skill.x", "skill", "ring_2a", files);
    let new = manifest["sha256"].as_str().unwrap().to_owned();
    let stage = json!({"candidate": "skill.x", "manifest": manifest});
    ok(&mut client, "store.stage_candidate", stage);
    let trial = ask_for_a_trial(&mut client, "t-1", "skill.x", "case-1");
    let trial = trial["result"]["trial"]["trial_id"].as_str().unwrap();
    let by = |version: &str| {
        let mut wish = wish("cand-1", "skill.x", None, &new, trial);
        wish["command_id"] = json!(format!("propose-{version}"));
        wish["authors"] = json!([{"provider_id": "local", "model_id": "qwen:27b", "version": version, "quantization": "Q4"}]);
        wish
    };
    // A version that nobody has measured.
    let said = client.call("promotion.propose", by("rev-9"));
    assert_eq!(said["error"]["data"]["code"], json!("ERR_ABILITY_LEVEL"));
    // Its successor, which has shown nothing yet, could have been asked too.
    began(&home, "rev-2", Arc::new(SystemClock));
    let said = client.call("promotion.propose", by("rev-1"));
    assert_eq!(said["error"]["data"]["code"], json!("ERR_ABILITY_LEVEL"));
    assert!(
        said["error"]["message"].to_string().contains("rev-2"),
        "{said}"
    );
    let path = home.path().join("state/ledger.sqlite");
    let ledger = Ledger::open(&path, Arc::new(SystemClock), Arc::new(RandomIds)).unwrap();
    ledger
        .write(|tx| {
            tx.execute(
                "DELETE FROM ability_exams WHERE model_version = 'rev-2'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    // The same when the successor was measured and is not as good.
    let suite = suite();
    let ruler = suite["sha256"].as_str().unwrap();
    measured_as(&home, &mut client, "w", [3, 3, 3], EACH, ("rev-3", ruler));
    let said = client.call("promotion.propose", by("rev-1"));
    assert!(
        said["error"]["message"].to_string().contains("rev-3"),
        "{said}"
    );
    ledger
        .write(|tx| {
            tx.execute(
                "DELETE FROM ability_exams WHERE model_version = 'rev-3'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    ok(&mut client, "promotion.propose", by("rev-1"));
}
