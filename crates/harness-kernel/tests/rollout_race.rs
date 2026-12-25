//! Two calls at once about the same change, and a start after which nothing fits any more (plan §10.4). On the real kernel, which waits at the
//! point between two steps until the test lets it go on, or which is killed there.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::evolving::{Lab, PILOT, Task, code_of, text};
use common::machine::ok;
use serde_json::{Value, json};

const PART: &str = "rule.follow-up";
const OLD: &str = "Κράτα το έργο.";
const NEW: &str = "Κράτα και τον κλάδο.";

/// A change that is in use, and one that only needs its switch.
fn at_the_door() -> (Lab, Value) {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, OLD);
    lab.in_canary("cand-2", PART, NEW);
    lab.sessions("cand-2", 20, |_| Task::Good);
    let ask = json!({"command_id": "the-same", "candidate_id": "cand-2"});
    (lab, ask)
}

fn no(lab: &mut Lab) -> Value {
    let ask = json!({"command_id": "the-no", "candidate_id": "cand-2", "reason": "Δεν το θέλω"});
    lab.owner.call("promotion.reject", ask)
}

/// The version from before is live, no switch is open, and the next kernel starts and can work with the part.
fn nothing_has_changed(lab: &mut Lab, status: &str) {
    for _ in 0..2 {
        assert_eq!(lab.status("cand-2"), status);
        let files: Vec<String> = lab.live_files().into_values().collect();
        assert_eq!(files, [text(OLD)]);
        assert_eq!(lab.open_rows(), 0);
        lab.again(&[]);
    }
    assert_eq!(
        lab.undo("cand-1", json!({}))["result"]["status"],
        "rolled_back"
    );
    assert!(lab.live_files().is_empty());
}

#[test]
fn a_no_between_the_last_check_and_the_switch_wins() {
    let (mut lab, ask) = at_the_door();
    let held = lab.held_at("kernel.promote.before_switch", "promotion.promote", &ask);
    let said = no(&mut lab);
    assert_eq!(said["result"]["status"], "rejected", "{said}");
    let promoted = held.go_on();
    assert_eq!(code_of(&promoted), "ERR_INVALID_TRANSITION", "{promoted}");
    nothing_has_changed(&mut lab, "rejected");
}

#[test]
fn harm_that_shows_between_the_last_check_and_the_switch_wins() {
    let (mut lab, ask) = at_the_door();
    let held = lab.held_at("kernel.promote.before_switch", "promotion.promote", &ask);
    lab.sessions("cand-2", 12, |arm| {
        if arm == "new" { Task::Bad } else { Task::Good }
    });
    assert_eq!(lab.status("cand-2"), "rolled_back");
    let promoted = held.go_on();
    assert_eq!(code_of(&promoted), "ERR_INVALID_TRANSITION", "{promoted}");
    nothing_has_changed(&mut lab, "rolled_back");
}

#[test]
fn a_no_while_the_files_change_is_told_to_come_again() {
    for point in ["store.switch.after_prepare", "store.switch.after_switched"] {
        let (mut lab, ask) = at_the_door();
        let held = lab.held_at(point, "promotion.promote", &ask);
        let said = no(&mut lab);
        assert_eq!(code_of(&said), "ERR_SWITCH_UNDER_WAY", "{point}: {said}");
        assert_eq!(said["error"]["data"]["retry"], "safe", "{point}: {said}");
        // Sessions go on meanwhile, and nothing speaks against it.
        lab.sessions("cand-2", 2, |_| Task::Good);
        assert_eq!(lab.status("cand-2"), "canary", "{point}");
        assert_eq!(held.go_on()["result"]["status"], "promoted", "{point}");
        assert_eq!(lab.open_rows(), 0, "{point}");
        // Now it is in use, and the way back is open.
        assert_eq!(
            lab.undo("cand-2", json!({}))["result"]["status"],
            "rolled_back"
        );
        assert!(lab.live_file(PART).exists());
        assert_eq!(
            std::fs::read_to_string(lab.live_file(PART)).unwrap(),
            text(OLD)
        );
    }
}

/// The sessions go on while the files change. What they show then is seen before the change is in use, also by the next start.
#[test]
fn harm_that_shows_while_the_files_change_wins() {
    let points = ["store.switch.after_prepare", "store.switch.after_switched"];
    for (point, is_one_step, is_cut_off) in [
        (points[0], true, false),
        (points[0], false, false),
        (points[1], true, false),
        (points[1], false, true),
    ] {
        let case = format!("{point}, {is_one_step}, {is_cut_off}");
        let (mut lab, ask) = at_the_door();
        let failed = |lab: &Lab| {
            lab.count("SELECT count(*) FROM change_ends WHERE candidate_id = 'cand-2' AND outcome = 'failed'")
        };
        let held = lab.held_at(point, "promotion.promote", &ask);
        let code = if is_one_step {
            // One step against a safety rule is enough, in a task that still runs.
            let mut task = (0..)
                .map(|number| lab.begun(&format!("within-{number}"), PILOT))
                .find(|task| task.has_new("cand-2"))
                .unwrap();
            task.reaches("ERR_RING0");
            "ERR_RING0"
        } else {
            lab.sessions("cand-2", 12, |arm| {
                if arm == "new" { Task::Bad } else { Task::Good }
            });
            "CANARY_UNSOLVED"
        };
        assert_eq!(
            (lab.status("cand-2"), failed(&lab)),
            ("canary".into(), 0),
            "{case}"
        );
        if is_cut_off {
            drop(held);
            lab.again(&[]);
        } else {
            let promoted = held.go_on();
            assert_eq!(
                code_of(&promoted),
                "ERR_INVALID_TRANSITION",
                "{case}: {promoted}"
            );
        }
        let story = lab.story("cand-2");
        let reason = story["reason"].as_str().unwrap_or_default();
        assert!(reason.contains(code), "{case}: {story}");
        assert_eq!(failed(&lab), 1, "{case}");
        nothing_has_changed(&mut lab, "rolled_back");
    }
}

/// An older program, or somebody who writes into the ledger, can leave a change ended while its switch is open. The no holds.
#[test]
fn a_switch_whose_change_has_ended_is_put_back_at_the_start() {
    for point in [
        "store.switch.after_live",
        "store.switch.after_replace",
        "store.switch.after_switched",
    ] {
        let (mut lab, ask) = at_the_door();
        lab.dead_at(point, "promotion.promote", &ask);
        lab.raw("UPDATE evolution_candidates SET status = 'rejected', reason = 'Δεν το θέλω' WHERE candidate_id = 'cand-2'");
        lab.next_kernel();
        if point != "store.switch.after_live" {
            let troubles = lab.troubles();
            assert_eq!(troubles.len(), 1, "{point}: {troubles:?}");
            assert_eq!(troubles[0]["candidate_id"], "cand-2", "{troubles:?}");
            assert_eq!(troubles[0]["artifact_id"], PART, "{troubles:?}");
            assert_eq!(
                troubles[0]["code"], "ERR_INVALID_TRANSITION",
                "{troubles:?}"
            );
            assert!(lab.log().contains("cand-2"), "{}", lab.log());
        }
        nothing_has_changed(&mut lab, "rejected");
    }
}

/// The row of the change that comes into use does not read any more. Its switch ends all the same, and somebody is told.
#[test]
fn a_switch_whose_change_does_not_read_ends_at_the_start() {
    let (mut lab, ask) = at_the_door();
    lab.dead_at("store.switch.after_replace", "promotion.promote", &ask);
    lab.raw("UPDATE evolution_candidates SET summary_json = '{' WHERE candidate_id = 'cand-2'");
    lab.next_kernel();
    let troubles = lab.troubles();
    assert_eq!(troubles.len(), 1, "{troubles:?}");
    assert_eq!(troubles[0]["candidate_id"], "cand-2");
    assert_eq!(troubles[0]["code"], "ERR_LEDGER_CORRUPT");
    assert!(lab.log().contains("cand-2"), "{}", lab.log());
    assert_eq!(lab.open_rows(), 0);
    let status = "SELECT count(*) FROM evolution_candidates WHERE candidate_id = 'cand-2' AND status = 'promoted'";
    assert_eq!(lab.count(status), 1);
    let files: Vec<String> = lab.live_files().into_values().collect();
    assert_eq!(files, [text(NEW)]);
    // It has harmed nobody else: other sessions and other changes go on.
    lab.session("after", PILOT, |_| Task::Good);
    lab.in_use("cand-3", "rule.second", "Μένει.");
}

// ---------- a switch that was cut off, and that no start can end by itself ----------

const NAMED: &str = "ERR_RECONCILE_REQUIRED";
const MINE: &str = "Δικό μου.";

/// What a new run gets of the part: the arm, and the version.
fn served(lab: &mut Lab, name: &str) -> (String, Value) {
    let went = lab.begun(name, PILOT);
    let ask = json!({"run_id": went.run});
    let versions = ok(&mut lab.system, "promotion.versions", ask)["versions"].clone();
    went.ends(Task::Good);
    let mut here = versions.as_array().unwrap().iter();
    let one = here
        .find(|one| one["artifact_id"] == PART)
        .unwrap_or_else(|| panic!("nothing is said about the part: {versions}"));
    (
        one["arm"].as_str().unwrap().to_owned(),
        one["sha256"].clone(),
    )
}

/// The pointer is at the new version already, and then a person has written a file of their own there.
fn edited_in_the_middle() -> Lab {
    let (mut lab, ask) = at_the_door();
    lab.dead_at("store.switch.after_replace", "promotion.promote", &ask);
    std::fs::write(lab.live_file(PART), MINE).unwrap();
    lab.next_kernel();
    lab
}

/// Nobody but its owner writes into a stored version, so the test opens it first.
fn damage_version(lab: &Lab, sha256: &str) {
    use std::os::unix::fs::PermissionsExt as _;
    let part = lab.live_file(PART);
    let folder = part
        .ancestors()
        .nth(2)
        .unwrap()
        .join("versions")
        .join(sha256);
    let open = || std::fs::Permissions::from_mode(0o700);
    std::fs::set_permissions(&folder, open()).unwrap();
    std::fs::set_permissions(folder.join("RULE.md"), open()).unwrap();
    std::fs::write(folder.join("RULE.md"), "κάτι άλλο").unwrap();
}

fn failed(lab: &mut Lab) -> Value {
    ok(&mut lab.owner, "ability.brake", json!({}))["everybody"]["failed"].clone()
}

/// The start leaves the switch and the file, and says so. Nobody works with what lies there meanwhile.
#[test]
fn a_switch_that_waits_for_a_person_is_named() {
    let mut lab = edited_in_the_middle();
    let troubles = lab.troubles();
    assert_eq!(troubles.len(), 1, "{troubles:?}");
    assert_eq!(troubles[0]["candidate_id"], "cand-2");
    assert_eq!(troubles[0]["code"], NAMED);
    let old = json!(lab.wished("cand-1"));
    for turn in 0..12 {
        let name = format!("meanwhile-{turn}");
        assert_eq!(served(&mut lab, &name), ("old".into(), old.clone()));
    }
    assert_eq!(lab.step_refused("promotion.promote", "cand-2"), NAMED);
    // The person puts the file of the new version there, and the next start ends the switch.
    std::fs::write(lab.live_file(PART), text(NEW)).unwrap();
    lab.again(&[]);
    assert_eq!(lab.troubles(), Vec::<Value>::new());
    assert_eq!(lab.status("cand-2"), "promoted");
    ok(&mut lab.owner, "kernel.ping", json!({}));
}

/// Nobody switches its files now, so a no counts at once. What the person has written stays theirs.
#[test]
fn a_no_ends_a_switch_that_waits_for_a_person() {
    for word in ["promotion.reject", "promotion.roll_back"] {
        let mut lab = edited_in_the_middle();
        let ask =
            json!({"command_id": "the-no", "candidate_id": "cand-2", "reason": "Δεν το θέλω"});
        let said = lab.owner.call(word, ask);
        assert_eq!(code_of(&said), "no code", "{word}: {said}");
        let old = lab.wished("cand-1");
        assert_eq!(lab.live(PART), Some(old), "{word}");
        assert_eq!(lab.open_rows(), 0, "{word}");
        assert_eq!(failed(&mut lab), 1, "{word}");
        assert_eq!(std::fs::read_to_string(lab.live_file(PART)).unwrap(), MINE);
        // It is an edited file like every other one now, and the part goes on when the person is done with it.
        assert_eq!(
            code_of(&lab.undo("cand-1", json!({}))),
            "ERR_HUMAN_DRIFT_DETECTED"
        );
        std::fs::write(lab.live_file(PART), text(OLD)).unwrap();
        lab.in_use("cand-3", PART, "Κράτα και το αρχείο.");
    }
}

/// Its new version has done harm while the switch was under way, and nobody could look before the program was killed.
#[test]
fn harm_ends_a_canary_whose_switch_was_cut_off() {
    let (mut lab, ask) = at_the_door();
    let _held = lab.held_at("store.switch.after_replace", "promotion.promote", &ask);
    let mut number = 0;
    let mut task = loop {
        number += 1;
        let task = lab.begun(&format!("w-{number}"), PILOT);
        if task.has_new("cand-2") {
            break task;
        }
        task.ends(Task::Good);
    };
    task.reaches("ERR_RING0");
    lab.kernel.child.kill().unwrap();
    lab.kernel.child.wait().unwrap();
    std::fs::write(lab.live_file(PART), MINE).unwrap();
    lab.next_kernel();
    assert_eq!(lab.status("cand-2"), "canary");
    lab.begun("later", PILOT);
    let story = lab.story("cand-2");
    assert_eq!(story["status"], "rolled_back", "{story}");
    assert!(story["reason"].as_str().unwrap().contains("ERR_RING0"));
    assert_eq!((lab.open_rows(), failed(&mut lab)), (0, json!(1)));
}

/// The switch was cut off, and the version to which it has to go back is damaged. Then there is no version whose bytes are known, so the part
/// is left out and named, and its change counts as one that has failed. The way back stays open, and the part can be put away.
#[test]
fn a_part_without_a_whole_version_is_left_out_and_named() {
    for way in ["undo", "archive"] {
        let (mut lab, ask) = at_the_door();
        lab.dead_at("store.switch.after_live", "promotion.promote", &ask);
        let old = lab.wished("cand-1");
        damage_version(&lab, &old);
        lab.next_kernel();
        assert_eq!(served(&mut lab, "one"), ("old".into(), Value::Null));
        let troubles = lab.troubles();
        let is_named = |one: &Value| {
            one["code"] == "ERR_ARTIFACT_CORRUPT"
                && one["artifact_id"] == PART
                && one["candidate_id"] == "cand-2"
        };
        assert!(troubles.iter().any(is_named), "{troubles:?}");
        assert_eq!(lab.status("cand-2"), "rolled_back", "{way}");
        assert_eq!(failed(&mut lab), 1, "{way}");
        if way == "undo" {
            let done = lab.undo("cand-1", json!({}));
            assert_eq!(done["result"]["status"], "rolled_back", "{done}");
            assert_eq!(lab.live(PART), None);
        } else {
            let put_away = lab.owner.call(
                "store.archive_organ",
                json!({"command_id": "a", "artifact_id": PART}),
            );
            assert_eq!(code_of(&put_away), "no code", "{put_away}");
        }
        assert!(!lab.live_files().into_values().any(|file| file == text(NEW)));
        lab.again(&[]);
        assert_eq!(lab.open_rows(), 0, "{way}");
        assert_eq!(lab.troubles(), Vec::<Value>::new(), "{way}");
    }
}
