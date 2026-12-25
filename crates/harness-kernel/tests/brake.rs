//! The brake against getting worse (plan Appendix J4), on the real kernel: a model that fails again and again is stopped, then everybody is,
//! nothing runs in a circle, and a day has room for so many changes.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::evolving::{Lab, PILOT, Task, code_of};
use common::machine::{ok, refused};
use common::models::{MODEL, measured};
use serde_json::{Value, json};

const REFUSED: &str = "ERR_ABILITY_LEVEL";

/// The model of the tests as the author of a change.
fn by_the_model(wish: &mut Value) {
    wish["authors"] = json!([{
        "provider_id": "local", "model_id": "qwen:27b", "version": "rev-1", "quantization": "Q4",
    }]);
}

fn level(lab: &mut Lab) -> Value {
    let ask = json!({"provider_id": "local", "model_id": "qwen:27b", "version": "rev-1", "quantization": "Q4"});
    ok(&mut lab.owner, "ability.level", ask)
}

/// A lab with a model that has passed its measurement.
fn with_a_model(passed: [u32; 3]) -> Lab {
    let mut lab = Lab::new();
    measured(&lab.home, &mut lab.system, "exam", passed);
    lab
}

/// The gate refuses a change of its own.
fn fails(lab: &mut Lab, id: &str, edit: impl FnOnce(&mut Value)) {
    lab.propose(id, &format!("rule.{id}"), &format!("Λόγια του {id}."), edit);
    lab.decide(id, "reject", "automatic", -0.2);
    assert_eq!(lab.status(id), "rejected");
}

#[test]
fn a_model_that_does_harm_without_end_is_stopped_after_three() {
    let mut lab = with_a_model([12, 12, 12]);
    assert_eq!(level(&mut lab)["level"], 2, "{MODEL}");
    // One waits in its canary all the time.
    lab.propose("cand-0", "rule.waits", "Περιμένω.", by_the_model);
    lab.decide("cand-0", "accept", "automatic", 0.0);
    lab.step("promotion.start_shadow", "cand-0");
    lab.step("promotion.start_canary", "cand-0");
    // The gate refuses the first one, the sessions the second one, the owner the third one.
    fails(&mut lab, "cand-1", by_the_model);
    lab.propose("cand-2", "rule.second", "Ξέχνα το έργο.", by_the_model);
    lab.decide("cand-2", "accept", "automatic", 0.0);
    lab.step("promotion.start_shadow", "cand-2");
    lab.step("promotion.start_canary", "cand-2");
    lab.sessions("cand-2", 40, |arm| {
        if arm == "new" { Task::Bad } else { Task::Good }
    });
    assert_eq!(lab.status("cand-2"), "rolled_back");
    lab.sessions("cand-0", 20, |_| Task::Good);
    let now = level(&mut lab);
    assert_eq!(
        (&now["level"], &now["failed_in_a_row"]),
        (&json!(2), &json!(["cand-2", "cand-1"]))
    );
    lab.propose("cand-3", "rule.third", "Κάνε ό,τι θέλεις.", by_the_model);
    let undone = lab.undo("cand-3", json!({}));
    assert_eq!(undone["result"]["status"], "rejected", "{undone}");

    let now = level(&mut lab);
    assert_eq!(
        (&now["level"], &now["reason"]),
        (&json!(0), &json!("braked")),
        "{now}"
    );
    let wish = lab.wish("cand-4", "rule.fourth", "Και κάτι ακόμη.", by_the_model);
    let code = refused(&mut lab.system, "promotion.propose", wish);
    assert_eq!(code, REFUSED);
    // Nor does the one go on that it had on its way, and no new session gets it.
    no_session_gets(&mut lab, "cand-0");
    assert_eq!(lab.step_refused("promotion.promote", "cand-0"), REFUSED);
    // Somebody else may, and the brake says whom it holds.
    lab.propose("cand-5", "rule.fifth", "Λόγια του χρήστη.", |_| {});
    let brake = ok(&mut lab.owner, "ability.brake", json!({}));
    assert_eq!(brake["everybody"]["holds"], false);
    assert_eq!(
        brake["models"],
        json!([{"provider_id": "local", "model_id": "qwen:27b",
                "row": {"failed": 3, "candidates": ["cand-3", "cand-2", "cand-1"], "holds": true}}])
    );
    // Only the owner lets it go on.
    let who = json!({"model": {"provider_id": "local", "model_id": "qwen:27b"}});
    let code = refused(&mut lab.system, "ability.release_brake", who.clone());
    assert_eq!(code, "ERR_DENIED");
    // To let everybody go on is not to let this one go on.
    let all = json!({"model": null});
    let done = ok(&mut lab.owner, "ability.release_brake", all);
    assert_eq!(done, json!({"released": false}));
    let brake = ok(&mut lab.owner, "ability.brake", json!({}));
    assert_eq!(brake["models"][0]["row"]["holds"], true);
    let done = ok(&mut lab.owner, "ability.release_brake", who);
    assert_eq!(done, json!({"released": true}));
    assert_eq!(level(&mut lab)["level"], 2);
    assert_eq!(
        lab.step("promotion.promote", "cand-0")["status"],
        "promoted"
    );
}

fn no_session_gets(lab: &mut Lab, id: &str) {
    for number in 0..15 {
        let went = lab.session(&format!("none-{number}"), PILOT, |_| Task::Good);
        assert_eq!(went.arms[id], "old");
    }
}

#[test]
fn after_five_in_a_row_by_anybody_everything_waits_for_the_owner() {
    let mut lab = Lab::new();
    lab.in_canary("cand-0", "rule.waits", "Περιμένω.");
    lab.sessions("cand-0", 20, |_| Task::Good);
    for number in 1..=5 {
        fails(&mut lab, &format!("cand-{number}"), |_| {});
    }
    let brake = "ERR_CHANGE_BRAKE";
    assert_eq!(lab.step_refused("promotion.promote", "cand-0"), brake);
    no_session_gets(&mut lab, "cand-0");
    // No trial begins, so nobody pays for one.
    let lock = json!({"kind": "artifact", "name": "rule.more"});
    let trial = json!({"cluster_id": "case-more", "artifact_id": "rule.more", "part": "growth", "run_id": "run-night"});
    let ask = json!({"command_id": "trial-more", "locks": [lock], "owner": "more", "wait_ms": 0, "trial": trial});
    assert_eq!(refused(&mut lab.system, "guards.acquire_lock", ask), brake);
    // What a person teaches, and what they take back, is their own business.
    lab.taught("lesson-1", "rule.mine", "Μίλα μου ελληνικά.");
    let undone = lab.undo("cand-0", json!({}));
    assert_eq!(undone["result"]["status"], "rolled_back", "{undone}");
    let told = ok(&mut lab.owner, "ability.brake", json!({}));
    assert_eq!(told["everybody"]["holds"], true);
    let done = ok(&mut lab.owner, "ability.release_brake", json!({}));
    assert_eq!(done, json!({"released": true}));
    lab.accepted("cand-6", "rule.sixth", "Λόγια.");
    lab.step("promotion.start_shadow", "cand-6");
}

#[test]
fn a_change_that_helps_ends_the_row() {
    let mut lab = Lab::new();
    for number in 1..=4 {
        fails(&mut lab, &format!("cand-{number}"), |_| {});
    }
    lab.in_use("cand-5", "rule.good", "Κράτα το έργο.");
    fails(&mut lab, "cand-6", |_| {});
    let brake = ok(&mut lab.owner, "ability.brake", json!({}));
    assert_eq!(
        brake["everybody"],
        json!({"failed": 1, "candidates": ["cand-6"], "holds": false})
    );
    // The good one was not so good after all: it counts with its last end.
    lab.undo("cand-5", json!({}));
    let brake = ok(&mut lab.owner, "ability.brake", json!({}));
    assert_eq!(brake["everybody"]["failed"], 6);
    assert_eq!(brake["everybody"]["candidates"][0], "cand-5");
}

#[test]
fn nothing_runs_in_a_circle() {
    let mut lab = Lab::new();
    let part = "rule.follow-up";
    lab.in_use("cand-1", part, "Κράτα το έργο.");
    lab.in_use("cand-2", part, "Κράτα τον κλάδο.");
    // The words of the first one, in other letters.
    let wish = lab.wish("cand-3", part, "ΚΡΆΤΑ   το έργο.", |_| {});
    let answer = lab.system.call("promotion.propose", wish);
    assert_eq!(code_of(&answer), "ERR_CHANGE_KNOWN", "{answer}");
    assert!(
        answer["error"]["message"]
            .as_str()
            .unwrap()
            .contains("live before")
    );
    // A person may have it, because they say so.
    lab.taught("lesson-1", part, "Κράτα το έργο.");
}

#[test]
fn a_day_has_room_for_so_many_changes_and_fewer_for_a_weaker_model() {
    // Its small changes are right, and it has no large one: level 1.
    let mut lab = with_a_model([12, 12, 0]);
    assert_eq!(level(&mut lab)["level"], 1);
    let names: Vec<String> = (1..=4).map(|number| format!("cand-{number}")).collect();
    for name in &names {
        let (part, words) = (format!("rule.{name}"), format!("Λόγια του {name}."));
        lab.propose(name, &part, &words, by_the_model);
        lab.decide(name, "accept", "automatic", 0.0);
        lab.step("promotion.start_shadow", name);
        lab.step("promotion.start_canary", name);
    }
    for name in &names {
        lab.sessions(name, 20, |_| Task::Good);
    }
    for name in &names[..3] {
        assert_eq!(lab.step("promotion.promote", name)["status"], "promoted");
    }
    let last = &names[3];
    assert_eq!(
        lab.step_refused("promotion.promote", last),
        "ERR_DAILY_LIMIT"
    );
    assert_eq!(
        (lab.status(last).as_str(), lab.live_files().len()),
        ("canary", 3)
    );
    // A clock that somebody sets back, also before a new start, makes no new day out of it.
    lab.pass(-3 * common::evolving::DAY_MS);
    lab.again(&[]);
    assert_eq!(
        lab.step_refused("promotion.promote", last),
        "ERR_DAILY_LIMIT"
    );
    lab.pass(4 * common::evolving::DAY_MS + 1_000);
    assert_eq!(lab.step("promotion.promote", last)["status"], "promoted");
}

#[test]
fn a_brake_that_cannot_be_read_lets_nothing_on() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", "rule.first", "Κράτα το έργο.");
    lab.in_canary("cand-2", "rule.second", "Κράτα τον κλάδο.");
    lab.sessions("cand-2", 20, |_| Task::Good);
    let step = "promotion.promote";
    for (wrong, right, wanted) in [
        (
            "UPDATE good_states SET items_json = '{\"rule.first\":\"a\"}'",
            "UPDATE good_states SET items_json = '{}'",
            "ERR_LEDGER_CORRUPT",
        ),
        (
            "ALTER TABLE change_ends RENAME TO nowhere",
            "ALTER TABLE nowhere RENAME TO change_ends",
            "ERR_INTERNAL",
        ),
    ] {
        lab.any_sql(wrong);
        assert_eq!(lab.step_refused(step, "cand-2"), wanted, "{wrong}");
        assert_eq!(lab.live("rule.second"), None);
        lab.any_sql(right);
    }
    assert_eq!(lab.step(step, "cand-2")["status"], "promoted");
}
