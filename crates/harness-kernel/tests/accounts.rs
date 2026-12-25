//! What the changes of the harness cost and save, on the real kernel (plan §10.5): `promotion.accounts`, `promotion.go_on`, and the pause after a
//! month that has cost more than it saved.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::evolving::{DAY_MS, Lab, PILOT, Task, code_of};
use common::machine::{ok, refused};
use common::seen::{WRONG_TOOL, failed};
use serde_json::{Value, json};

const NEGATIVE: &str = "ERR_MONTH_NEGATIVE";

fn accounts(lab: &mut Lab) -> Value {
    ok(&mut lab.system, "promotion.accounts", json!({"limit": 50}))
}

/// A month after a trial that has brought nothing.
fn after_a_bad_month() -> Lab {
    let mut lab = Lab::new();
    assert!(
        lab.trial("case-first", "rule.first")
            .get("result")
            .is_some()
    );
    lab.compares("run-compare", 900);
    // Nothing is judged before a month has passed.
    lab.pass(29 * DAY_MS);
    assert!(
        lab.trial("case-second", "rule.second")
            .get("result")
            .is_some()
    );
    lab.pass(DAY_MS);
    lab
}

#[test]
fn after_a_month_that_cost_more_than_it_saved_no_trial_begins_by_itself() {
    let mut lab = after_a_bad_month();
    let refusal = lab.trial("case-third", "rule.third");
    assert_eq!(code_of(&refusal), NEGATIVE);
    let told = accounts(&mut lab);
    assert_eq!(told["pause"]["month"]["result"], -900);
    // The day of the trial is no longer among the last 30, and the month in which it was counts until now.
    let month = &told["since_last_costs"];
    assert_eq!(
        month["spent"],
        json!({"tokens": 900, "cost_usd": 0, "is_cost_known": true})
    );
    assert_eq!(
        (&month["measure"], &month["result"]),
        (&json!("tokens"), &json!(-900))
    );
    let trials = told["accounts"].as_array().unwrap();
    let cases: Vec<&Value> = trials.iter().map(|one| &one["cluster_id"]).collect();
    assert_eq!(
        cases,
        ["case-second", "case-first"],
        "the refused one is none"
    );
    // It holds after a restart, for a month in which nothing was tried has saved nothing.
    lab.pass(80 * DAY_MS);
    lab.again(&[]);
    assert_eq!(code_of(&lab.trial("case-third", "rule.third")), NEGATIVE);
    assert_eq!(accounts(&mut lab)["last_30_days"]["result"], 0);
}

#[test]
fn a_trial_that_has_begun_goes_on() {
    let mut lab = Lab::new();
    let lock = json!({"kind": "artifact", "name": "rule.first"});
    let trial = json!({"cluster_id": "case-first", "artifact_id": "rule.first", "part": "growth", "run_id": "run-night"});
    let ask = json!({"command_id": "wants-it", "locks": [lock], "owner": "engine", "wait_ms": 0, "trial": trial});
    let begun = ok(&mut lab.system, "guards.acquire_lock", ask.clone());
    lab.compares("run-compare", 900);
    lab.pass(31 * DAY_MS);
    assert_eq!(code_of(&lab.trial("case-other", "rule.other")), NEGATIVE);
    let again = ok(&mut lab.system, "guards.acquire_lock", ask);
    assert_eq!(again["trial"], begun["trial"]);
}

#[test]
fn what_a_person_wants_goes_on_and_only_their_word_ends_the_pause() {
    let mut lab = after_a_bad_month();
    assert_eq!(code_of(&lab.trial("case-third", "rule.third")), NEGATIVE);
    // What repairs something wrong need not pay, and still it does not begin by itself.
    for seq in [1, 2] {
        ok(&mut lab.system, "ledger.record_telemetry", failed(seq));
    }
    let repair = lab.trial(WRONG_TOOL, "rule.repair");
    assert_eq!(code_of(&repair), NEGATIVE);
    // The name of a lesson is not enough: nobody has taught this one.
    let named = lab.trial("lesson-anything", "rule.anything");
    assert_eq!(code_of(&named), NEGATIVE);
    // What they teach is their own business.
    lab.taught("lesson-1", "rule.mine", "Μίλα μου ελληνικά.");
    // The engine cannot give itself the word.
    for ask in [json!({}), json!({"cluster_id": "case-third"})] {
        assert_eq!(
            refused(&mut lab.system, "promotion.go_on", ask),
            "ERR_DENIED"
        );
    }
    // One case: one trial, and nothing else.
    let wish = json!({"cluster_id": "case-third"});
    assert_eq!(
        ok(&mut lab.owner, "promotion.go_on", wish),
        json!({"ended": null})
    );
    assert_eq!(code_of(&lab.trial("case-fourth", "rule.fourth")), NEGATIVE);
    let admitted = lab.trial("case-third", "rule.third");
    assert_eq!(
        admitted["result"]["trial"]["cluster_id"], "case-third",
        "{admitted}"
    );
    lab.pass(2 * DAY_MS);
    assert_eq!(code_of(&lab.trial("case-third", "rule.third")), NEGATIVE);
    // The word for everything.
    let ended = ok(
        &mut lab.owner,
        "promotion.go_on",
        json!({"cluster_id": null}),
    );
    assert_eq!(ended["ended"]["month"]["result"], -900);
    assert!(
        lab.trial("case-fourth", "rule.fourth")
            .get("result")
            .is_some()
    );
    assert_eq!(
        ok(&mut lab.owner, "promotion.go_on", json!({})),
        json!({"ended": null})
    );
    assert_eq!(accounts(&mut lab)["pause"], Value::Null);
}

#[test]
fn a_word_for_one_trial_is_used_up_by_the_next_one_also_when_nothing_waits() {
    let mut lab = Lab::new();
    let wish = json!({"cluster_id": "case-first"});
    ok(&mut lab.owner, "promotion.go_on", wish);
    assert!(
        lab.trial("CASE-first", "rule.first")
            .get("result")
            .is_some()
    );
    lab.compares("run-compare", 900);
    lab.pass(31 * DAY_MS);
    // The word was for the trial of last month. This one would spend again after a month that did not pay.
    assert_eq!(code_of(&lab.trial("case-first", "rule.first")), NEGATIVE);
}

#[test]
fn a_pause_that_nobody_can_read_is_named_and_the_owner_gets_out_of_it() {
    let mut lab = after_a_bad_month();
    assert_eq!(code_of(&lab.trial("case-third", "rule.third")), NEGATIVE);
    let troubles = |lab: &mut Lab| {
        let health = ok(&mut lab.system, "kernel.health", json!({}));
        health["troubles"].as_array().unwrap().clone()
    };
    assert_eq!(troubles(&mut lab), [] as [Value; 0]);
    lab.raw("UPDATE economy_pauses SET month_json = '{\"from_utc\": 3}'");
    // The kernel does not take it for a yes, and it says how to get out.
    assert_eq!(code_of(&lab.trial("case-third", "rule.third")), NEGATIVE);
    let told = troubles(&mut lab);
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0]["code"], "ERR_LEDGER_CORRUPT");
    assert!(told[0]["detail"].as_str().unwrap().contains("evolve go-on"));
    let pause = accounts(&mut lab)["pause"].clone();
    assert_eq!(
        (pause["month"].is_null(), pause["began_at"].is_string()),
        (true, true)
    );
    // It is the same after a restart.
    lab.again(&[]);
    assert_eq!(troubles(&mut lab), told);
    let ended = ok(&mut lab.owner, "promotion.go_on", json!({}));
    assert_eq!(ended["ended"], pause);
    assert!(
        lab.trial("case-third", "rule.third")
            .get("result")
            .is_some()
    );
    assert_eq!(troubles(&mut lab), [] as [Value; 0]);
}

#[test]
fn a_conversation_whose_tokens_do_not_read_is_left_out_and_named() {
    let mut lab = Lab::new();
    lab.uses = Some(|_| 300);
    lab.accepted("cand-1", "rule.short", "Μίλα σύντομα.");
    lab.step("promotion.start_shadow", "cand-1");
    lab.step("promotion.start_canary", "cand-1");
    lab.sessions("cand-1", 6, |_| Task::Good);
    let sessions = |lab: &mut Lab| {
        let saving = accounts(lab)["accounts"][0]["saving"]["each"].clone();
        saving["sessions_old"].as_i64().unwrap() + saving["sessions_new"].as_i64().unwrap()
    };
    let before = sessions(&mut lab);
    lab.raw(
        "UPDATE budget_entries SET tokens = -5000000 WHERE rowid = (SELECT max(rowid) FROM budget_entries)",
    );
    assert_eq!(sessions(&mut lab), before - 1);
    let health = ok(&mut lab.system, "kernel.health", json!({}));
    let told = &health["troubles"];
    assert_eq!(told.as_array().unwrap().len(), 1, "{told}");
    assert_eq!(told[0]["code"], "ERR_LEDGER_CORRUPT");
    assert_eq!(told[0]["artifact_id"], "rule.short");
    assert_eq!(told[0]["candidate_id"], "cand-1");
    // The change goes on its way.
    lab.sessions("cand-1", 20, |_| Task::Good);
    let done = lab.step("promotion.promote", "cand-1");
    assert_eq!(done["status"], "promoted", "{done}");
}

#[test]
fn a_change_that_saves_more_than_it_cost_ends_the_pause() {
    let mut lab = Lab::new();
    lab.uses = Some(|arms| {
        if arms.values().any(|arm| arm == "new") {
            300
        } else {
            400
        }
    });
    lab.works_with = Some("rule.short");
    lab.accepted("cand-1", "rule.short", "Μίλα σύντομα.");
    lab.compares("run-compare", 900);
    lab.pass(30 * DAY_MS);
    assert_eq!(code_of(&lab.trial("case-other", "rule.other")), NEGATIVE);
    // What had begun before goes its way: only new trials wait.
    lab.step("promotion.start_shadow", "cand-1");
    lab.step("promotion.start_canary", "cand-1");
    lab.sessions("cand-1", 20, |_| Task::Good);
    assert_eq!(
        lab.step("promotion.promote", "cand-1")["status"],
        "promoted"
    );
    lab.uses = Some(|_| 300);
    for number in 0..5 {
        lab.session(&format!("later-{number}"), PILOT, |_| Task::Good);
    }
    // One that nobody could finish has saved nothing, and neither has one without the part.
    lab.session("too-hard", PILOT, |_| Task::Bad);
    lab.works_with = Some("rule.other");
    lab.session("without-it", PILOT, |_| Task::Good);
    let told = accounts(&mut lab);
    let saving = &told["accounts"][0]["saving"];
    assert_eq!(
        (&saving["each"]["tokens"], &saving["tasks"]),
        (&json!(100), &json!(25))
    );
    assert_eq!(told["last_30_days"]["saved"]["tokens"], 2_500);
    assert!(
        lab.trial("case-other", "rule.other")
            .get("result")
            .is_some()
    );
    assert_eq!(accounts(&mut lab)["pause"], Value::Null);
}

#[test]
fn a_question_with_a_wrong_form_is_refused() {
    let mut lab = Lab::new();
    for limit in [0, 201, -1] {
        let ask = json!({"limit": limit});
        assert_eq!(
            refused(&mut lab.system, "promotion.accounts", ask),
            "ERR_CONTRACT_RULE"
        );
    }
    assert_eq!(
        refused(
            &mut lab.owner,
            "promotion.go_on",
            json!({"cluster_id": "δύο λέξεις"})
        ),
        "ERR_SCHEMA_PATTERN"
    );
    assert_eq!(
        refused(&mut lab.owner, "promotion.go_on", json!({"month": 3})),
        "ERR_SCHEMA_UNKNOWN_FIELD"
    );
    let empty = accounts(&mut lab);
    assert_eq!(
        (&empty["accounts"], &empty["judged_from"]),
        (&json!([]), &Value::Null)
    );
}
