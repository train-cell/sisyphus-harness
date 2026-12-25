//! A switch that is cut off by SIGKILL is finished or taken back, and the ledger says the same as the files (plan §10.4). The kernel is the
//! real one, and it dies at each point at which something was written and the next thing was not.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::evolving::{Lab, PILOT, Task, text};
use common::machine::ok;
use serde_json::{Value, json};

const PART: &str = "rule.follow-up";
const OLD: &str = "Κράτα το έργο.";
const NEW: &str = "Κράτα και τον κλάδο.";

const SWITCH: [&str; 4] = [
    "store.switch.after_prepare",
    "store.switch.after_live",
    "store.switch.after_replace",
    "store.switch.after_switched",
];

/// What is live, by the files and by the ledger. They have to say the same, and a version is there whole or not at all.
fn live(lab: &mut Lab, id: &str) -> Option<String> {
    let files: Vec<String> = lab.live_files().into_values().collect();
    let listed = lab.live(PART);
    assert_eq!(files.is_empty(), listed.is_none(), "{files:?} {listed:?}");
    let is_new = listed.as_ref() == Some(&lab.wished(id));
    let is_promoted = lab.status(id) == "promoted";
    assert_eq!(is_new, is_promoted, "{listed:?} {}", lab.story(id));
    let open =
        "SELECT count(*) FROM promotion_journal WHERE state NOT IN ('finalized', 'reverted')";
    assert_eq!(lab.count(open), 0);
    assert_eq!(
        lab.count("SELECT count(*) FROM commands WHERE status != 'done'"),
        0
    );
    files.into_iter().next()
}

#[test]
fn a_promotion_that_is_cut_off_is_done_or_not_and_the_same_call_ends_it() {
    let points = [
        "kernel.promote.before_switch",
        "kernel.promote.after_switch",
    ];
    for point in points.into_iter().chain(SWITCH) {
        let mut lab = Lab::new();
        lab.in_use("cand-1", PART, OLD);
        lab.in_canary("cand-2", PART, NEW);
        lab.sessions("cand-2", 20, |_| Task::Good);
        let ask = json!({"command_id": "the-same", "candidate_id": "cand-2"});
        lab.killed_at(point, "promotion.promote", &ask);
        let now = live(&mut lab, "cand-2");
        assert!(
            [Some(text(OLD)), Some(text(NEW))].contains(&now),
            "{point}: {now:?}"
        );
        // The caller asks again in the same words.
        let story = ok(&mut lab.system, "promotion.promote", ask);
        assert_eq!(story["status"], "promoted", "{point}: {story}");
        assert_eq!(live(&mut lab, "cand-2"), Some(text(NEW)), "{point}");
        let ends = "SELECT count(*) FROM change_ends WHERE candidate_id = 'cand-2' AND outcome = 'promoted'";
        assert_eq!(lab.count(ends), 1, "{point}: it came into use once");
        // The change can be taken back like any other one.
        lab.undo("cand-2", json!({}));
        assert_eq!(live(&mut lab, "cand-2"), Some(text(OLD)), "{point}");
    }
}

#[test]
fn an_undo_that_is_cut_off_is_ended_by_the_same_call() {
    let points = ["kernel.roll_back.before_switch"].into_iter().chain(SWITCH);
    for point in points {
        let mut lab = Lab::new();
        lab.in_use("cand-1", PART, OLD);
        lab.in_use("cand-2", PART, NEW);
        let ask =
            json!({"command_id": "the-same", "candidate_id": "cand-2", "reason": "Δεν μου άρεσε"});
        lab.killed_at(point, "promotion.roll_back", &ask);
        live(&mut lab, "cand-2");
        let story = ok(&mut lab.owner, "promotion.roll_back", ask);
        assert_eq!(
            (&story["status"], &story["reason"]),
            (&json!("rolled_back"), &json!("Δεν μου άρεσε")),
            "{point}"
        );
        assert_eq!(live(&mut lab, "cand-2"), Some(text(OLD)), "{point}");
        assert!(lab.session("after", PILOT, |_| Task::Good).arms.is_empty());
        let ends =
            "SELECT count(*) FROM change_ends WHERE candidate_id = 'cand-2' AND outcome = 'failed'";
        assert_eq!(lab.count(ends), 1, "{point}");
    }
}

#[test]
fn an_undo_over_edited_files_that_is_cut_off_is_ended_by_the_same_call() {
    const MINE: &str = "Δικά μου λόγια.\n";
    let points = [
        "kernel.roll_back.after_overwrite",
        "kernel.roll_back.before_switch",
    ];
    for point in points.into_iter().chain(SWITCH) {
        let mut lab = Lab::new();
        lab.in_use("cand-1", PART, OLD);
        lab.in_use("cand-2", PART, NEW);
        std::fs::write(lab.live_file(PART), MINE).unwrap();
        let edited = lab.edited(PART);
        let ask = json!({"command_id": "the-same", "candidate_id": "cand-2", "reason": "Δεν μου άρεσε", "edited_sha256": edited});
        lab.killed_at(point, "promotion.roll_back", &ask);
        // At each moment the words of the person are somewhere: in the part itself, or beside it.
        let is_kept = lab.edits_kept(PART, &edited) == Some(MINE.to_owned());
        let lies_there = lab.live_files().into_values().any(|text| text == MINE);
        assert!(is_kept || lies_there, "{point}");
        let story = ok(&mut lab.owner, "promotion.roll_back", ask);
        assert_eq!(story["status"], "rolled_back", "{point}");
        assert_eq!(live(&mut lab, "cand-2"), Some(text(OLD)), "{point}");
        assert_eq!(
            lab.edits_kept(PART, &edited).as_deref(),
            Some(MINE),
            "{point}"
        );
    }
}

#[test]
fn the_first_version_of_a_part_goes_away_whole_also_after_a_kill() {
    for point in SWITCH {
        let mut lab = Lab::new();
        lab.in_use("cand-1", PART, OLD);
        let ask =
            json!({"command_id": "the-same", "candidate_id": "cand-1", "reason": "Δεν μου άρεσε"});
        lab.killed_at(point, "promotion.roll_back", &ask);
        live(&mut lab, "cand-1");
        ok(&mut lab.owner, "promotion.roll_back", ask);
        assert_eq!(live(&mut lab, "cand-1"), None, "{point}");
    }
}

/// The good state holds one part. Since then it has changed, another one was taken away, and a third one has come.
fn with_three_parts_to_move() -> (Lab, std::collections::BTreeMap<String, String>, Value) {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, OLD);
    lab.in_use("cand-2", "rule.second", "Μένει.");
    let good = lab.live_files();
    let seen = ok(&mut lab.owner, "store.last_good", json!({}))["live_sha256"].clone();
    let state = ok(
        &mut lab.owner,
        "store.keep_good",
        json!({"live_sha256": seen}),
    );
    lab.in_use("cand-3", PART, NEW);
    lab.undo("cand-2", json!({}));
    lab.in_use("cand-4", "rule.third", "Καινούργιο.");
    assert_ne!(lab.live_files(), good);
    (lab, good, state["state_id"].clone())
}

#[test]
fn a_way_back_that_is_cut_off_goes_on_with_the_next_kernel() {
    let points = ["kernel.restore.after_plan", "kernel.restore.after_part"];
    for point in points.into_iter().chain(SWITCH) {
        let (mut lab, good, state) = with_three_parts_to_move();
        let ask = json!({"command_id": "the-same", "state_id": state});
        lab.killed_at(point, "store.restore_good", &ask);
        // The next kernel has gone on before anybody asked.
        assert_eq!(lab.live_files(), good, "{point}");
        assert_eq!(
            lab.count("SELECT count(*) FROM restores WHERE ended_at IS NULL"),
            0
        );
        for (id, status) in [
            ("cand-1", "promoted"),
            ("cand-3", "rolled_back"),
            ("cand-4", "rolled_back"),
        ] {
            assert_eq!(lab.status(id), status, "{point}: {id}");
        }
        let done = ok(&mut lab.owner, "store.restore_good", ask);
        assert_eq!((&done["parts"], &done["left"]), (&json!([]), &json!([])));
        assert_eq!(lab.live_files(), good, "{point}");
    }
}
