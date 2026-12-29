//! What can go wrong on the way of a change into use: two changes at once, harm that shows late, a key that is lost, a no
//! in the middle (plan §10.1, §10.4). On the real kernel with real sessions.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::evolving::{Lab, PILOT, Task, code_of, text};
use common::machine::{contract, ok, refused, submit};
use common::seen::taught;
use common::work::{moves, token_of, worker};
use serde_json::json;
use std::cell::Cell;
use std::time::{Duration, Instant};

const PART: &str = "rule.follow-up";

/// The new version is bad in these of its sessions, counted from 1. The old one is always good.
fn sessions_bad_in(lab: &mut Lab, id: &str, new: u32, is_bad: impl Fn(u32) -> bool) {
    let had = Cell::new(0);
    lab.sessions(id, new, |arm| {
        if arm != "new" {
            return Task::Good;
        }
        had.set(had.get() + 1);
        if is_bad(had.get()) {
            Task::Bad
        } else {
            Task::Good
        }
    });
}

#[test]
fn of_two_changes_at_once_only_the_bad_one_goes_back() {
    let mut lab = Lab::new();
    lab.in_canary("cand-good", "rule.good", "Κράτα το έργο.");
    lab.in_canary("cand-bad", "rule.bad", "Ξέχνα το έργο.");
    let mut both = 0;
    let mut had = 0;
    while had < 20 {
        let name = format!("s-{both}-{had}-{}", lab.count("SELECT count(*) FROM runs"));
        let went = lab.session(&name, PILOT, |arms| {
            if arms.get("cand-bad").is_some_and(|arm| arm == "new") {
                Task::Bad
            } else {
                Task::Good
            }
        });
        let is_new = |id: &str| went.arms.get(id).is_some_and(|arm| arm == "new");
        both += u32::from(is_new("cand-good") && is_new("cand-bad"));
        had += u32::from(is_new("cand-good"));
    }
    let story = lab.story("cand-bad");
    assert_eq!(story["status"], "rolled_back", "{story}");
    // Some of the harm fell on sessions that had both, and the good one still comes into use.
    let story = lab.step("promotion.promote", "cand-good");
    assert_eq!(story["status"], "promoted", "both in {both}: {story}");
    let files: Vec<String> = lab.live_files().into_values().collect();
    assert_eq!(files, [text("Κράτα το έργο.")]);
}

#[test]
fn harm_that_shows_only_in_the_last_sessions_is_no_pass() {
    let mut lab = Lab::new();
    lab.in_canary("cand-1", PART, "Κράτα το έργο.");
    sessions_bad_in(&mut lab, "cand-1", 20, |number| number >= 18);
    // Twenty sessions are there, and three of them speak against it.
    let story = lab.step("promotion.promote", "cand-1");
    assert_eq!(
        (&story["status"], &story["waits_for"]),
        (&json!("canary"), &json!("sessions")),
        "{story}"
    );
    assert_eq!(story["way"]["look"]["new"]["unsolved"], 3);
    assert_eq!(lab.live(PART), None);
    // It goes on like that, and then it is clear.
    sessions_bad_in(&mut lab, "cand-1", 10, |_| true);
    let story = lab.story("cand-1");
    assert_eq!(story["status"], "rolled_back", "{story}");
    let sessions = story["way"]["look"]["new"]["sessions"].as_i64().unwrap();
    assert!((21..=24).contains(&sessions), "{sessions}");
}

#[test]
fn a_doubt_that_the_next_sessions_do_not_confirm_ends() {
    let mut lab = Lab::new();
    lab.in_canary("cand-1", PART, "Κράτα το έργο.");
    sessions_bad_in(&mut lab, "cand-1", 20, |number| {
        [4, 11, 19].contains(&number)
    });
    assert_eq!(lab.step("promotion.promote", "cand-1")["status"], "canary");
    lab.sessions("cand-1", 12, |_| Task::Good);
    let story = lab.step("promotion.promote", "cand-1");
    assert_eq!(story["status"], "promoted", "{story}");
}

#[test]
fn one_part_has_one_open_change() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, "Κράτα το έργο.");
    lab.in_canary("cand-2", PART, "Κράτα και τον κλάδο.");
    let wish = lab.wish("cand-3", PART, "Κράτα και το αρχείο.", |_| {});
    let answer = lab.system.call("promotion.propose", wish);
    let said = answer["error"]["message"].as_str().unwrap();
    assert!(said.contains("cand-2"), "it names the open one: {answer}");
    // The person says no to both, and teaches something about the same part.
    lab.undo("cand-2", json!({}));
    lab.in_canary("cand-4", PART, "Κράτα και τη γλώσσα.");
    lab.undo("cand-4", json!({}));
    lab.taught("lesson-1", PART, "Κράτα ό,τι λέω εγώ.");
    let files: Vec<String> = lab.live_files().into_values().collect();
    assert_eq!(files, [text("Κράτα ό,τι λέω εγώ.")]);
    for id in ["cand-2", "cand-4"] {
        assert_eq!(lab.status(id), "rolled_back");
    }
    assert!(lab.session("after", PILOT, |_| Task::Good).arms.is_empty());
}

#[test]
fn without_the_key_a_yes_is_worth_nothing_and_going_back_works() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, "Κράτα το έργο.");
    for (id, part) in [("cand-2", PART), ("cand-3", "rule.third")] {
        lab.propose(id, part, &format!("Λόγια του {id}."), |_| {});
        lab.decide(id, "accept", "owner", 0.0);
        lab.approve(id);
    }
    lab.step("promotion.start_shadow", "cand-2");
    lab.step("promotion.start_canary", "cand-2");
    lab.kernel.stop();
    std::fs::remove_file(lab.home.path().join("secrets/vault.enc")).unwrap();
    lab.again(&[]);
    // The kernel makes a new key, and the old mark does not fit it.
    let shadow = lab.step_refused("promotion.start_shadow", "cand-3");
    assert_eq!(shadow, "ERR_APPROVAL_TAMPERED");
    lab.sessions("cand-2", 20, |_| Task::Good);
    let promote = lab.step_refused("promotion.promote", "cand-2");
    assert_eq!(promote, "ERR_APPROVAL_TAMPERED");
    // A second yes takes the place of none, so the owner takes both back. Nothing that is live needs the key.
    for id in ["cand-2", "cand-3"] {
        let done = lab.undo(id, json!({}));
        assert_eq!(done["result"]["status"], "rolled_back", "{done}");
    }
    let done = lab.undo("cand-1", json!({}));
    assert_eq!(done["result"]["status"], "rolled_back", "{done}");
    assert_eq!(lab.live_files().len(), 0);
}

#[test]
fn an_owner_who_says_no_in_the_middle_is_heard_at_once() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, "Κράτα το έργο.");
    lab.in_canary("cand-2", PART, "Κράτα και τον κλάδο.");
    // A session that has the new version is open while the owner says no.
    let run = (0..200)
        .find_map(|number| {
            let went = lab.session(&format!("open-{number}"), PILOT, |_| Task::Good);
            (went.arms["cand-2"] == "new").then_some(went.run)
        })
        .unwrap();
    let new = lab.wished("cand-2");
    let served = ok(
        &mut lab.system,
        "promotion.versions",
        json!({"run_id": run}),
    );
    assert!(served.to_string().contains(&new), "{served}");
    let done = lab.undo("cand-2", json!({}));
    assert_eq!(done["result"]["status"], "rolled_back", "{done}");
    let served = ok(
        &mut lab.system,
        "promotion.versions",
        json!({"run_id": run}),
    );
    assert!(
        !served.to_string().contains(&new),
        "gone at the next turn: {served}"
    );
    let ask = json!({"command_id": "late", "candidate_id": "cand-2"});
    let late = refused(&mut lab.system, "promotion.promote", ask);
    assert_ne!(late, "no code");
    // The same wish once more finds nothing left to do.
    let again = lab.undo("cand-2", json!({}));
    assert_eq!(again["result"]["status"], "rolled_back", "{again}");
    let files: Vec<String> = lab.live_files().into_values().collect();
    assert_eq!(files, [text("Κράτα το έργο.")]);
}

/// The kernel looks at the machine every few seconds only, so the test waits until it has seen it.
fn until_it_sees(lab: &mut Lab, reasons: &[&str]) {
    let until = Instant::now() + Duration::from_secs(60);
    loop {
        let machine = ok(&mut lab.system, "kernel.resource_status", json!({}))["machine"].clone();
        if machine["background_waits_for"] == json!(reasons) {
            break;
        }
        assert!(Instant::now() < until, "{machine}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// The first step of this change waits, for this reason and no other one.
fn waits(lab: &mut Lab, id: &str, reasons: &[&str]) {
    until_it_sees(lab, reasons);
    let answer = lab.try_step("promotion.start_shadow", id);
    assert_eq!(code_of(&answer), "ERR_PAUSED", "{answer}");
    let wanted = format!("background work waits: {}", reasons.join(", "));
    assert_eq!(answer["error"]["message"], json!(wanted));
}

/// The owner of a busy computer teaches something. It was tried already, and nothing but their yes is missing (plan §9.2, §10.6).
#[test]
fn what_a_person_has_taught_does_not_wait_for_a_quiet_computer() {
    let mut lab = Lab::new();
    lab.home
        .machine("proc/loadavg", "4000.00 0.05 0.01 1/500 12345\n");
    until_it_sees(&mut lab, &["load"]);
    let own = lab.trial("case-mine", "rule.other");
    assert_eq!(code_of(&own), "ERR_PAUSED", "{own}");
    // The name of a lesson alone opens nothing: nobody has taught this one.
    let named = lab.trial("lesson-of-nobody", "rule.named");
    assert_eq!(code_of(&named), "ERR_PAUSED", "{named}");
    lab.taught("lesson-1", "rule.mine", "Κράτα ό,τι λέω εγώ.");
    assert!(lab.live("rule.mine").is_some());
}

/// They correct it again on the same day. The rest between two trials of a part is for what the harness tries by itself (decision D250).
#[test]
fn a_second_correction_on_the_same_day_is_heard() {
    let mut lab = Lab::new();
    lab.taught("lesson-1", "rule.mine", "Κράτα ό,τι λέω εγώ.");
    assert_eq!(code_of(&lab.trial("case-own", "rule.mine")), "ERR_COOLDOWN");
    let named = lab.trial("lesson-of-nobody", "rule.mine");
    assert_eq!(code_of(&named), "ERR_COOLDOWN", "{named}");
    let (case, said) = taught("lesson-2", "rule.mine");
    ok(&mut lab.system, "ledger.record_telemetry", said);
    // Three trials for one case stay three.
    for number in 1..=3 {
        let begun = lab.trial(&case, "rule.mine");
        assert_eq!(code_of(&begun), "no code", "{number}: {begun}");
    }
    let fourth = lab.trial(&case, "rule.mine");
    assert_eq!(code_of(&fourth), "ERR_TRIAL_LIMIT", "{fourth}");
}

#[test]
fn what_goes_by_itself_waits_for_a_computer_with_nothing_better_to_do() {
    let mut lab = Lab::new();
    lab.accepted("cand-1", PART, "Κράτα το έργο.");
    lab.propose("cand-2", "rule.other", "Κράτα τον κλάδο.", |_| {});
    lab.decide("cand-2", "accept", "owner", 0.0);
    lab.approve("cand-2");
    let shadow = "promotion.start_shadow";
    let full = "MemTotal: 16384000 kB\nMemAvailable: 81920 kB\n";
    lab.home.machine("proc/meminfo", full);
    waits(&mut lab, "cand-1", &["memory"]);
    lab.home
        .machine("proc/loadavg", "4000.00 0.05 0.01 1/500 12345\n");
    waits(&mut lab, "cand-1", &["memory", "load"]);
    // A person waits for their task.
    let session = json!({"session_id": "sess-mine", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": PILOT});
    ok(&mut lab.system, "ledger.session_create", session);
    let caps = json!({"max_tokens": 1_000});
    let wish = contract("run-mine", "sess-mine", "/Users/example/project", caps);
    let token = token_of(&json!({"result": submit(&mut lab.system, wish, json!({}))}));
    let mut mine = worker(&lab.home, &token);
    ok(&mut mine, "run.append_event", moves("run-mine", "running"));
    lab.home.calm();
    waits(&mut lab, "cand-1", &["foreground"]);
    assert_eq!(lab.status("cand-1"), "evaluating");
    // What the owner has said yes to is no background work.
    assert_eq!(lab.step(shadow, "cand-2")["status"], "shadow");
    ok(
        &mut lab.owner,
        "run.cancel",
        json!({"command_id": "stop-mine", "run_id": "run-mine", "reason": "user_cancelled"}),
    );
    assert_eq!(lab.step(shadow, "cand-1")["status"], "shadow");
}
