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
        // Sessions go on meanwhile. What they show says nothing before the switch is at its end.
        lab.sessions("cand-2", 12, |arm| {
            if arm == "new" { Task::Bad } else { Task::Good }
        });
        assert_eq!(lab.status("cand-2"), "canary", "{point}");
        assert_eq!(held.go_on()["result"]["status"], "promoted", "{point}");
        assert_eq!(lab.open_rows(), 0, "{point}");
        // Now it is in use, and the way back is open.
        assert_eq!(
            lab.undo("cand-2", json!({}))["result"]["status"],
            "rolled_back"
        );
        assert_eq!(lab.live_file(PART).exists(), true);
        assert_eq!(
            std::fs::read_to_string(lab.live_file(PART)).unwrap(),
            text(OLD)
        );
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

/// A person has changed a file in the middle of a switch that was cut off. The start leaves both and says so.
#[test]
fn a_switch_that_waits_for_a_person_is_named() {
    let (mut lab, ask) = at_the_door();
    lab.dead_at("store.switch.after_replace", "promotion.promote", &ask);
    std::fs::write(lab.live_file(PART), "Δικό μου.").unwrap();
    lab.next_kernel();
    let troubles = lab.troubles();
    assert_eq!(troubles.len(), 1, "{troubles:?}");
    assert_eq!(troubles[0]["candidate_id"], "cand-2");
    assert_eq!(troubles[0]["code"], "ERR_RECONCILE_REQUIRED");
    // A no would leave the pointer at a version that nobody wants.
    let said = no(&mut lab);
    assert_eq!(code_of(&said), "ERR_RECONCILE_REQUIRED", "{said}");
    // The person puts the file of the new version there, and the next start ends the switch.
    std::fs::write(lab.live_file(PART), text(NEW)).unwrap();
    lab.again(&[]);
    assert_eq!(lab.troubles(), Vec::<Value>::new());
    assert_eq!(lab.status("cand-2"), "promoted");
    ok(&mut lab.owner, "kernel.ping", json!({}));
}
