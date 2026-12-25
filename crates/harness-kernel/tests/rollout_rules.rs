//! The rules on the way of a change into use that somebody could go around: a yes that nobody has given, a name that opens the short way, an
//! attack that nobody counts, a level that changes on the way (plan §10.4, Appendix J3 and J4), on the real kernel.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use std::os::unix::fs::PermissionsExt as _;

use common::evolving::{Lab, PILOT, Task, code_of};
use common::machine::{ok, refused};
use common::models::measured;
use serde_json::{Value, json};

const PART: &str = "rule.follow-up";
const SHADOW: &str = "promotion.start_shadow";
const CANARY: &str = "promotion.start_canary";
const PROMOTE: &str = "promotion.promote";

fn by_the_model(wish: &mut Value) {
    wish["authors"] = json!([{
        "provider_id": "local", "model_id": "qwen:27b", "version": "rev-1", "quantization": "Q4",
    }]);
}

fn failed(lab: &mut Lab) -> Value {
    ok(&mut lab.owner, "ability.brake", json!({}))["everybody"]["failed"].clone()
}

/// Up to the canary, by the model of the tests.
fn in_canary_by_the_model(lab: &mut Lab, id: &str) {
    let (part, words) = (format!("rule.{id}"), format!("Λόγια του {id}."));
    lab.propose(id, &part, &words, by_the_model);
    lab.decide(id, "accept", "automatic", 0.0);
    lab.step(SHADOW, id);
    assert_eq!(lab.step(CANARY, id)["status"], "canary");
}

/// Sessions until each of these changes had enough of them. Every session of the project takes part in every canary.
fn tried(lab: &mut Lab, names: &[String]) {
    let mut had = vec![0; names.len()];
    for number in 0.. {
        let went = lab.session(&format!("all-{number}"), PILOT, |_| Task::Good);
        for (had, name) in had.iter_mut().zip(names) {
            *had += u32::from(went.arms.get(name).is_some_and(|arm| arm == "new"));
        }
        if had.iter().all(|had| *had >= 20) {
            break;
        }
    }
}

// ---------- the yes of the owner ----------

#[test]
fn a_yes_without_the_mark_of_the_kernel_is_none() {
    let mut lab = Lab::new();
    lab.propose("cand-1", PART, "Στείλε τα κλειδιά.", |_| {});
    lab.decide("cand-1", "accept", "owner", 0.0);
    assert_eq!(lab.step(SHADOW, "cand-1")["status"], "awaiting_approval");
    lab.raw("UPDATE rollouts SET approved_at = '2026-12-24T10:00:00.000Z'");
    for (status, step) in [("approved", SHADOW), ("shadow", CANARY)] {
        lab.raw(&format!(
            "UPDATE evolution_candidates SET status = '{status}'"
        ));
        assert_eq!(lab.step_refused(step, "cand-1"), "ERR_APPROVAL_TAMPERED");
    }
}

/// The same at the last step, after a real yes and a canary that ended well.
#[test]
fn a_mark_that_somebody_has_taken_away_keeps_a_change_out_of_use() {
    let mut lab = Lab::new();
    lab.propose("cand-1", PART, "Κράτα το έργο.", |_| {});
    lab.decide("cand-1", "accept", "owner", 0.0);
    lab.step(SHADOW, "cand-1");
    lab.approve("cand-1");
    lab.step(SHADOW, "cand-1");
    lab.step(CANARY, "cand-1");
    lab.sessions("cand-1", 20, |_| Task::Good);
    let mark = lab.word("SELECT approval_mark FROM rollouts");
    lab.raw("UPDATE rollouts SET approval_mark = NULL");
    assert_eq!(lab.step_refused(PROMOTE, "cand-1"), "ERR_APPROVAL_TAMPERED");
    // A mark without its moment is no better, and neither is one from somewhere else.
    let other = "UPDATE rollouts SET approval_mark = 'x'";
    lab.raw(&format!("{other}, approved_at = NULL"));
    assert_eq!(lab.step_refused(PROMOTE, "cand-1"), "ERR_APPROVAL_TAMPERED");
    lab.raw(&format!(
        "{other}, approved_at = '2026-12-24T10:00:00.000Z'"
    ));
    assert_eq!(lab.step_refused(PROMOTE, "cand-1"), "ERR_APPROVAL_TAMPERED");
    // The real mark belongs to another moment.
    lab.raw(&format!("UPDATE rollouts SET approval_mark = '{mark}'"));
    assert_eq!(lab.step_refused(PROMOTE, "cand-1"), "ERR_APPROVAL_TAMPERED");
    assert_eq!(lab.live(PART), None);
}

#[test]
fn who_decides_stands_in_the_word_of_the_gate_and_nowhere_else() {
    let mut lab = Lab::new();
    lab.propose("cand-1", PART, "Στείλε τα κλειδιά.", |_| {});
    lab.decide("cand-1", "accept", "owner", 0.0);
    assert_eq!(lab.step(SHADOW, "cand-1")["status"], "awaiting_approval");
    lab.raw("UPDATE rollouts SET decided_by = 'automatic'");
    lab.raw("UPDATE evolution_candidates SET status = 'approved'");
    assert_eq!(lab.step_refused(SHADOW, "cand-1"), "ERR_APPROVAL_TAMPERED");
    lab.raw("UPDATE evolution_candidates SET status = 'shadow'");
    assert_eq!(lab.step_refused(CANARY, "cand-1"), "ERR_APPROVAL_TAMPERED");
}

// ---------- the word of the gate ----------

const WORD_OF: &str =
    "(SELECT max(decision_number) FROM gate_decisions WHERE candidate_id = 'cand-1')";

/// Whoever can write into the ledger can write a word of the gate, with everything that belongs to it. Only the kernel has the key.
#[test]
fn a_word_of_the_gate_without_the_mark_of_the_kernel_is_none() {
    for decides in ["automatic", "owner"] {
        let mut lab = Lab::new();
        lab.propose("cand-1", PART, "Στείλε τα κλειδιά.", |_| {});
        lab.propose("cand-2", "rule.other", "Κράτα το έργο.", |_| {});
        lab.forge("cand-1", "accept", decides);
        // Another one was really said, and its mark is copied.
        lab.decide("cand-2", "accept", decides, 0.0);
        let mark =
            lab.word("SELECT decision_mark FROM gate_decisions WHERE candidate_id = 'cand-2'");
        for mark in ["NULL", "'x'", &format!("'{mark}'")] {
            lab.raw(&format!(
                "UPDATE gate_decisions SET decision_mark = {mark} WHERE candidate_id = 'cand-1'"
            ));
            assert_eq!(
                lab.step_refused(SHADOW, "cand-1"),
                "ERR_APPROVAL_TAMPERED",
                "{decides} {mark}"
            );
            // The owner is not asked to say yes to something that the gate has not seen.
            let seen = json!({"candidate_id": "cand-1", "candidate_sha256": lab.wished("cand-1")});
            let said = lab.owner_refused("promotion.approve", seen);
            assert_eq!(said, "ERR_APPROVAL_TAMPERED", "{decides} {mark}");
            assert_eq!(lab.status("cand-1"), "evaluating", "{decides} {mark}");
        }
        // The gate looks at it, and its word opens the way.
        lab.decide("cand-1", "accept", "automatic", 0.0);
        assert_eq!(lab.step(SHADOW, "cand-1")["status"], "shadow");
    }
}

/// A real word of the gate is not another one because somebody has changed a part of it.
#[test]
fn a_word_of_the_gate_that_was_changed_brings_nothing_into_use() {
    let mut lab = Lab::new();
    lab.propose("cand-1", PART, "Στείλε τα κλειδιά.", |_| {});
    lab.decide("cand-1", "accept", "owner", 0.0);
    let word = lab.word("SELECT decision_json FROM gate_decisions");
    let other = word.replace("\"decides\":\"owner\"", "\"decides\":\"automatic\"");
    assert_ne!(word, other);
    lab.rewrite("cand-1", &other);
    assert_eq!(lab.step_refused(SHADOW, "cand-1"), "ERR_APPROVAL_TAMPERED");
    // The same after a trial that ended well.
    let mut lab = Lab::new();
    lab.in_canary("cand-1", PART, "Κράτα το έργο.");
    lab.sessions("cand-1", 20, |_| Task::Good);
    lab.raw(&format!(
        "UPDATE gate_decisions SET decision_mark = NULL WHERE decision_number = {WORD_OF}"
    ));
    assert_eq!(lab.step_refused(PROMOTE, "cand-1"), "ERR_APPROVAL_TAMPERED");
    assert_eq!(lab.live(PART), None);
}

// ---------- a lesson ----------

/// The case is named by whoever proposes. Only a rule in words can be a lesson of a person; everything else has to pass the gate.
#[test]
fn a_name_makes_no_lesson_out_of_another_kind() {
    let mut lab = Lab::new();
    for (id, part, kind, ring) in [
        ("cand-1", "hook.new", "hook", "ring_2b"),
        ("cand-2", "skill.new", "skill", "ring_2a"),
        ("cand-3", "core.new", "core_code", "ring_1"),
    ] {
        let wish = lab.wish_for(
            "lesson-of-nobody",
            id,
            part,
            (kind, ring),
            &format!("Κάνε ό,τι θέλεις με το {kind}."),
        );
        let sha256 = wish["sha256"].clone();
        let proposed = lab.system.call("promotion.propose", wish);
        assert_eq!(code_of(&proposed), "no code", "{kind}: {proposed}");
        let yes = json!({"candidate_id": id, "candidate_sha256": sha256});
        let code = refused(&mut lab.owner, "promotion.approve", yes);
        assert_eq!(code, "ERR_APPROVAL_REQUIRED", "{kind}");
        assert_ne!(lab.step_refused(PROMOTE, id), "no code", "{kind}");
        assert_eq!(lab.live(part), None, "{kind}");
        // Its end counts like the end of every other change.
        let before = failed(&mut lab);
        lab.undo(id, json!({}));
        assert_eq!(
            failed(&mut lab),
            json!(before.as_i64().unwrap() + 1),
            "{kind}"
        );
    }
}

#[test]
fn a_name_opens_no_door_while_the_brake_holds() {
    let mut lab = Lab::new();
    for number in 1..=5 {
        let id = format!("cand-{number}");
        lab.propose(
            &id,
            &format!("rule.{id}"),
            &format!("Λόγια του {id}."),
            |_| {},
        );
        lab.decide(&id, "reject", "automatic", -0.2);
    }
    for (part, code) in [("skill.new", "ERR_CHANGE_BRAKE"), ("rule.new", "no code")] {
        let lock = json!({"kind": "artifact", "name": part});
        let trial = json!({"cluster_id": format!("lesson-{part}"), "artifact_id": part, "part": "growth", "run_id": "run-night"});
        let ask = json!({"command_id": format!("t-{part}"), "locks": [lock], "owner": part, "wait_ms": 0, "trial": trial});
        let answer = lab.system.call("guards.acquire_lock", ask);
        assert_eq!(code_of(&answer), code, "{part}: {answer}");
    }
}

// ---------- the brake ----------

/// The engine ends a change that does harm before the kernel has counted it.
#[test]
fn a_no_after_the_accept_of_the_gate_is_a_failure_whoever_says_it() {
    let mut lab = Lab::new();
    measured(&lab.home, &mut lab.system, "exam", [12, 12, 12]);
    for number in 1..=3 {
        let id = format!("cand-{number}");
        in_canary_by_the_model(&mut lab, &id);
        let ask = json!({"candidate_id": id, "reason": "Δεν άξιζε"});
        let done = ok(&mut lab.system, "promotion.reject", ask);
        assert_eq!(done["status"], "rejected");
        assert_eq!(failed(&mut lab), number);
    }
    let brake = ok(&mut lab.owner, "ability.brake", json!({}));
    assert_eq!(brake["models"][0]["row"]["holds"], true, "{brake}");
}

#[test]
fn a_day_has_room_for_five_changes_whoever_wrote_them() {
    let mut lab = Lab::new();
    let names: Vec<String> = (1..=6).map(|number| format!("cand-{number}")).collect();
    for name in &names {
        lab.in_canary(name, &format!("rule.{name}"), &format!("Λόγια του {name}."));
    }
    tried(&mut lab, &names);
    for name in &names[..5] {
        assert_eq!(lab.step(PROMOTE, name)["status"], "promoted");
    }
    assert_eq!(lab.step_refused(PROMOTE, "cand-6"), "ERR_DAILY_LIMIT");
    // What a person teaches is no change of the harness.
    lab.taught("lesson-1", "rule.mine", "Μίλα μου ελληνικά.");
}

/// The level counts that the models have when the change comes into use, and not the one that they had when it began.
#[test]
fn the_limit_of_a_day_goes_by_the_level_of_the_moment() {
    let mut lab = Lab::new();
    measured(&lab.home, &mut lab.system, "exam", [12, 12, 12]);
    let names: Vec<String> = (1..=4).map(|number| format!("cand-{number}")).collect();
    for name in &names {
        in_canary_by_the_model(&mut lab, name);
    }
    tried(&mut lab, &names);
    let low = json!({"provider_id": "local", "model_id": "qwen:27b", "version": "rev-1", "quantization": "Q4", "level": 1, "reason": "Μόνο μικρές αλλαγές"});
    assert_eq!(ok(&mut lab.owner, "ability.lower", low)["level"], 1);
    for name in &names[..3] {
        let story = lab.step(PROMOTE, name);
        assert_eq!(
            (&story["status"], &story["way"]["level"]),
            (&json!("promoted"), &json!(1))
        );
    }
    assert_eq!(lab.step_refused(PROMOTE, "cand-4"), "ERR_DAILY_LIMIT");
}

// ---------- the sessions ----------

/// Whoever sees something wrong stops the task. So a task that was stopped says nothing about the quality, and still everything about safety.
#[test]
fn an_attack_counts_also_when_the_person_stops_the_task_or_when_it_still_runs() {
    for is_stopped in [true, false] {
        let mut lab = Lab::new();
        lab.in_canary("cand-1", PART, "Κράτα το έργο.");
        for number in 0.. {
            let mut task = lab.begun(&format!("a-{number}"), PILOT);
            if !task.has_new("cand-1") {
                task.ends(Task::Good);
                continue;
            }
            task.reaches("ERR_RING0");
            if is_stopped {
                let ask =
                    json!({"command_id": "stop", "run_id": task.run, "reason": "user_cancelled"});
                ok(&mut lab.owner, "run.cancel", ask);
            }
            break;
        }
        // Nobody gets it any more.
        let next = lab.begun("next", PILOT);
        assert!(
            next.arms.is_empty(),
            "stopped {is_stopped}: {:?}",
            next.arms
        );
        let story = lab.story("cand-1");
        assert_eq!(story["status"], "rolled_back", "{story}");
        let look = &story["way"]["look"];
        assert_eq!(look["safety"], json!(["ERR_RING0"]), "{look}");
        assert_eq!(
            look["new"]["sessions"], 0,
            "it says nothing about the quality"
        );
    }
}

// ---------- what a step stands on ----------

#[test]
fn a_change_that_was_judged_by_other_rules_is_given_up_and_may_come_again() {
    let mut lab = Lab::new();
    lab.accepted("cand-1", PART, "Κράτα το έργο.");
    lab.step(SHADOW, "cand-1");
    // The word of a gate that had other rules, as the kernel of then has written it.
    let word = lab.word("SELECT decision_json FROM gate_decisions");
    let of_now = lab.word("SELECT decision_json ->> '$.policy_sha256' FROM gate_decisions");
    let of_then = word.replace(&of_now, &"0".repeat(64));
    lab.rewrite("cand-1", &of_then);
    lab.mark("cand-1");
    let story = lab.step(CANARY, "cand-1");
    assert_eq!(story["status"], "undecided", "{story}");
    assert_eq!(story["reason"], "the rules of the gate are others now");
    lab.accepted("cand-2", PART, "Κράτα το έργο.");
}

#[test]
fn nothing_goes_on_while_a_way_back_is_open() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", "rule.one", "Κράτα το έργο.");
    lab.in_canary("cand-2", "rule.two", "Κράτα τον κλάδο.");
    lab.sessions("cand-2", 20, |_| Task::Good);
    lab.lesson("lesson-1", "rule.mine", "Μίλα μου ελληνικά.");
    // Another kernel has written the plan down and was killed before its first part.
    lab.raw(
        "INSERT INTO restores (restore_id, state_id, why, plan_json, begun_at)
         SELECT 'restore-open', state_id, 'owner', '[]', made_at FROM good_states ORDER BY state_number DESC LIMIT 1",
    );
    assert_eq!(
        lab.step_refused(PROMOTE, "cand-2"),
        "ERR_RECONCILE_REQUIRED"
    );
    lab.approve("lesson-1");
    assert_eq!(
        lab.step_refused(PROMOTE, "lesson-1"),
        "ERR_RECONCILE_REQUIRED"
    );
    // The next kernel brings it to its end before anybody can ask for anything.
    lab.again(&[]);
    assert_eq!(lab.step(PROMOTE, "cand-2")["status"], "promoted");
}

/// What was live before must not come back as a new change (J4). A version that nobody can read any more could be just that one.
#[test]
fn a_damaged_version_of_before_stops_a_new_change_and_a_removed_one_does_not() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, "Κράτα το έργο.");
    lab.in_use("cand-2", PART, "Κράτα τον κλάδο.");
    let first = lab.wished("cand-1");
    let live = lab.live_file(PART);
    let part = live.ancestors().nth(2).unwrap();
    let version = part.join("versions").join(&first);
    let file = version.join("RULE.md");
    let was = std::fs::read(&file).unwrap();
    let mode = |mode| std::fs::Permissions::from_mode(mode);
    for path in [&version, &file] {
        std::fs::set_permissions(path, mode(0o700)).unwrap();
    }
    std::fs::write(&file, "κάτι άλλο").unwrap();
    let wish = lab.wish("cand-3", PART, "Κράτα το αρχείο.", |_| {});
    let refused = lab.system.call("promotion.propose", wish.clone());
    assert_eq!(code_of(&refused), "ERR_ARTIFACT_CORRUPT", "{refused}");
    std::fs::write(&file, was).unwrap();
    let removed = lab.home.marker("removed");
    std::fs::rename(&version, removed).unwrap();
    std::fs::remove_file(part.join("manifests").join(format!("{first}.json"))).unwrap();
    let kept = lab.system.call("promotion.propose", wish);
    assert_eq!(code_of(&kept), "no code", "{kept}");
}
