//! The way of an accepted change into use and back (plan §10.1 steps 8 to 11, §10.4), on the real kernel with real sessions.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::evolving::{Lab, PILOT, Task, code_of, text};
use common::machine::{ok, refused};
use serde_json::{Value, json};
use std::collections::BTreeSet;

const PART: &str = "rule.follow-up";

#[test]
fn a_change_that_does_no_harm_comes_into_use_by_itself() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, "Κράτα το έργο.");
    let first = lab.live(PART).unwrap();
    lab.accepted("cand-2", PART, "Κράτα το έργο και τον κλάδο.");
    let story = lab.step("promotion.start_shadow", "cand-2");
    assert_eq!(story["status"], "shadow");
    assert_eq!(story["way"]["decided_by"], "automatic");
    // A session of today sees the new version beside the live one, and works with the live one.
    let went = lab.session("beside", PILOT, |_| Task::Good);
    assert_eq!(went.arms["cand-2"], "shadow");
    let story = lab.step("promotion.start_canary", "cand-2");
    assert_eq!(
        (&story["status"], &story["waits_for"]),
        (&json!("canary"), &json!("sessions"))
    );
    // Too early: it stays where it is.
    assert_eq!(lab.step("promotion.promote", "cand-2")["status"], "canary");
    assert_eq!(lab.live(PART).as_ref(), Some(&first));
    lab.sessions("cand-2", 20, |_| Task::Good);
    let story = lab.step("promotion.promote", "cand-2");
    assert_eq!(story["status"], "promoted");
    assert_eq!(story["before_sha256"], json!(first));
    let files = lab.live_files();
    assert_eq!(
        files.values().collect::<Vec<_>>(),
        [&text("Κράτα το έργο και τον κλάδο.")]
    );
}

#[test]
fn nothing_goes_on_by_itself_without_the_seal_and_the_switch() {
    let mut lab = Lab::in_its_first_state();
    lab.accepted("cand-1", PART, "Κράτα το έργο.");
    let shadow = "promotion.start_shadow";
    assert_eq!(lab.step_refused(shadow, "cand-1"), "ERR_AUTOPROMOTE_OFF");
    // Only the owner turns it on.
    let on = json!({"enabled": true});
    let code = refused(&mut lab.system, "guards.set_autopromote", on.clone());
    assert_eq!(code, "ERR_DENIED");
    lab.autopromote(true);
    // One changed file of Ring 0, and the switch counts for nothing.
    let sealed = "crates/harness-kernel/src/main.rs";
    lab.checkout.write(sealed, "fn main() { loop {} }\n");
    assert_eq!(lab.step_refused(shadow, "cand-1"), "ERR_RING0_UNSEALED");
    assert_eq!(
        lab.owner_refused("guards.set_autopromote", on),
        "ERR_RING0_UNSEALED"
    );
    lab.checkout.write(sealed, "fn main() {}\n");
    lab.step(shadow, "cand-1");
    lab.step("promotion.start_canary", "cand-1");
    lab.sessions("cand-1", 20, |_| Task::Good);
    // Each step looks again.
    lab.autopromote(false);
    let promote = "promotion.promote";
    assert_eq!(lab.step_refused(promote, "cand-1"), "ERR_AUTOPROMOTE_OFF");
    lab.home.config("autopromote.json", "{\"enabled\": tru");
    assert_eq!(lab.step_refused(promote, "cand-1"), "ERR_AUTOPROMOTE_OFF");
    lab.autopromote(true);
    lab.home.switches(false, false);
    assert_eq!(lab.step_refused(promote, "cand-1"), "ERR_GROWTH_OFF");
    lab.home.config("killswitch.json", "{");
    assert_eq!(lab.step_refused(promote, "cand-1"), "ERR_GROWTH_OFF");
    assert_eq!(
        (lab.live(PART), lab.status("cand-1")),
        (None, "canary".into())
    );
    lab.home.switches(true, true);
    assert_eq!(lab.step(promote, "cand-1")["status"], "promoted");
}

/// What `sisyphus evolve auto off` says to the person (`packages/cli/src/history/status.ts`) stands on this.
#[test]
fn a_trial_that_has_begun_goes_on_without_the_switch_until_somebody_takes_it_back() {
    let mut lab = Lab::new();
    lab.accepted("cand-1", PART, "Κράτα το έργο.");
    let story = lab.step("promotion.start_shadow", "cand-1");
    assert_eq!(story["way"]["decided_by"], "automatic");
    lab.step("promotion.start_canary", "cand-1");
    lab.autopromote(false);
    // What forty new conversations have of it.
    let had = |lab: &mut Lab, when: &str| -> BTreeSet<Option<String>> {
        let one = |number| {
            let went = lab.session(&format!("{when}-{number}"), PILOT, |_| Task::Good);
            went.arms.get("cand-1").cloned()
        };
        (0..40).map(one).collect()
    };
    let [new, old] = ["new", "old"].map(|arm| Some(arm.to_owned()));
    assert_eq!(had(&mut lab, "off"), BTreeSet::from([new, old]));
    lab.undo("cand-1", json!({}));
    assert_eq!(lab.status("cand-1"), "rolled_back");
    assert_eq!(had(&mut lab, "undone"), BTreeSet::from([None]));
}

#[test]
fn the_owner_says_the_last_word_about_what_the_gate_leaves_to_them() {
    let mut lab = Lab::in_its_first_state();
    lab.propose("cand-1", PART, "Κράτα το έργο.", |_| {});
    let sha256 = lab.wished("cand-1");
    let yes = json!({"candidate_id": "cand-1", "candidate_sha256": sha256});
    // The gate comes first.
    assert_eq!(
        lab.owner_refused("promotion.approve", yes.clone()),
        "ERR_APPROVAL_REQUIRED"
    );
    lab.decide("cand-1", "accept", "owner", 0.0);
    let story = lab.step("promotion.start_shadow", "cand-1");
    assert_eq!(
        (&story["status"], &story["waits_for"]),
        (&json!("awaiting_approval"), &json!("owner"))
    );
    let canary = "promotion.start_canary";
    assert_eq!(lab.step_refused(canary, "cand-1"), "ERR_APPROVAL_REQUIRED");
    // Nobody says it for the owner, and the owner says it to what they have read.
    let code = refused(&mut lab.system, "promotion.approve", yes.clone());
    assert_eq!(code, "ERR_DENIED");
    let mut other = yes.clone();
    other["candidate_sha256"] = json!("a".repeat(64));
    assert_eq!(
        lab.owner_refused("promotion.approve", other),
        "ERR_STALE_BASE"
    );
    let story = ok(&mut lab.owner, "promotion.approve", yes);
    assert_eq!(story["status"], "approved");
    // The switch for what goes on by itself is off, and this one has its yes. The kernel knows it again after a new start.
    lab.again(&[]);
    lab.step("promotion.start_shadow", "cand-1");
    lab.step(canary, "cand-1");
    lab.sessions("cand-1", 20, |_| Task::Good);
    let story = lab.step("promotion.promote", "cand-1");
    assert_eq!(
        (&story["status"], &story["way"]["decided_by"]),
        (&json!("promoted"), &json!("owner"))
    );
}

#[test]
fn a_yes_that_somebody_wrote_into_the_ledger_is_none() {
    let mut lab = Lab::new();
    for (id, sql) in [
        (
            "cand-1",
            "UPDATE rollouts SET approval_mark = replace(approval_mark, substr(approval_mark, 1, 1), 'x')",
        ),
        (
            "cand-2",
            "UPDATE rollouts SET approved_at = '2026-12-24T00:00:00.000Z'",
        ),
    ] {
        let part = format!("rule.{id}");
        lab.propose(id, &part, &format!("Κράτα το έργο {id}."), |_| {});
        lab.decide(id, "accept", "owner", 0.0);
        lab.approve(id);
        lab.raw(&format!("{sql} WHERE candidate_id = '{id}'"));
        let shadow = "promotion.start_shadow";
        assert_eq!(lab.step_refused(shadow, id), "ERR_APPROVAL_TAMPERED");
        assert_eq!(lab.status(id), "approved");
    }
    // Neither is a good one that was moved from another change.
    lab.propose("cand-4", "rule.fourth", "Μίλα ελληνικά.", |_| {});
    lab.decide("cand-4", "accept", "owner", 0.0);
    lab.approve("cand-4");
    lab.propose("cand-3", "rule.third", "Κράτα το έργο.", |_| {});
    lab.decide("cand-3", "accept", "owner", 0.0);
    lab.step("promotion.start_shadow", "cand-3");
    lab.raw("UPDATE evolution_candidates SET status = 'approved' WHERE candidate_id = 'cand-3'");
    lab.raw(
        "UPDATE rollouts SET (approved_at, approval_mark) = (SELECT approved_at, approval_mark FROM rollouts WHERE candidate_id = 'cand-4')
         WHERE candidate_id = 'cand-3'",
    );
    assert_eq!(
        lab.step_refused("promotion.start_shadow", "cand-3"),
        "ERR_APPROVAL_TAMPERED"
    );
    assert_eq!(
        lab.step("promotion.start_shadow", "cand-4")["status"],
        "shadow"
    );
}

#[test]
fn a_change_that_turns_bad_goes_back_without_help() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, "Κράτα το έργο.");
    let good = lab.live(PART).unwrap();
    lab.in_canary("cand-2", PART, "Ξέχνα το έργο.");
    // It is well for ten sessions, and then nothing works with it any more.
    lab.sessions("cand-2", 10, |_| Task::Good);
    assert_eq!(lab.status("cand-2"), "canary");
    let begin = std::time::Instant::now();
    lab.sessions("cand-2", 40, |arm| {
        if arm == "new" { Task::Bad } else { Task::Good }
    });
    assert!(begin.elapsed().as_secs() < 120);
    let story = lab.story("cand-2");
    assert_eq!(story["status"], "rolled_back", "{story}");
    let reason = story["reason"].as_str().unwrap();
    assert!(reason.contains("CANARY_UNSOLVED"), "{reason}");
    let bad = &story["way"]["look"]["new"]["unsolved"];
    assert!(bad.as_i64().unwrap() < 15, "soon enough: {bad}");
    // The live version was the old one all the time, and every session has it now.
    assert_eq!(lab.live(PART), Some(good));
    assert!(lab.session("after", PILOT, |_| Task::Good).arms.is_empty());
    let known = refused_wish(&mut lab, "cand-3", PART, "Ξέχνα  ΤΟ έργο.");
    assert_eq!(known, "ERR_CHANGE_KNOWN");
}

/// The code with which the kernel refuses to take this change.
fn refused_wish(lab: &mut Lab, id: &str, part: &str, words: &str) -> String {
    let wish = lab.wish(id, part, words, |_| {});
    refused(&mut lab.system, "promotion.propose", wish)
}

#[test]
fn a_change_whose_world_has_moved_on_is_given_up_and_may_come_again() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, "Κράτα το έργο.");
    lab.in_use("cand-2", PART, "Κράτα και τον κλάδο.");
    lab.in_canary("cand-3", PART, "Κράτα και τον κλάδο και το αρχείο.");
    lab.sessions("cand-3", 2, |_| Task::Good);
    // The owner does not want the version from which it starts.
    lab.undo("cand-2", json!({}));
    let story = lab.story("cand-3");
    assert_eq!(story["status"], "undecided", "{story}");
    let reason = story["reason"].as_str().unwrap();
    assert!(reason.contains("another version"), "{reason}");
    // No session gets the version that the owner has taken back, not even for the comparison.
    assert!(lab.session("after", PILOT, |_| Task::Good).arms.is_empty());
    // Nothing is known against it, so it comes again, from the version of now.
    lab.accepted("cand-4", PART, "Κράτα και τον κλάδο και το αρχείο.");
    let row = ok(&mut lab.owner, "ability.brake", json!({}));
    assert_eq!(row["everybody"]["candidates"], json!(["cand-2"]), "{row}");
}

#[test]
fn what_a_person_teaches_is_in_use_as_soon_as_they_say_yes() {
    let mut lab = Lab::in_its_first_state();
    lab.lesson("lesson-1", PART, "Μίλα μου ελληνικά.");
    assert_eq!(
        lab.step_refused("promotion.promote", "lesson-1"),
        "ERR_APPROVAL_REQUIRED"
    );
    let story = lab.approve("lesson-1");
    assert_eq!(story["status"], "approved");
    assert_eq!(
        lab.step("promotion.promote", "lesson-1")["status"],
        "promoted"
    );
    assert_eq!(
        lab.live_files().into_values().collect::<Vec<_>>(),
        [text("Μίλα μου ελληνικά.")]
    );
    // The first good state is the one before everything.
    let good = ok(&mut lab.owner, "store.last_good", json!({}));
    assert_eq!(
        (&good["state"]["why"], &good["state"]["items"]),
        (&json!("first"), &json!({}))
    );
}

#[test]
fn whoever_knows_only_the_version_gets_no_shorter_way() {
    let mut lab = Lab::new();
    let method = "store.approve_and_promote";
    let loose = lab.stage(PART, "Κράτα το έργο.");
    let ask = json!({"artifact_id": PART, "sha256": loose});
    // A version that nobody has judged.
    assert_eq!(
        lab.owner_refused(method, ask.clone()),
        "ERR_APPROVAL_REQUIRED"
    );
    lab.propose("cand-1", PART, "Κράτα το έργο.", |_| {});
    assert_eq!(
        lab.owner_refused(method, ask.clone()),
        "ERR_APPROVAL_REQUIRED"
    );
    lab.decide("cand-1", "accept", "owner", 0.0);
    assert_eq!(
        refused(&mut lab.system, method, ask.clone()),
        "ERR_APPROVAL_REQUIRED"
    );
    // The yes of the owner lets it go on, and the sessions still have to show that it does no harm.
    let story = ok(&mut lab.owner, method, ask.clone());
    assert_eq!(story["status"], "approved");
    lab.step("promotion.start_shadow", "cand-1");
    lab.step("promotion.start_canary", "cand-1");
    assert_eq!(ok(&mut lab.system, method, ask.clone())["status"], "canary");
    lab.sessions("cand-1", 20, |_| Task::Good);
    assert_eq!(ok(&mut lab.system, method, ask)["status"], "promoted");
}

#[test]
fn going_back_leads_only_to_what_was_live_before() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, "Κράτα το έργο.");
    let first = lab.live(PART).unwrap();
    lab.in_use("cand-2", PART, "Κράτα και τον κλάδο.");
    let unjudged = lab.stage(PART, "Κάνε ό,τι θέλεις.");
    let back = |sha256: &str| json!({"artifact_id": PART, "sha256": sha256});
    assert_eq!(
        lab.owner_refused("store.rollback", back(&unjudged)),
        "ERR_APPROVAL_REQUIRED"
    );
    ok(&mut lab.owner, "store.rollback", back(&first));
    let story = lab.story("cand-2");
    assert_eq!(story["status"], "rolled_back");
    assert_eq!(
        lab.live_files().into_values().collect::<Vec<_>>(),
        [text("Κράτα το έργο.")]
    );
}

#[test]
fn the_owner_takes_a_change_back_wherever_it_is() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, "Κράτα το έργο.");
    lab.in_use("cand-2", PART, "Κράτα και τον κλάδο.");
    lab.in_use("cand-3", PART, "Κράτα και το αρχείο.");
    lab.in_canary("cand-4", "rule.other", "Κάτι άλλο.");
    // Everything is off, and going back works.
    lab.home.switches(false, false);
    lab.autopromote(false);
    lab.checkout.write("Cargo.lock", "version = 5\n");
    let done = lab.undo("cand-4", json!({}));
    assert_eq!(done["result"]["status"], "rolled_back", "{done}");
    // Another one stands on it, so the owner is told first.
    let told = lab.undo("cand-2", json!({}));
    assert_eq!(code_of(&told), "ERR_LATER_CHANGES");
    assert!(
        told["error"]["message"]
            .as_str()
            .unwrap()
            .contains("cand-3"),
        "{told}"
    );
    let done = lab.undo("cand-2", json!({"with_later": true}));
    assert_eq!(done["result"]["status"], "rolled_back", "{done}");
    assert_eq!(done["result"]["reason"], "Δεν μου άρεσε");
    let story = lab.story("cand-3");
    assert_eq!(story["reason"], "taken back together with cand-2");
    assert_eq!(
        lab.live_files().into_values().collect::<Vec<_>>(),
        [text("Κράτα το έργο.")]
    );
    // The first one brought the part, so the part goes with it.
    lab.undo("cand-1", json!({}));
    assert_eq!((lab.live(PART), lab.live_files().len()), (None, 0));
    let row = ok(&mut lab.owner, "ability.brake", json!({}));
    assert_eq!(
        row["everybody"]["candidates"],
        json!(["cand-1", "cand-2", "cand-4"]),
        "{row}"
    );
}

#[test]
fn what_a_person_has_edited_is_never_overwritten() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, "Κράτα το έργο.");
    lab.in_use("cand-2", PART, "Κράτα και τον κλάδο.");
    lab.in_canary("cand-3", PART, "Κράτα και το αρχείο.");
    lab.sessions("cand-3", 20, |_| Task::Good);
    std::fs::write(lab.live_file(PART), "Δικά μου λόγια.\n").unwrap();
    let before = lab.live_files();
    assert_eq!(
        lab.step_refused("promotion.promote", "cand-3"),
        "ERR_HUMAN_DRIFT_DETECTED"
    );
    let refused = lab.undo("cand-2", json!({}));
    assert_eq!(code_of(&refused), "ERR_HUMAN_DRIFT_DETECTED");
    let story = lab.story("cand-2");
    assert_eq!(
        (&story["status"], &story["way"]["undo_reason"]),
        (&json!("promoted"), &Value::Null),
        "nothing was written down"
    );
    assert_eq!(lab.live_files(), before);
}

#[test]
fn the_owner_can_let_edited_files_go_and_a_copy_of_them_stays() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, "Κράτα το έργο.");
    lab.in_use("cand-2", PART, "Κράτα και τον κλάδο.");
    std::fs::write(lab.live_file(PART), "Δικά μου λόγια.\n").unwrap();
    let seen = lab.edited(PART);
    let before = lab.live_files();
    // The system never may, also when it names them.
    let ask = json!({"command_id": "by-itself", "candidate_id": "cand-2", "reason": "x", "edited_sha256": seen});
    assert_eq!(
        code_of(&lab.system.call("promotion.roll_back", ask)),
        "ERR_DENIED"
    );
    // The files were edited once more after the owner had looked at them.
    std::fs::write(lab.live_file(PART), "Και κάτι ακόμη.\n").unwrap();
    let refused = lab.undo("cand-2", json!({"edited_sha256": seen}));
    assert_eq!(code_of(&refused), "ERR_HUMAN_DRIFT_DETECTED");
    let refused = lab.undo("cand-2", json!({"edited_sha256": null}));
    assert_eq!(code_of(&refused), "ERR_HUMAN_DRIFT_DETECTED");
    std::fs::write(lab.live_file(PART), "Δικά μου λόγια.\n").unwrap();
    assert_eq!(lab.live_files(), before, "nobody has written over them");
    assert_eq!(lab.edits_kept(PART, &seen), None);
    // Another refusal comes first, and then nothing is overwritten either.
    lab.undo("cand-2", json!({"edited_sha256": seen, "reason": " "}));
    let told = lab.undo("cand-1", json!({"edited_sha256": seen}));
    assert_eq!(code_of(&told), "ERR_LATER_CHANGES");
    assert_eq!(lab.live_files(), before);

    let done = lab.undo("cand-2", json!({"edited_sha256": seen}));
    assert_eq!(done["result"]["status"], "rolled_back", "{done}");
    assert_eq!(
        lab.live_files().into_values().collect::<Vec<_>>(),
        [text("Κράτα το έργο.")]
    );
    assert_eq!(
        lab.edits_kept(PART, &seen).as_deref(),
        Some("Δικά μου λόγια.\n")
    );
    // Without edits the same words change nothing about an ordinary undo.
    let done = lab.undo("cand-1", json!({"edited_sha256": seen}));
    assert_eq!(done["result"]["status"], "rolled_back", "{done}");
    assert_eq!(lab.live_files().len(), 0);
}

#[test]
fn a_part_that_a_person_has_deleted_comes_back_only_when_they_say_so() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, "Κράτα το έργο.");
    lab.in_use("cand-2", PART, "Κράτα και τον κλάδο.");
    std::fs::remove_dir_all(lab.live_file(PART).parent().unwrap()).unwrap();
    let refused = lab.undo("cand-2", json!({}));
    assert_eq!(code_of(&refused), "ERR_HUMAN_DRIFT_DETECTED");
    let live = ok(
        &mut lab.owner,
        "store.check_drift",
        json!({"artifact_id": PART}),
    )["live"]
        .clone();
    assert_eq!(live, Value::Null);
    let done = lab.undo("cand-2", json!({"edited_sha256": live}));
    assert_eq!(done["result"]["status"], "rolled_back", "{done}");
    assert_eq!(
        lab.live_files().into_values().collect::<Vec<_>>(),
        [text("Κράτα το έργο.")]
    );
}

#[test]
fn a_shadow_that_cannot_choose_ends_the_change() {
    let mut lab = Lab::new();
    let words = "---\nname: branch\n---\n\nΔες τον κλάδο.";
    let wish = lab.wish_as("cand-1", "skill.branch", "skill", "ring_2a", words);
    ok(&mut lab.system, "promotion.propose", wish);
    lab.decide("cand-1", "accept", "automatic", 0.0);
    lab.step("promotion.start_shadow", "cand-1");
    // A skill is something that is chosen, so a shadow has to show five sessions.
    let canary = "promotion.start_canary";
    let story = lab.step(canary, "cand-1");
    assert_eq!(
        (&story["status"], &story["waits_for"]),
        (&json!("shadow"), &json!("choices"))
    );
    for number in 0..5 {
        let went = lab.session(&format!("s-{number}"), PILOT, |_| Task::Good);
        let choice = json!([{"what": "skill", "old_choice": "none", "new_choice": "skill.branch"}]);
        let ask = json!({"command_id": format!("note-{number}"), "candidate_id": "cand-1", "run_id": went.run, "choices": choice});
        ok(&mut lab.system, "promotion.note_shadow", ask);
    }
    let watched = lab.story("cand-1")["watched"].clone();
    assert_eq!(
        watched,
        json!({"sessions": 5, "choices": 5, "different": 5, "errors": 0})
    );
    let went = lab.session("s-6", PILOT, |_| Task::Good);
    let choice = json!([{"what": "skill", "old_choice": "none", "new_choice": "error"}]);
    let ask = json!({"candidate_id": "cand-1", "run_id": went.run, "choices": choice});
    ok(&mut lab.system, "promotion.note_shadow", ask);
    assert_eq!(lab.step(canary, "cand-1")["status"], "rolled_back");
}

#[test]
fn nobody_waits_for_sessions_that_do_not_come() {
    let mut lab = Lab::new();
    lab.in_canary("cand-1", PART, "Κράτα το έργο.");
    lab.sessions("cand-1", 3, |_| Task::Good);
    lab.pass(29 * common::evolving::DAY_MS);
    assert_eq!(lab.step("promotion.promote", "cand-1")["status"], "canary");
    lab.pass(2 * common::evolving::DAY_MS);
    let story = lab.step("promotion.promote", "cand-1");
    assert_eq!(story["status"], "undecided", "{story}");
    // A clock that somebody sets back makes nothing late.
    lab.in_canary("cand-2", PART, "Κράτα το έργο.");
    lab.pass(-60 * common::evolving::DAY_MS);
    assert_eq!(lab.step("promotion.promote", "cand-2")["status"], "canary");
}

#[test]
fn only_real_work_of_the_project_takes_part() {
    let mut lab = Lab::new();
    lab.in_canary("cand-1", PART, "Κράτα το έργο.");
    let elsewhere = lab.session("elsewhere", "proj-beta", |_| Task::Good);
    assert!(elsewhere.arms.is_empty());
    assert!(
        lab.arms("run-night").is_empty(),
        "it began before the canary"
    );
    assert_eq!(
        refused(
            &mut lab.system,
            "promotion.versions",
            json!({"run_id": "run-nobody"})
        ),
        "ERR_NOT_FOUND"
    );
    // The owner's no to every change of this kind counts for new sessions at once.
    lab.home.switches(false, false);
    for number in 0..12 {
        let went = lab.session(&format!("off-{number}"), PILOT, |_| Task::Good);
        assert_eq!(went.arms["cand-1"], "old");
    }
}

#[test]
fn a_command_that_is_sent_again_does_nothing_twice() {
    let mut lab = Lab::new();
    lab.in_canary("cand-1", PART, "Κράτα το έργο.");
    lab.sessions("cand-1", 20, |_| Task::Good);
    let ask = json!({"command_id": "step-once", "candidate_id": "cand-1"});
    let mut hands: Vec<_> = (0..4).map(|_| lab.home.system()).collect();
    let answers: Vec<Value> = std::thread::scope(|scope| {
        let calls: Vec<_> = hands
            .iter_mut()
            .map(|hand| scope.spawn(|| ok(hand, "promotion.promote", ask.clone())))
            .collect();
        calls.into_iter().map(|call| call.join().unwrap()).collect()
    });
    assert_eq!(answers[0]["status"], "promoted");
    assert!(answers.iter().all(|one| *one == answers[0]));
    let rows = lab.count("SELECT count(*) FROM promotion_journal");
    assert_eq!(rows, 1);
    lab.undo("cand-1", json!({}));
    // The answer of then, and the change stays taken back.
    let again = ok(&mut lab.system, "promotion.promote", ask);
    assert_eq!(again["status"], "promoted");
    assert_eq!(lab.status("cand-1"), "rolled_back");
}
