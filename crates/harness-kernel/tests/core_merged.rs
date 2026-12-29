//! A person merges a change of the core, and the kernel sees that in the checkout out of which it runs (plan §10.8, H10 "Core change review",
//! decision D57). It puts nothing there itself, and it writes down no step that nobody has taken.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::candidates::{wish, written};
use common::devices::{connect, pair_with};
use common::evolving::{Lab, NIGHT, code_of};
use common::machine::{ok, refused};
use harness_ledger::evolution::conformance;
use serde_json::{Value, json};
use std::fs;

const PART: &str = "core.packages.context";
const CODE: &str = "packages/context/src/μερίδιο.ts";
const TEST: &str = "packages/context/test/share.test.ts";
const OLD: &str = "export const share = 1;\n";
const NEW: &str = "export const share = 2;\n";
const PROOF: &str = "// a test\n";
const SHADOW: &str = "promotion.start_shadow";
const UNDO: &str = "promotion.roll_back";
const DAY_MS: i64 = 86_400_000;

type File<'a> = (&'a str, &'a str);

fn writes(lab: &Lab, path: &str, text: &str) {
    let place = lab.checkout.root.join(path);
    fs::create_dir_all(place.parent().unwrap()).unwrap();
    fs::write(place, text).unwrap();
}

fn staged(lab: &mut Lab, files: &[File<'_>]) -> String {
    let manifest = written(&lab.home, PART, "core_code", "ring_1", files);
    let ask = json!({"candidate": PART, "manifest": manifest});
    ok(&mut lab.system, "store.stage_candidate", ask);
    manifest["sha256"].as_str().unwrap().to_owned()
}

/// A repair with its test, and the gate has said yes. The person is asked about it now.
fn waits_for_its_person(lab: &mut Lab, id: &str) {
    // One part has one trial in a day.
    lab.pass(DAY_MS + 1_000);
    writes(lab, CODE, OLD);
    let (old, new) = (
        staged(lab, &[(CODE, OLD)]),
        staged(lab, &[(CODE, NEW), (TEST, PROOF)]),
    );
    let locks = json!([{"kind": "artifact", "name": PART}]);
    let trial =
        json!({"cluster_id": id, "artifact_id": PART, "part": "evolution", "run_id": NIGHT});
    let ask = json!({"command_id": format!("trial-{id}"), "locks": locks, "owner": id, "wait_ms": 0, "trial": trial});
    let begun = ok(&mut lab.system, "guards.acquire_lock", ask);
    let ask = json!({"locks": locks, "owner": id});
    ok(&mut lab.system, "guards.release_lock", ask);
    let trial_id = begun["trial"]["trial_id"].as_str().unwrap();
    let mut wish = wish(id, PART, Some(&old), &new, trial_id);
    wish["cluster_id"] = json!(id);
    ok(&mut lab.system, "promotion.propose", wish);
    judged(lab, id, &new);
    lab.decide(id, "accept", "owner_merge", 0.0);
    let story = lab.step(SHADOW, id);
    assert_eq!(
        (&story["status"], &story["waits_for"]),
        (&json!("awaiting_approval"), &json!("owner"))
    );
}

/// What the judge of the core has found. That one runs all the tests of a checkout, and has tests of its own (`python/tests/harness_evolve/core`).
fn judged(lab: &Lab, id: &str, version: &str) {
    let receipt = json!({
        "receipt_id": format!("conf-{id}"), "candidate_id": id, "candidate_sha256": version, "kit_sha256": "a".repeat(64),
        "checks_total": 17, "checks_passed": 17, "negative_total": 10, "negative_refused": 10, "not_judged": 0,
        "passed": true, "failed": [], "checked_utc": "2026-12-25T10:00:00.000Z",
    });
    let ledger = lab.ledger();
    ledger
        .write(|tx| conformance::note_in(&ledger, tx, &receipt))
        .unwrap();
}

fn merges(lab: &Lab) {
    writes(lab, CODE, NEW);
    writes(lab, TEST, PROOF);
}

fn takes_out(lab: &Lab) {
    writes(lab, CODE, OLD);
    fs::remove_file(lab.checkout.root.join(TEST)).unwrap();
}

/// A person merges a change because of this receipt. Whoever can write into the ledger can write that the gate has accepted one, and only the
/// kernel has the key for the mark of its word.
#[test]
fn the_receipt_of_an_accepted_change_is_shown_only_behind_a_word_of_the_kernel() {
    const RECEIPT: &str = "promotion.check_part";
    let mut lab = Lab::new();
    waits_for_its_person(&mut lab, "cand-1");
    let ask = json!({"candidate_id": "cand-1"});
    let receipt = ok(&mut lab.owner, RECEIPT, ask.clone());
    assert_eq!(receipt["receipt_id"], "conf-cand-1");
    let mark = lab.word("SELECT decision_mark FROM gate_decisions");
    for wrong in ["NULL", "'x'"] {
        lab.raw(&format!(
            "UPDATE gate_decisions SET decision_mark = {wrong}"
        ));
        let said = lab.owner_refused(RECEIPT, ask.clone());
        assert_eq!(said, "ERR_APPROVAL_TAMPERED", "{wrong}");
    }
    lab.raw(&format!(
        "UPDATE gate_decisions SET decision_mark = '{mark}'"
    ));
    assert_eq!(ok(&mut lab.owner, RECEIPT, ask), receipt);
}

#[test]
fn a_merged_change_is_in_use_and_one_that_is_taken_out_again_is_not() {
    let mut lab = Lab::new();
    waits_for_its_person(&mut lab, "cand-1");
    lab.approve("cand-1");
    // A yes merges nothing, and the kernel does not either.
    for _ in 0..2 {
        assert_eq!(lab.step_refused(SHADOW, "cand-1"), "ERR_OWNER_MERGES");
    }
    assert_eq!(
        fs::read_to_string(lab.checkout.root.join(CODE)).unwrap(),
        OLD
    );
    merges(&lab);
    let story = lab.step(SHADOW, "cand-1");
    assert_eq!(story["status"], "promoted");
    assert!(story["way"]["promoted_at"].is_string(), "{story}");
    // The store gives it to nobody: no run works with a version of the core.
    assert_eq!(lab.live(PART), None);
    // The next change of the same package begins from what stands there now.
    assert_eq!(lab.step(SHADOW, "cand-1")["status"], "promoted");

    // As it was merged, and changed once more since: then nobody can say whether it is still in it.
    for (code, why) in [
        (NEW, "this change is in the code"),
        (
            "export const share = 3;\n",
            "has moved on since this change",
        ),
    ] {
        writes(&lab, CODE, code);
        let refused = lab.undo("cand-1", json!({}));
        assert_eq!(code_of(&refused), "ERR_OWNER_MERGES");
        let said = refused["error"]["message"].as_str().unwrap();
        assert!(said.contains(why), "{said}");
        assert_eq!(lab.status("cand-1"), "promoted");
    }
    takes_out(&lab);
    let story = lab.undo("cand-1", json!({}))["result"].clone();
    assert_eq!(
        (&story["status"], &story["reason"]),
        (&json!("rolled_back"), &json!("Δεν μου άρεσε"))
    );
}

/// The person has merged it, and no step has seen that yet. Taken back now, the record would say that a change is gone that is in the program.
#[test]
fn a_change_that_stands_in_the_code_is_not_taken_back_in_the_record_alone() {
    let mut lab = Lab::new();
    waits_for_its_person(&mut lab, "cand-1");
    for status in ["awaiting_approval", "approved"] {
        if status == "approved" {
            lab.approve("cand-1");
        }
        merges(&lab);
        let refused = lab.undo("cand-1", json!({}));
        assert_eq!(code_of(&refused), "ERR_OWNER_MERGES", "{refused}");
        assert_eq!(lab.status("cand-1"), status);
        takes_out(&lab);
    }
    let story = lab.undo("cand-1", json!({}))["result"].clone();
    assert_eq!(story["status"], "rolled_back", "{story}");
}

/// A device that acts for the owner decides other changes (decision D67). One of the core it neither lets in nor takes back: not while the change
/// waits, not when its person has merged it, and not when the code is again as it was.
#[test]
fn a_device_neither_answers_a_change_of_the_core_nor_takes_it_back() {
    let mut lab = Lab::new();
    waits_for_its_person(&mut lab, "cand-1");
    let for_owner = json!({"acts_for_owner": true});
    let (_, token) = pair_with(&lab.home, "Το κινητό μου", for_owner);
    let mut device = connect(&lab.home, &token);
    let undo = || json!({"candidate_id": "cand-1", "reason": "Όχι"});
    let yes = json!({"candidate_id": "cand-1", "candidate_sha256": lab.wished("cand-1")});

    let asked = lab.step_refused("promotion.ask_owner", "cand-1");
    assert_eq!(asked, "ERR_OWNER_MERGES");
    assert_eq!(refused(&mut device, "promotion.approve", yes), "ERR_DENIED");
    assert_eq!(refused(&mut device, UNDO, undo()), "ERR_OWNER_MERGES");
    assert_eq!(lab.status("cand-1"), "awaiting_approval");

    lab.approve("cand-1");
    merges(&lab);
    assert_eq!(lab.step(SHADOW, "cand-1")["status"], "promoted");
    assert_eq!(refused(&mut device, UNDO, undo()), "ERR_OWNER_MERGES");
    takes_out(&lab);
    assert_eq!(refused(&mut device, UNDO, undo()), "ERR_OWNER_MERGES");
    assert_eq!(lab.status("cand-1"), "promoted");
}

/// The last good state and the conversations that go on know the parts of the store. The program itself has no version there that anybody could go
/// back to or keep.
#[test]
fn a_merged_change_is_no_part_of_the_store() {
    let mut lab = Lab::new();
    let seen = ok(&mut lab.owner, "store.last_good", json!({}))["live_sha256"].clone();
    let ask = json!({"live_sha256": seen});
    ok(&mut lab.owner, "store.keep_good", ask);
    let before = lab.begun("before", "pilot");
    waits_for_its_person(&mut lab, "cand-1");
    lab.approve("cand-1");
    merges(&lab);
    assert_eq!(lab.step(SHADOW, "cand-1")["status"], "promoted");
    assert_eq!(
        lab.arms(&before.run).len(),
        0,
        "an old conversation has the program as it is"
    );
    // Long enough for a comparison, if there was anything to compare.
    lab.pass(60 * DAY_MS);
    let now = ok(&mut lab.owner, "store.last_good", json!({}));
    assert_eq!(
        (&now["due"], &now["since"]["changes"]),
        (&Value::Null, &json!([])),
        "{now}"
    );
}

#[test]
fn a_change_of_code_that_has_moved_on_is_given_up_and_may_come_again() {
    let mut lab = Lab::new();
    // Before the yes, and after it.
    for (id, says_yes) in [("cand-1", false), ("cand-2", true)] {
        waits_for_its_person(&mut lab, id);
        if says_yes {
            lab.approve(id);
        }
        writes(&lab, CODE, "export const share = 3;\n");
        let story = lab.step(SHADOW, id);
        assert_eq!(story["status"], "undecided", "{id}");
        let why = story["reason"].as_str().unwrap();
        assert!(why.contains("another one now"), "{why}");
    }
    // Nothing is known against the change, so it counts as no failure.
    let brake = ok(&mut lab.owner, "ability.brake", json!({}));
    assert_eq!(brake["everybody"]["failed"], 0);
}

#[test]
fn nothing_is_merged_without_a_yes_or_with_a_part_of_the_change() {
    let mut lab = Lab::new();
    waits_for_its_person(&mut lab, "cand-1");
    merges(&lab);
    // It stands in the code, and still its person has not said that they have read this version.
    assert_eq!(lab.step(SHADOW, "cand-1")["status"], "awaiting_approval");
    lab.approve("cand-1");
    fs::remove_file(lab.checkout.root.join(TEST)).unwrap();
    let story = lab.step(SHADOW, "cand-1");
    assert_eq!(
        story["status"], "undecided",
        "without its test it is another change"
    );
}

/// Whoever can write into the ledger still has no yes, because the mark of the kernel is not there.
#[test]
fn a_forged_word_of_the_gate_merges_nothing() {
    let mut lab = Lab::new();
    waits_for_its_person(&mut lab, "cand-1");
    lab.approve("cand-1");
    merges(&lab);
    // The word of the gate itself, and the yes of the owner to it. Each has a mark of its own.
    for (table, mark) in [
        ("gate_decisions", "decision_mark"),
        ("rollouts", "approval_mark"),
    ] {
        let good = lab.word(&format!(
            "SELECT {mark} FROM {table} WHERE candidate_id = 'cand-1'"
        ));
        let writes = |lab: &Lab, text: &str| {
            lab.any_sql(&format!(
                "UPDATE {table} SET {mark} = '{text}' WHERE candidate_id = 'cand-1'"
            ));
        };
        writes(&lab, "x");
        assert_eq!(
            lab.step_refused(SHADOW, "cand-1"),
            "ERR_APPROVAL_TAMPERED",
            "{table}"
        );
        writes(&lab, &good);
    }
    let told: Value = lab.story("cand-1");
    assert_eq!(told["status"], "approved");
    assert_eq!(lab.step(SHADOW, "cand-1")["status"], "promoted");
}
