//! A record that does not read any more, for example after somebody has written into the ledger. It stops what goes forward. It never stops the
//! way back, the work of other sessions or the start of the kernel (plan §10.4, Appendix J4).
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::evolving::{Lab, PILOT, Task, code_of, text};
use common::machine::ok;
use serde_json::{Value, json};

const PART: &str = "rule.follow-up";
const OLD: &str = "Κράτα το έργο.";
const BAD: &str = "Ξέχνα το έργο.";
const WHY: &str = "Δεν μου άρεσε";

/// Everything that belongs to a change, damaged one after the other. `?` is its name.
const DAMAGE: [&str; 13] = [
    "UPDATE evolution_candidates SET summary_json = '{' WHERE candidate_id = '?'",
    "UPDATE evolution_candidates SET authors_json = '[' WHERE candidate_id = '?'",
    "UPDATE change_contracts SET expected_fixes_json = '{' WHERE candidate_id = '?'",
    "UPDATE gate_decisions SET decision_json = '{' WHERE candidate_id = '?'",
    "UPDATE rollouts SET look_json = '{' WHERE candidate_id = '?'",
    "UPDATE rollouts SET promoted_at = x'00' WHERE candidate_id = '?'",
    "DELETE FROM rollouts WHERE candidate_id = '?'",
    "DELETE FROM change_contracts WHERE candidate_id = '?'",
    // What a person or a model has written, and what is no text any more.
    "UPDATE evolution_candidates SET reason = x'00ff' WHERE candidate_id = '?'",
    "UPDATE evolution_candidates SET cluster_id = x'00ff' WHERE candidate_id = '?'",
    "UPDATE evolution_candidates SET artifact_type = x'00ff' WHERE candidate_id = '?'",
    "UPDATE evolution_candidates SET artifact_id = x'00ff' WHERE candidate_id = '?'",
    "UPDATE evolution_candidates SET baseline_sha256 = x'00ff' WHERE candidate_id = '?'",
];
/// A look is made anew each time, and a reason explains something and decides nothing.
const HARMLESS: [&str; 2] = [DAMAGE[4], DAMAGE[8]];

fn damage(lab: &Lab, sql: &str, id: &str) {
    lab.raw(&sql.replace('?', id));
}

fn row_of(lab: &Lab, id: &str) -> (String, Option<String>) {
    let sql = "SELECT status, reason FROM evolution_candidates WHERE candidate_id = ?1";
    let read = |tx: &harness_ledger::Transaction<'_>| {
        Ok(tx.query_row(sql, [id], |row| Ok((row.get(0)?, row.get(1)?)))?)
    };
    lab.ledger().write(read).unwrap()
}

fn files(lab: &Lab) -> Vec<String> {
    lab.live_files().into_values().collect()
}

fn failed(lab: &mut Lab) -> Value {
    ok(&mut lab.owner, "ability.brake", json!({}))["everybody"]["failed"].clone()
}

#[test]
fn a_change_whose_record_is_damaged_can_be_taken_back() {
    for sql in DAMAGE {
        let mut lab = Lab::new();
        lab.in_use("cand-1", PART, OLD);
        let before = lab.begun("before", "proj-other");
        lab.in_use("cand-2", PART, BAD);
        damage(&lab, sql, "cand-2");
        // Whoever looks at it sees where it stands, and that something is missing.
        let story = lab.story("cand-2");
        assert_eq!(story["status"], "promoted", "{sql}: {story}");
        assert_eq!(
            story["is_damaged"],
            !HARMLESS.contains(&sql),
            "{sql}: {story}"
        );
        assert_eq!(story["artifact_id"], PART, "{sql}: {story}");
        // Nobody else hears anything of it: a new session, one that was there before, and whoever asks for all changes.
        lab.session("new", PILOT, |_| Task::Good);
        lab.arms(&before.run);
        let all = json!({"limit": 10, "cursor": null});
        let page = ok(&mut lab.system, "promotion.candidates", all);
        let read = [&page["items"], &page["unreadable"]].map(|list| list.as_array().unwrap().len());
        assert_eq!(read.iter().sum::<usize>(), 2, "{sql}: {page}");
        let done = lab.undo("cand-2", json!({}));
        assert_eq!(done["result"]["status"], "rolled_back", "{sql}: {done}");
        assert_eq!(done["result"]["reason"], WHY, "{sql}: {done}");
        assert_eq!(files(&lab), [text(OLD)], "{sql}");
        assert_eq!(lab.open_rows(), 0, "{sql}");
        assert_eq!(failed(&mut lab), 1, "{sql}");
        lab.again(&[]);
        let done = lab.undo("cand-1", json!({}));
        assert_eq!(done["result"]["status"], "rolled_back", "{sql}: {done}");
        assert!(files(&lab).is_empty(), "{sql}");
    }
}

#[test]
fn a_change_whose_record_is_damaged_ends_also_before_it_is_in_use() {
    for sql in DAMAGE {
        let mut lab = Lab::new();
        lab.in_canary("cand-1", PART, OLD);
        damage(&lab, sql, "cand-1");
        let done = lab.undo("cand-1", json!({}));
        assert_eq!(done["result"]["status"], "rolled_back", "{sql}: {done}");
        assert_eq!(
            row_of(&lab, "cand-1"),
            ("rolled_back".into(), Some(WHY.into()))
        );
        assert_eq!(failed(&mut lab), 1, "{sql}");
    }
}

#[test]
fn the_last_good_state_comes_back_past_a_damaged_record() {
    for sql in [0, 3, 5, 6, 8, 9, 10, 11, 12].map(|at| DAMAGE[at]) {
        let mut lab = Lab::new();
        lab.in_use("cand-1", PART, OLD);
        let good = lab.live_files();
        let seen = ok(&mut lab.owner, "store.last_good", json!({}))["live_sha256"].clone();
        ok(
            &mut lab.owner,
            "store.keep_good",
            json!({"live_sha256": seen}),
        );
        lab.in_use("cand-2", PART, BAD);
        damage(&lab, sql, "cand-2");
        // The owner sees what would move before they say yes.
        let shown = ok(&mut lab.owner, "store.last_good", json!({}));
        assert_eq!(
            shown["back"]["parts"][0]["artifact_id"], PART,
            "{sql}: {shown}"
        );
        let ask = json!({"command_id": "back", "state_id": shown["state"]["state_id"]});
        let done = ok(&mut lab.owner, "store.restore_good", ask);
        assert_eq!(done["left"], json!([]), "{sql}: {done}");
        assert_eq!((lab.live_files(), lab.open_rows()), (good, 0), "{sql}");
        let why = "the owner went back to the last good state";
        assert_eq!(
            row_of(&lab, "cand-2"),
            ("rolled_back".into(), Some(why.into())),
            "{sql}"
        );
        lab.again(&[]);
        assert_eq!(files(&lab), [text(OLD)], "{sql}");
    }
}

#[test]
fn a_damaged_change_that_waits_does_not_stop_the_undo_of_another_one() {
    for sql in [0, 9, 10, 12].map(|at| DAMAGE[at]) {
        let mut lab = Lab::new();
        lab.in_use("cand-1", PART, OLD);
        lab.in_use("cand-2", PART, BAD);
        lab.in_canary("cand-3", PART, "Κράτα και το αρχείο.");
        damage(&lab, sql, "cand-3");
        let done = lab.undo("cand-2", json!({}));
        assert_eq!(done["result"]["status"], "rolled_back", "{sql}: {done}");
        assert_eq!((files(&lab), lab.open_rows()), (vec![text(OLD)], 0));
        // The version that it was compared with is not live any more. It ends by what does read, and somebody is told.
        assert_eq!(row_of(&lab, "cand-3").0, "undecided", "{sql}");
        let troubles = lab.troubles();
        assert_eq!(troubles.len(), 1, "{sql}: {troubles:?}");
        assert_eq!(troubles[0]["candidate_id"], "cand-3", "{sql}");
        lab.again(&[]);
        lab.in_use("cand-4", PART, "Κράτα και τον κλάδο.");
    }
}

/// A session with the new version goes against a safety rule.
fn harms(lab: &mut Lab, id: &str) {
    let mut task = (0..)
        .map(|number| lab.begun(&format!("harm-{number}"), PILOT))
        .find(|task| task.has_new(id))
        .unwrap();
    task.reaches("ERR_RING0");
}

/// The sessions are asked before anything else ends the change. What they have shown is a failure, and not a change that nobody knows
/// anything against and that may come again.
fn is_a_failure(lab: &mut Lab, id: &str, failures: i64) {
    let (status, reason) = row_of(lab, id);
    assert_eq!(status, "rolled_back", "{reason:?}");
    assert!(reason.unwrap().contains("ERR_RING0"));
    assert_eq!(failed(lab), failures);
}

#[test]
fn a_damaged_canary_that_did_harm_ends_as_a_failure() {
    for sql in [0, 1, 2, 5, 6, 7, 10, 11, 12].map(|at| DAMAGE[at]) {
        let mut lab = Lab::new();
        lab.in_canary("cand-2", PART, BAD);
        harms(&mut lab, "cand-2");
        damage(&lab, sql, "cand-2");
        let next = lab.begun("next", PILOT);
        assert!(next.arms.is_empty(), "{sql}: {:?}", next.arms);
        is_a_failure(&mut lab, "cand-2", 1);
        assert_eq!(lab.troubles().len(), 1, "{sql}: {:?}", lab.troubles());
    }
}

/// The owner takes another change of the part back, before any session has come that would have looked.
#[test]
fn an_overtaken_canary_that_did_harm_ends_as_a_failure() {
    for is_damaged in [false, true] {
        let mut lab = Lab::new();
        lab.in_use("cand-1", PART, OLD);
        lab.in_use("cand-2", PART, BAD);
        lab.in_canary("cand-3", PART, "Κράτα και το αρχείο.");
        harms(&mut lab, "cand-3");
        if is_damaged {
            damage(&lab, DAMAGE[0], "cand-3");
        }
        let done = lab.undo("cand-2", json!({}));
        assert_eq!(done["result"]["status"], "rolled_back", "{done}");
        is_a_failure(&mut lab, "cand-3", 2);
    }
}

/// The reason of an undo stands beside the change until its switch is at its end. When it does not read then, the switch ends without it.
#[test]
fn an_undo_whose_reason_does_not_read_ends_at_the_start() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, OLD);
    lab.in_use("cand-2", PART, BAD);
    let ask = json!({"candidate_id": "cand-2", "reason": WHY});
    lab.dead_at("store.switch.after_replace", "promotion.roll_back", &ask);
    lab.raw("UPDATE undos SET reason = x'00ff'");
    lab.next_kernel();
    assert_eq!((lab.open_rows(), files(&lab)), (0, vec![text(OLD)]));
    let why = "an older version of the part was put back";
    assert_eq!(
        row_of(&lab, "cand-2"),
        ("rolled_back".into(), Some(why.into()))
    );
    assert_eq!(failed(&mut lab), 1);
}

#[test]
fn a_damaged_canary_keeps_nobody_from_working() {
    for sql in [0, 1, 2, 5, 6, 7, 9, 10, 11, 12].map(|at| DAMAGE[at]) {
        let mut lab = Lab::new();
        lab.in_canary("cand-1", PART, OLD);
        lab.in_canary("cand-2", "rule.second", "Μένει.");
        damage(&lab, sql, "cand-1");
        // Nobody can say what it is any more, so no session gets it, and it does not wait for ever.
        lab.sessions("cand-2", 20, |_| Task::Good);
        let went = lab.session("after", PILOT, |_| Task::Good);
        assert!(!went.arms.contains_key("cand-1"), "{sql}: {:?}", went.arms);
        assert!(went.arms.contains_key("cand-2"), "{sql}: {:?}", went.arms);
        assert_eq!(row_of(&lab, "cand-1").0, "undecided", "{sql}");
        let troubles = lab.troubles();
        assert_eq!(troubles[0]["candidate_id"], "cand-1", "{sql}: {troubles:?}");
        let story = lab.step("promotion.promote", "cand-2");
        assert_eq!(story["status"], "promoted", "{sql}: {story}");
    }
}

/// The row of the switch itself. Nobody can finish it, and the parts beside it are not its business.
#[test]
fn a_damaged_row_of_the_journal_stops_only_its_own_part() {
    for sql in [
        "UPDATE promotion_journal SET new_sha256 = 'zz' WHERE state = 'prepared'",
        "UPDATE promotion_journal SET new_sha256 = x'00' WHERE state = 'prepared'",
    ] {
        let mut lab = Lab::new();
        lab.in_use("cand-1", "rule.second", "Μένει.");
        lab.in_use("cand-2", PART, OLD);
        lab.in_canary("cand-3", PART, BAD);
        lab.sessions("cand-3", 20, |_| Task::Good);
        let ask = json!({"candidate_id": "cand-3"});
        lab.dead_at("store.switch.after_replace", "promotion.promote", &ask);
        lab.raw(sql);
        lab.next_kernel();
        assert!(!lab.troubles().is_empty(), "{sql}");
        lab.session("after", PILOT, |_| Task::Good);
        let done = lab.undo("cand-1", json!({}));
        assert_eq!(done["result"]["status"], "rolled_back", "{sql}: {done}");
    }
}

const OPEN: &str = "state NOT IN ('finalized', 'reverted')";

/// The row of an undo names no change, so nothing in the ledger says any more what it was about. The live version says it: when it has moved,
/// the undo is done, and when it has not, the undo has not happened.
#[test]
fn a_damaged_row_of_an_undo_ends_as_the_live_version_says() {
    let point = |name: &str| format!("store.switch.{name}");
    for (at, is_done) in [
        ("after_live", false),
        ("after_replace", true),
        ("after_switched", true),
    ] {
        for (what, has_before) in [
            ("new_sha256 = 'zz'", true),
            ("new_sha256 = x'00', artifact_id = x'00ff'", true),
            ("new_sha256 = 'zz'", false),
        ] {
            let case = format!("{at}, {what}, {has_before}");
            let mut lab = Lab::new();
            if has_before {
                lab.in_use("cand-1", PART, OLD);
            }
            lab.in_use("cand-2", PART, BAD);
            let ask = json!({"candidate_id": "cand-2", "reason": WHY});
            lab.dead_at(&point(at), "promotion.roll_back", &ask);
            lab.raw(&format!("UPDATE promotion_journal SET {what} WHERE {OPEN}"));
            lab.next_kernel();
            assert_eq!(lab.open_rows(), 0, "{case}");
            assert_eq!(lab.troubles().len(), 1, "{case}: {:?}", lab.troubles());
            let old: Vec<String> = has_before.then(|| text(OLD)).into_iter().collect();
            if !is_done {
                assert_eq!(lab.status("cand-2"), "promoted", "{case}");
                assert_eq!(files(&lab), [text(BAD)], "{case}");
                let done = lab.undo("cand-2", json!({}));
                assert_eq!(done["result"]["status"], "rolled_back", "{case}: {done}");
            }
            let ended = ("rolled_back".to_owned(), Some(WHY.to_owned()));
            assert_eq!(row_of(&lab, "cand-2"), ended, "{case}");
            assert_eq!((files(&lab), failed(&mut lab)), (old, json!(1)), "{case}");
            // The next change starts from what is live, and its undo leads back there.
            lab.in_use("cand-3", PART, "Κράτα το αρχείο.");
            let before = lab.story("cand-3")["before_sha256"].clone();
            let wanted = has_before.then(|| lab.wished("cand-1"));
            assert_eq!(before, json!(wanted), "{case}");
        }
    }
}

/// Neither the row nor its change says from where to where the switch went.
#[test]
fn a_damaged_row_of_a_damaged_change_ends_as_the_live_version_says() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, OLD);
    lab.in_canary("cand-2", PART, "Κράτα και τον κλάδο.");
    lab.sessions("cand-2", 20, |_| Task::Good);
    let ask = json!({"candidate_id": "cand-2"});
    lab.dead_at("store.switch.after_replace", "promotion.promote", &ask);
    lab.raw(
        "UPDATE evolution_candidates SET baseline_sha256 = x'00ff' WHERE candidate_id = 'cand-2'",
    );
    lab.raw(&format!(
        "UPDATE promotion_journal SET new_sha256 = 'zz', candidate_id = NULL WHERE {OPEN}"
    ));
    lab.next_kernel();
    assert_eq!(
        (row_of(&lab, "cand-2").0.as_str(), lab.open_rows()),
        ("promoted", 0)
    );
    let done = lab.undo("cand-2", json!({}));
    assert_eq!(done["result"]["status"], "rolled_back", "{done}");
    assert_eq!(files(&lab), [text(OLD)]);
}

/// A program can have closed the row of an undo as if nothing had happened. Whoever takes the change back is not told that it is done.
#[test]
fn an_undo_that_has_nothing_to_move_is_written_down_all_the_same() {
    for has_before in [true, false] {
        let mut lab = Lab::new();
        if has_before {
            lab.in_use("cand-1", PART, OLD);
        }
        lab.in_use("cand-2", PART, BAD);
        let ask = json!({"candidate_id": "cand-2", "reason": "Κάνει κακό"});
        lab.dead_at("store.switch.after_switched", "promotion.roll_back", &ask);
        lab.raw(&format!(
            "UPDATE promotion_journal SET state = 'reverted' WHERE {OPEN}"
        ));
        lab.next_kernel();
        assert_eq!(lab.status("cand-2"), "promoted");
        let done = lab.undo("cand-2", json!({}));
        assert_eq!(done["result"]["status"], "rolled_back", "{done}");
        assert_eq!(done["result"]["reason"], WHY, "{done}");
        assert_eq!(
            (failed(&mut lab), files(&lab).len()),
            (json!(1), usize::from(has_before))
        );
    }
}

/// The reason of an undo belongs to the switch for which it was written, and to no other one.
#[test]
fn the_reason_of_an_undo_that_never_was_is_not_told_later() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, OLD);
    lab.in_use("cand-2", PART, "Κράτα και τον κλάδο.");
    lab.in_use("cand-3", PART, "Κράτα και το αρχείο.");
    let ask = json!({"candidate_id": "cand-2", "reason": WHY, "with_later": true});
    lab.killed_at(
        "kernel.roll_back.before_switch",
        "promotion.roll_back",
        &ask,
    );
    let both = ["cand-2", "cand-3"].map(|id| lab.status(id));
    assert_eq!(both, ["promoted", "promoted"]);
    // Only the last one goes now, in another way.
    let two = lab.wished("cand-2");
    let ask = json!({"artifact_id": PART, "sha256": two});
    ok(&mut lab.owner, "store.rollback", ask);
    let story = lab.story("cand-3");
    assert_eq!(story["status"], "rolled_back", "{story}");
    assert_eq!(story["reason"], "an older version of the part was put back");
    assert_eq!(failed(&mut lab), 1, "it went for itself");
    assert_eq!(lab.status("cand-2"), "promoted");
}

/// A link in the place of a part leads to files of somebody else, and the kernel has no business there.
#[test]
fn a_link_in_the_place_of_a_part_is_not_followed() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, OLD);
    lab.in_canary("cand-2", PART, BAD);
    lab.sessions("cand-2", 20, |_| Task::Good);
    let live = lab.live_file(PART);
    let part = live.ancestors().nth(2).unwrap();
    let outside = lab.home.marker("mine");
    std::fs::rename(part, &outside).unwrap();
    std::os::unix::fs::symlink(&outside, part).unwrap();
    let before = names_in(&outside);
    let refused = lab.try_step("promotion.promote", "cand-2");
    assert_eq!(code_of(&refused), "ERR_ARTIFACT_PATH", "{refused}");
    let undo = lab.undo("cand-1", json!({}));
    assert_eq!(code_of(&undo), "ERR_ARTIFACT_PATH", "{undo}");
    lab.again(&[]);
    assert_eq!(names_in(&outside), before);
    // With the folder in its place again everything goes on.
    std::fs::remove_file(part).unwrap();
    std::fs::rename(&outside, part).unwrap();
    assert_eq!(
        lab.undo("cand-1", json!({}))["result"]["status"],
        "rolled_back"
    );
}

/// Every file below a folder with its text.
fn names_in(folder: &std::path::Path) -> Vec<(std::path::PathBuf, Vec<u8>)> {
    let mut found = Vec::new();
    for one in std::fs::read_dir(folder).unwrap() {
        let path = one.unwrap().path();
        if path.is_dir() {
            found.extend(names_in(&path));
        } else {
            found.push((path.clone(), std::fs::read(&path).unwrap()));
        }
    }
    found.sort();
    found
}
