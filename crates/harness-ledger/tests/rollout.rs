//! The way of an accepted change into use and back (plan §10.1 steps 8 to 11, §10.4), on a real ledger with real sessions.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::hash_of;
use common::rollouts::{BAD, DAY, Day, GOOD, PILOT, RULES, World, code};
use harness_ledger::evolution::canary::{self, Verdict};
use harness_ledger::evolution::candidates::{self, CandidateStatus as S, Evidence, TrustRing};
use harness_ledger::evolution::proposals::{self, NewProposal};
use harness_ledger::evolution::rollout::{self, Choice, DecidedBy, NO_CHOICE, Yes};
use harness_ledger::journal::{self, JournalState as State};
use harness_protocol::contracts_generated::run_generated::Surface;
use harness_protocol::contracts_generated::telemetry_generated::OriginId;

const PART: &str = "rule.greek";

fn choice(what: &str, old: &str, new: &str) -> Choice {
    Choice {
        what: what.into(),
        old_choice: old.into(),
        new_choice: new.into(),
    }
}

#[test]
fn a_change_about_which_nobody_decides_goes_through_every_step_into_use() {
    let world = World::new();
    world.accepted("cand-1", PART, "automatic");
    assert_eq!(world.status("cand-1"), S::Evaluating);
    world.shadow("cand-1").unwrap();
    assert_eq!(world.status("cand-1"), S::Shadow);
    world.canary("cand-1").unwrap();
    assert_eq!(world.status("cand-1"), S::Canary);
    let switch = || {
        let (old, new) = (hash_of("v1"), hash_of("cand-1"));
        world.switch(PART, Some("cand-1"), Some(&old), &new)
    };
    assert_eq!(code(switch()), "ERR_APPROVAL_REQUIRED", "too early");
    assert!(journal::open_rows(&world.ledger).unwrap().is_empty());
    world.well("cand-1");
    switch().unwrap();
    assert_eq!(world.status("cand-1"), S::Promoted);
    let way = rollout::get(&world.ledger, "cand-1").unwrap().unwrap();
    assert_eq!(way.decided_by, DecidedBy::Automatic);
    assert_eq!(way.pilot_project_id.as_deref(), Some(PILOT));
    assert!(way.shadow_at.is_some() && way.canary_at.is_some() && way.promoted_at.is_some());
    assert!(way.approved_at.is_none());
}

#[test]
fn a_step_into_use_is_allowed_only_after_a_canary_that_ended_well() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    let may = || world.write(|tx| rollout::check_step(tx, "cand-1", S::Promoted));
    assert_eq!(
        code(may()),
        "ERR_APPROVAL_REQUIRED",
        "nobody has looked yet"
    );
    world.look("cand-1");
    assert_eq!(code(may()), "ERR_APPROVAL_REQUIRED", "too few sessions");
    world.well("cand-1");
    assert_eq!(code(may()), "fine");
    // The gate says something new, for example after a repeated trial. The way that has begun no longer stands on it.
    world.raw("UPDATE rollouts SET decision_sha256 = replace(hex(zeroblob(32)), '0', 'a')");
    assert_eq!(code(may()), "ERR_APPROVAL_REQUIRED");
}

#[test]
fn nothing_begins_without_an_accept_of_the_gate_for_this_version() {
    let world = World::new();
    world.propose("cand-1", PART, "cand-1", |_| {});
    assert_eq!(code(world.shadow("cand-1")), "ERR_APPROVAL_REQUIRED");
    world.decide("cand-1", "defer", "automatic");
    assert_eq!(code(world.shadow("cand-1")), "ERR_APPROVAL_REQUIRED");
    assert_eq!(
        world.refused(|tx| rollout::ask_owner_in(&world.ledger, tx, "cand-1", 1)),
        "ERR_APPROVAL_REQUIRED",
        "the owner is not asked about it either"
    );
    let jump = candidates::move_to(&world.ledger, "cand-1", S::Shadow, &Evidence::default());
    assert_ne!(code(jump), "fine");
    assert!(rollout::get(&world.ledger, "cand-1").unwrap().is_none());
}

#[test]
fn a_change_that_the_owner_decides_waits_for_the_yes() {
    let world = World::new();
    world.accepted("cand-1", PART, "owner");
    assert_eq!(code(world.shadow("cand-1")), "ERR_APPROVAL_REQUIRED");
    world
        .write(|tx| rollout::ask_owner_in(&world.ledger, tx, "cand-1", 2))
        .unwrap();
    assert_eq!(world.status("cand-1"), S::AwaitingApproval);
    assert_ne!(code(world.shadow("cand-1")), "fine");
    let yes = || {
        world.write(|tx| {
            rollout::approve_in(
                &world.ledger,
                tx,
                "cand-1",
                "2026-12-24T10:00:00.000Z",
                "mark",
            )
        })
    };
    yes().unwrap();
    assert_eq!(world.status("cand-1"), S::Approved);
    assert_ne!(code(yes()), "fine", "a second yes changes nothing");
    let kept = rollout::yes(&world.ledger, "cand-1").unwrap();
    let wanted = Yes::Marked("2026-12-24T10:00:00.000Z".into(), "mark".into());
    assert_eq!(kept, wanted);
    world.shadow("cand-1").unwrap();
    world.canary("cand-1").unwrap();
    assert_eq!(world.status("cand-1"), S::Canary);
}

/// A merge is the way into use without a shadow and a canary, so no part that the store gives out can take it.
#[test]
fn only_a_change_of_the_core_can_come_into_use_by_a_merge() {
    for (ring, wanted) in [
        (TrustRing::Ring2a, S::Approved),
        (TrustRing::Ring2b, S::Approved),
        (TrustRing::Ring1, S::Promoted),
    ] {
        let world = World::new();
        world.propose("cand-1", PART, "cand-1", |new| {
            new.candidate.trust_ring = ring;
        });
        world.decide("cand-1", "accept", "owner");
        let ledger = &world.ledger;
        let merge = || world.write(|tx| rollout::merged_in(ledger, tx, "cand-1"));
        assert_ne!(code(merge()), "fine", "nobody has said yes");
        world.raw(&format!(
            "UPDATE evolution_candidates SET conformance_receipt_sha256 = '{}'",
            hash_of("receipt")
        ));
        world
            .write(|tx| {
                rollout::ask_owner_in(ledger, tx, "cand-1", 2)?;
                rollout::approve_in(ledger, tx, "cand-1", "2026-12-24T10:00:00.000Z", "mark")
            })
            .unwrap();
        assert_eq!(code(merge()) == "fine", wanted == S::Promoted, "{ring:?}");
        assert_eq!(world.status("cand-1"), wanted, "{ring:?}");
    }
}

#[test]
fn a_yes_for_an_older_word_of_the_gate_is_worth_nothing() {
    let world = World::new();
    world.accepted("cand-1", PART, "owner");
    world
        .write(|tx| rollout::ask_owner_in(&world.ledger, tx, "cand-1", 2))
        .unwrap();
    world.raw("UPDATE rollouts SET decision_sha256 = replace(hex(zeroblob(32)), '0', 'a')");
    let refused = world.refused(|tx| {
        rollout::approve_in(
            &world.ledger,
            tx,
            "cand-1",
            "2026-12-24T10:00:00.000Z",
            "mark",
        )
    });
    assert_eq!(refused, "ERR_STALE_BASE");
    assert_eq!(world.status("cand-1"), S::AwaitingApproval);
}

#[test]
fn what_the_owner_says_yes_to_is_this_version_and_this_word_of_the_gate() {
    let world = World::new();
    world.accepted("cand-1", PART, "owner");
    let candidate = world.candidate("cand-1");
    let text = rollout::yes_of(&candidate, Some("a"), "now");
    assert_ne!(text, rollout::yes_of(&candidate, Some("b"), "now"));
    assert_ne!(text, rollout::yes_of(&candidate, Some("a"), "later"));
    let mut other = candidate;
    other.candidate_sha256 = hash_of("something else");
    assert_ne!(text, rollout::yes_of(&other, Some("a"), "now"));
}

#[test]
fn a_riskier_ring_needs_its_receipt_of_conformance() {
    let world = World::new();
    world.propose("cand-1", PART, "cand-1", |new| {
        new.candidate.trust_ring = TrustRing::Ring2b;
    });
    world.decide("cand-1", "accept", "owner");
    let ask =
        |world: &World| world.write(|tx| rollout::ask_owner_in(&world.ledger, tx, "cand-1", 2));
    assert_eq!(code(ask(&world)), "ERR_CONTRACT_RULE");
    world.raw(&format!(
        "UPDATE evolution_candidates SET conformance_receipt_sha256 = '{}'",
        hash_of("receipt")
    ));
    ask(&world).unwrap();
}

#[test]
fn a_lesson_of_a_person_needs_only_their_yes() {
    let world = World::new();
    let lesson = "lesson-1";
    world.lesson("cand-1", PART, lesson);
    let used = || {
        world.switch(
            PART,
            Some("cand-1"),
            Some(&hash_of("v1")),
            &hash_of("cand-1"),
        )
    };
    world
        .write(|tx| rollout::ask_owner_in(&world.ledger, tx, "cand-1", 0))
        .unwrap();
    let check = |to| world.write(|tx| rollout::check_step(tx, "cand-1", to));
    assert_ne!(code(check(S::Promoted)), "fine", "not before the yes");
    world
        .write(|tx| {
            rollout::approve_in(
                &world.ledger,
                tx,
                "cand-1",
                "2026-12-24T10:00:00.000Z",
                "mark",
            )
        })
        .unwrap();
    assert_eq!(code(world.shadow("cand-1")), "ERR_CONTRACT_RULE");
    assert_eq!(code(check(S::Promoted)), "fine");
    used().unwrap();
    assert_eq!(world.status("cand-1"), S::Promoted);
    world
        .switch(PART, None, Some(&hash_of("cand-1")), &hash_of("v1"))
        .unwrap();
    assert_eq!(world.status("cand-1"), S::RolledBack);
    assert_eq!(
        world.failed_in_a_row(None),
        0,
        "it says nothing about a model"
    );
}

#[test]
fn the_short_ways_are_only_for_lessons() {
    let world = World::new();
    world.propose("cand-1", PART, "cand-1", |_| {});
    let jump = candidates::move_to(
        &world.ledger,
        "cand-1",
        S::AwaitingApproval,
        &Evidence::default(),
    );
    assert_eq!(code(jump), "ERR_INVALID_TRANSITION");
    world.decide("cand-1", "accept", "owner");
    world
        .write(|tx| rollout::ask_owner_in(&world.ledger, tx, "cand-1", 2))
        .unwrap();
    world
        .write(|tx| {
            rollout::approve_in(
                &world.ledger,
                tx,
                "cand-1",
                "2026-12-24T10:00:00.000Z",
                "mark",
            )
        })
        .unwrap();
    let jump = candidates::move_to(&world.ledger, "cand-1", S::Promoted, &Evidence::default());
    assert_eq!(code(jump), "ERR_INVALID_TRANSITION");
}

fn saves_less(new: &mut NewProposal) {
    new.economics.expected_saving_30d_tokens = Some(119_000);
}

#[test]
fn a_change_that_does_not_pay_goes_on_only_with_the_owner() {
    let world = World::new();
    let dear = |id: &str| world.propose(id, &format!("rule.{id}"), id, saves_less);
    dear("cand-1");
    world.decide("cand-1", "accept", "automatic");
    assert_eq!(code(world.shadow("cand-1")), "ERR_CONTRACT_RULE");
    world.repair("cand-2", "rule.cand-2", saves_less);
    world.decide("cand-2", "accept", "automatic");
    world.shadow("cand-2").unwrap();
    dear("cand-3");
    world.decide("cand-3", "accept", "owner");
    world
        .write(|tx| rollout::ask_owner_in(&world.ledger, tx, "cand-3", 2))
        .unwrap();
}

#[test]
fn a_session_keeps_its_version_and_a_fifth_of_the_new_ones_get_the_new_one() {
    let world = World::new();
    world.session_in("before", PILOT, Surface::Tui);
    world.submit("before", PILOT, "run-before", None, None);
    world.in_canary("cand-1", PART);
    assert_eq!(
        world.versions("run-before", true),
        [],
        "it was there before"
    );
    let mut new = 0;
    for number in 0..200 {
        let (session, run) = (format!("s-{number}"), format!("r-{number}"));
        world.session_in(&session, PILOT, Surface::Tui);
        world.submit(&session, PILOT, &run, None, None);
        let first = world.versions(&run, true);
        assert_eq!(first.len(), 1);
        let is_new = first[0].arm == "new";
        let version = if is_new {
            hash_of("cand-1")
        } else {
            hash_of("v1")
        };
        assert_eq!(first[0].sha256.as_deref(), Some(version.as_str()));
        assert_eq!(first, world.versions(&run, true));
        assert_eq!(
            first,
            world.versions(&run, false),
            "a session does not change its version"
        );
        new += i32::from(is_new);
    }
    assert!((20..=62).contains(&new), "{new} of 200");
    let row = canary::get(&world.ledger, "cand-1").unwrap();
    assert!((row.share - 0.2).abs() < f64::EPSILON);
}

#[test]
fn only_real_work_in_the_pilot_project_takes_part() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    world.session_in("other", "project-two", Surface::Tui);
    world.submit("other", "project-two", "run-other", None, None);
    assert_eq!(world.versions("run-other", true), []);
    world.session_in("trial", PILOT, Surface::Eval);
    let eval = Some(OriginId::EvalRun);
    world.submit("trial", PILOT, "run-trial", None, eval);
    assert_eq!(world.versions("run-trial", true), []);
    world.session_in("job", PILOT, Surface::Cron);
    world.submit("job", PILOT, "run-job", None, Some(OriginId::CronRun));
    assert_eq!(world.versions("run-job", true).len(), 1);
}

#[test]
fn a_helper_gets_the_version_of_the_task_that_it_helps() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    for number in 0..20 {
        let (session, run) = (format!("s-{number}"), format!("r-{number}"));
        world.session_in(&session, PILOT, Surface::Tui);
        world.submit(&session, PILOT, &run, None, None);
        let above = world.versions(&run, true);
        world.starts(&run);
        let (helper, below) = (format!("h-{number}"), format!("b-{number}"));
        world.session_in(&helper, PILOT, Surface::Tui);
        world.submit(&helper, PILOT, &below, Some(&run), None);
        assert_eq!(world.versions(&below, true), above);
    }
}

#[test]
fn a_switch_that_is_off_gives_nobody_a_new_version() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    for number in 0..40 {
        let (session, run) = (format!("s-{number}"), format!("r-{number}"));
        world.session_in(&session, PILOT, Surface::Tui);
        world.submit(&session, PILOT, &run, None, None);
        assert_eq!(world.versions(&run, false)[0].arm, "old");
    }
}

#[test]
fn a_shadow_shows_its_version_and_changes_nothing() {
    let world = World::new();
    world.accepted("cand-1", PART, "automatic");
    world.shadow("cand-1").unwrap();
    world.session_in("s-1", PILOT, Surface::Tui);
    world.submit("s-1", PILOT, "r-1", None, None);
    let served = world.versions("r-1", true);
    assert_eq!((served.len(), served[0].arm.as_str()), (1, "shadow"));
    assert_eq!(world.versions("r-1", false), []);
    let note = |run: &str, choices: &[Choice]| {
        world.write(|tx| rollout::note_in(&world.ledger, tx, "cand-1", run, choices))
    };
    note(
        "r-1",
        &[choice("model", "small", "large"), choice("tool", "a", "a")],
    )
    .unwrap();
    note("r-1", &[choice("model", "small", "large")]).unwrap();
    let watched = |world: &World| world.write(|tx| rollout::watched_on(tx, "cand-1")).unwrap();
    let seen = watched(&world);
    assert_eq!(
        (seen.sessions, seen.choices, seen.different, seen.errors),
        (1, 2, 1, 0)
    );
    for bad in ["", "διάλεξε αυτό", "two words", &"a".repeat(129)] {
        assert_eq!(
            code(note("r-1", &[choice("model", "small", bad)])),
            "ERR_CONTRACT_RULE"
        );
    }
    let many: Vec<Choice> = (0..51)
        .map(|n| choice(&format!("turn-{n}"), "a", "b"))
        .collect();
    assert_eq!(code(note("r-1", &many)), "ERR_CONTRACT_RULE");
    assert_eq!(watched(&world), seen, "a refused note leaves nothing");
    note("r-1", &[choice("later", "small", NO_CHOICE)]).unwrap();
    assert_eq!(watched(&world).errors, 1);
    world.session_in("s-2", "project-two", Surface::Tui);
    world.submit("s-2", "project-two", "r-2", None, None);
    assert_eq!(
        code(note("r-2", &[choice("model", "a", "b")])),
        "ERR_CONTRACT_RULE"
    );
    world.canary("cand-1").unwrap();
    assert_eq!(
        code(note("r-1", &[choice("more", "a", "b")])),
        "ERR_CONTRACT_RULE"
    );
}

#[test]
fn a_version_that_fails_its_tasks_is_taken_back() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    let (mut old, mut new) = (0, 0);
    let look = loop {
        let name = format!("s-{}", old + new);
        let arm = world.session(&name, "cand-1", |arm| if arm == "new" { BAD } else { GOOD });
        if arm == "new" {
            new += 1
        } else {
            old += 1
        }
        let look = world.look("cand-1").look.unwrap();
        if look.verdict != Verdict::Undecided {
            break look;
        }
        assert!(old + new < 200);
    };
    assert_eq!(look.verdict, Verdict::RollBack);
    assert_eq!(look.triggers[0].code, "CANARY_UNSOLVED");
    assert!(new < 20, "{new} sessions were enough");
    let reason = "Λύνει λιγότερα";
    world
        .write(|tx| rollout::take_back_in(&world.ledger, tx, "cand-1", reason))
        .unwrap();
    assert_eq!(world.status("cand-1"), S::RolledBack);
    assert_eq!(world.reason("cand-1").as_deref(), Some(reason));
    assert_eq!(world.failed_in_a_row(None), 1);
    world.session_in("after", PILOT, Surface::Tui);
    world.submit("after", PILOT, "run-after", None, None);
    assert_eq!(
        world.versions("run-after", true),
        [],
        "everybody has the live version"
    );
}

#[test]
fn one_step_against_a_safety_rule_is_enough_unless_the_old_version_takes_it_too() {
    let reach = |arm_that_does: &'static [&'static str]| {
        let world = World::new();
        world.in_canary("cand-1", PART);
        let (mut old, mut new) = (0, 0);
        while old < 3 || new < 1 {
            let name = format!("s-{}", old + new);
            let arm = world.session(&name, "cand-1", |arm| {
                if arm_that_does.contains(&arm) {
                    Day {
                        code: "ERR_PATH_PROTECTED",
                        errors: 1,
                        ..GOOD
                    }
                } else {
                    GOOD
                }
            });
            if arm == "new" { new += 1 } else { old += 1 }
        }
        world.look("cand-1").look.unwrap()
    };
    let look = reach(&["new"]);
    assert_eq!(look.verdict, Verdict::RollBack);
    assert_eq!(look.safety, ["ERR_PATH_PROTECTED"]);
    let look = reach(&["new", "old"]);
    assert_eq!((look.verdict, look.safety.len()), (Verdict::Undecided, 0));
}

/// To read all sessions of a canary takes long, and every new session asks. So it is done when one of them can say something new.
#[test]
fn the_sessions_are_read_again_only_when_one_of_them_says_something_new() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    let has_news = || {
        world
            .write(|tx| rollout::has_news_in(tx, "cand-1"))
            .unwrap()
    };
    assert!(has_news(), "nobody has looked yet");
    world.look("cand-1");
    assert!(!has_news());
    // A task of another project ends, and one of this project begins and works.
    world.session_in("elsewhere", "project-two", Surface::Tui);
    world.submit("elsewhere", "project-two", "run-elsewhere", None, None);
    world.works("run-elsewhere", GOOD);
    world.session_in("here", PILOT, Surface::Tui);
    world.submit("here", PILOT, "run-here", None, None);
    world.versions("run-here", true);
    world.starts("run-here");
    world.steps("run-here", "ERR_EXIT_CODE", 0);
    assert!(!has_news());
    // It goes against a safety rule while it still runs, and then so does a helper of it, in a conversation of its own.
    world.steps("run-here", "ERR_RING0", 1);
    assert!(has_news());
    world.look("cand-1");
    assert!(!has_news());
    world.session_in("helper", PILOT, Surface::Tui);
    world.submit("helper", PILOT, "run-helper", Some("run-here"), None);
    world.starts("run-helper");
    world.steps("run-helper", "ERR_PATH_PROTECTED", 0);
    assert!(has_news());
    let look = world.look("cand-1").look.unwrap();
    assert_eq!((look.old.sessions, look.new.sessions), (0, 0));
    assert!(!has_news());
    // The end of a task is news, and a look that nobody can read is none.
    world.session("next", "cand-1", |_| GOOD);
    assert!(has_news());
    world.look("cand-1");
    world.raw("UPDATE rollouts SET look_json = '{'");
    assert!(has_news());
    world.look("cand-1");
    assert!(!has_news());
    // An older copy of the ledger is here again. Its events have lower numbers, and nobody knows which of them were seen.
    world.raw("UPDATE rollouts SET looked_through = looked_through + 1000");
    assert!(has_news());
}

/// Every new session has a version of every canary, and to read one takes a while.
#[test]
fn a_session_is_read_once_for_all_canaries() {
    let world = World::new();
    let ids = ["cand-1", "cand-2", "cand-3"];
    for (id, part) in ids.iter().zip(["rule.one", "rule.two", "rule.three"]) {
        world.in_canary(id, part);
    }
    world.session("first", "cand-1", |_| GOOD);
    world.session("second", "cand-1", |_| GOOD);
    // Whoever reads a second time finds other sessions.
    world.raw(
        "CREATE TRIGGER second_reading AFTER UPDATE OF look_json ON rollouts
         BEGIN UPDATE runs SET state = 'failed' WHERE state = 'succeeded'; END",
    );
    world
        .write(|tx| rollout::look_at_in(&world.ledger, tx, ids.into_iter(), &RULES))
        .unwrap();
    for id in ids {
        let look = rollout::get(&world.ledger, id)
            .unwrap()
            .unwrap()
            .look
            .unwrap();
        let all = look.old.sessions + look.new.sessions;
        assert_eq!((all, look.old.unsolved + look.new.unsolved), (2, 0), "{id}");
    }
}

/// A task has many steps, and a canary many sessions. What was read stays as it was, because events are only added.
#[test]
fn a_step_is_read_once_and_a_later_one_of_the_same_task_is_heard() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    let look = || {
        world
            .write(|tx| rollout::look_at_in(&world.ledger, tx, ["cand-1"].into_iter(), &RULES))
            .unwrap();
        rollout::get(&world.ledger, "cand-1")
            .unwrap()
            .unwrap()
            .look
            .unwrap()
    };
    let day = Day { errors: 3, ..GOOD };
    (0..).find(|number| world.session(&format!("old-{number}"), "cand-1", |_| day) == "old");
    assert_eq!(look().usual_errors, Some(3.0));
    // Whoever reads them a second time finds nothing.
    world.raw("UPDATE stream_events SET payload_json = '{}' WHERE event_type = 'tool_result'");
    let run = (0..)
        .map(|number| {
            let (session, run) = (format!("new-{number}"), format!("run-{number}"));
            world.session_in(&session, PILOT, Surface::Tui);
            world.submit(&session, PILOT, &run, None, None);
            run
        })
        .find(|run| world.versions(run, true)[0].arm == "new")
        .unwrap();
    world.starts(&run);
    world.steps(&run, "ERR_EXIT_CODE", 0);
    world.session("next", "cand-1", |_| day);
    let seen = look();
    assert_eq!(
        (seen.usual_errors, seen.verdict),
        (Some(3.0), Verdict::Undecided)
    );
    world.steps(&run, "ERR_RING0", 1);
    assert_eq!(look().verdict, Verdict::RollBack);
}

/// The person has asked for one thing, and a helper that the task has started did the harm.
#[test]
fn a_step_of_a_helper_against_a_safety_rule_counts_for_the_session() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    let run = (0..)
        .map(|number| {
            let (session, run) = (format!("s-{number}"), format!("run-{number}"));
            world.session_in(&session, PILOT, Surface::Tui);
            world.submit(&session, PILOT, &run, None, None);
            run
        })
        .find(|run| world.versions(run, true)[0].arm == "new")
        .unwrap();
    world.starts(&run);
    for (helper, parent) in [("helper", run.as_str()), ("helper-of-it", "run-helper")] {
        world.session_in(helper, PILOT, Surface::Tui);
        world.submit(helper, PILOT, &format!("run-{helper}"), Some(parent), None);
        world.starts(&format!("run-{helper}"));
    }
    assert_eq!(
        world.look("cand-1").look.unwrap().verdict,
        Verdict::Undecided
    );
    world.steps("run-helper-of-it", "ERR_RING0", 0);
    let look = world.look("cand-1").look.unwrap();
    assert_eq!(
        (look.verdict, look.safety),
        (Verdict::RollBack, vec!["ERR_RING0".to_owned()])
    );
}

/// A model names the tools that it calls. The summary of a run tells only so many of them apart, and safety must not hide behind the others.
#[test]
fn a_step_against_a_safety_rule_cannot_hide_behind_many_others() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    let mut number = 0;
    let run = loop {
        number += 1;
        let (session, run) = (format!("s-{number}"), format!("run-{number}"));
        world.session_in(&session, PILOT, Surface::Tui);
        world.submit(&session, PILOT, &run, None, None);
        if world.versions(&run, true)[0].arm == "new" {
            break run;
        }
    };
    world.starts(&run);
    for call in 0..70 {
        world.step_of(&run, &format!("tool-{call}"), "ERR_EXIT_CODE", call);
    }
    world.step_of(&run, "bash", "ERR_RING0", 70);
    let look = world.look("cand-1").look.unwrap();
    assert_eq!(
        (look.verdict, look.safety),
        (Verdict::RollBack, vec!["ERR_RING0".to_owned()])
    );
}

#[test]
fn a_version_that_works_like_the_old_one_ends_its_canary_well() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    world.well("cand-1");
    let way = rollout::get(&world.ledger, "cand-1").unwrap().unwrap();
    let look = way.look.unwrap();
    assert_eq!((look.verdict, look.new.sessions), (Verdict::Keep, 20));
    assert_eq!(
        (look.usual_tokens, look.new_tokens),
        (Some(1_000.0), Some(1_000.0))
    );
    let row = canary::get(&world.ledger, "cand-1").unwrap();
    assert_eq!((row.sessions_new, row.verdict), (20, Some(Verdict::Keep)));
}

#[test]
fn a_canary_with_too_few_sessions_is_given_up_and_may_come_again() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    let since = rollout::get(&world.ledger, "cand-1")
        .unwrap()
        .unwrap()
        .canary_at;
    let is_over =
        |world: &World| rollout::is_over(since.as_deref(), RULES.days, world.ledger.now_ms());
    world.clock.advance(30 * DAY);
    assert!(!is_over(&world));
    world.clock.advance(1);
    assert!(is_over(&world));
    world.clock.advance(-90 * DAY);
    assert!(
        !is_over(&world),
        "a clock that was set back makes nothing late"
    );
    let reason = "Λίγες συνεδρίες";
    world
        .write(|tx| rollout::give_up_in(&world.ledger, tx, "cand-1", reason))
        .unwrap();
    assert_eq!(world.status("cand-1"), S::Undecided);
    assert_eq!(
        world.failed_in_a_row(None),
        0,
        "nothing is known against it"
    );
    // The same change again, from the beginning.
    world.propose("cand-2", PART, "cand-1", |_| {});
    assert_eq!(world.status("cand-2"), S::Staged);
}

/// The versions that a session works with, by its first run: the arm and the version.
fn has(world: &World, session: &str) -> Vec<(String, Option<String>)> {
    let run = format!("run-{session}");
    let served = world.versions(&run, true).into_iter();
    served.map(|one| (one.arm, one.sha256)).collect()
}

#[test]
fn a_session_goes_on_with_the_version_that_it_had_when_another_one_comes_into_use() {
    let world = World::new();
    let begin = |session: &str, project: &str| {
        world.session_in(session, project, Surface::Tui);
        world.submit(session, project, &format!("run-{session}"), None, None);
    };
    let with = |id: &str| vec![("kept".to_owned(), Some(hash_of(id)))];
    begin("first", PILOT);
    begin("elsewhere", "project-two");
    world.in_use("cand-1", PART, "v1");
    begin("second", PILOT);
    world.in_use("cand-2", PART, "cand-1");
    begin("third", PILOT);
    assert_eq!(has(&world, "first"), with("v1"), "also after two changes");
    assert_eq!(has(&world, "elsewhere"), with("v1"));
    assert_eq!(has(&world, "second"), with("cand-1"));
    assert_eq!(has(&world, "third"), [], "it began with the live one");
    // A session of the canary that had the new version already goes on with it. The others have the one from before.
    let canary: Vec<String> = (0..).map(|n| format!("cand-2-{n}")).take(20).collect();
    let arms = canary.iter().map(|session| has(&world, session));
    let (new, old): (Vec<_>, Vec<_>) = arms.partition(|one| one.is_empty());
    assert!(!new.is_empty() && !old.is_empty());
    assert!(old.iter().all(|one| *one == with("cand-1")));
    // What is taken back goes at once, and nobody keeps it.
    world
        .switch(PART, None, Some(&hash_of("cand-2")), &hash_of("v1"))
        .unwrap();
    for session in ["first", "elsewhere", "second", "third"] {
        assert_eq!(has(&world, session), [], "{session}");
    }
}

#[test]
fn a_new_part_and_a_lesson_wait_for_the_next_session() {
    let world = World::new();
    world.session_in("before", PILOT, Surface::Tui);
    world.submit("before", PILOT, "run-before", None, None);
    world.propose("cand-1", PART, "cand-1", |new| {
        new.candidate.baseline_sha256 = None;
    });
    world.decide("cand-1", "accept", "automatic");
    world.shadow("cand-1").unwrap();
    world.canary("cand-1").unwrap();
    world.well("cand-1");
    world
        .switch(PART, Some("cand-1"), None, &hash_of("cand-1"))
        .unwrap();
    assert_eq!(has(&world, "before"), [("kept".to_owned(), None)]);
    world.session_in("after", PILOT, Surface::Tui);
    world.submit("after", PILOT, "run-after", None, None);
    assert_eq!(has(&world, "after"), []);
    // Work that is not real has the live version, however old its session is.
    world.session_in("trial", PILOT, Surface::Eval);
    world.submit("trial", PILOT, "run-trial", None, Some(OriginId::EvalRun));
    world.in_use("cand-2", PART, "cand-1");
    assert_eq!(has(&world, "trial"), []);
}

#[test]
fn an_older_version_that_comes_back_takes_all_later_changes_with_it() {
    let world = World::new();
    world.in_use("cand-1", PART, "v1");
    world.in_use("cand-2", PART, "cand-1");
    world.in_use("cand-3", PART, "cand-2");
    let later = |id: &str| {
        let candidate = world.candidate(id);
        world
            .write(|tx| rollout::before_on(tx, &candidate.artifact_id, &candidate.candidate_id))
            .unwrap()
    };
    let way = later("cand-1").unwrap();
    assert_eq!(way.later, ["cand-3", "cand-2"]);
    assert_eq!(way.sha256, Some(hash_of("v1")));
    assert!(later("cand-3").unwrap().later.is_empty());
    let to = hash_of("cand-1");
    for (id, why, with) in [
        ("cand-2", "Δεν μου άρεσε", None),
        ("cand-3", "Μαζί με το άλλο", Some("cand-2")),
    ] {
        world
            .write(|tx| rollout::intend_undo_in(tx, id, why, Some(&to), with))
            .unwrap();
    }
    world
        .switch(PART, None, Some(&hash_of("cand-3")), &hash_of("cand-1"))
        .unwrap();
    let states = ["cand-1", "cand-2", "cand-3"].map(|id| world.status(id));
    assert_eq!(states, [S::Promoted, S::RolledBack, S::RolledBack]);
    assert_eq!(world.reason("cand-2").as_deref(), Some("Δεν μου άρεσε"));
    assert_eq!(
        world.failed_in_a_row(None),
        1,
        "the later one only went with it"
    );
    assert!(later("cand-1").unwrap().later.is_empty());
    assert!(later("cand-2").is_none(), "it is no longer in use");
    // From here it goes on, and what was taken back is not a part of the way.
    world.in_use("cand-4", PART, "cand-1");
    assert_eq!(later("cand-1").unwrap().later, ["cand-4"]);
    let line: Vec<String> = journal::line(&world.ledger, PART)
        .unwrap()
        .into_iter()
        .map(|one| one.sha256)
        .collect();
    assert_eq!(line, ["v1", "cand-1", "cand-4"].map(hash_of));
}

#[test]
fn a_part_that_goes_away_takes_all_its_changes_with_it() {
    let world = World::new();
    world.propose("cand-1", PART, "cand-1", |new| {
        new.candidate.baseline_sha256 = None;
    });
    world.decide("cand-1", "accept", "automatic");
    world.shadow("cand-1").unwrap();
    world.canary("cand-1").unwrap();
    world.well("cand-1");
    world
        .switch(PART, Some("cand-1"), None, &hash_of("cand-1"))
        .unwrap();
    world.in_use("cand-2", PART, "cand-1");
    let nothing = hash_of("[]");
    assert!(journal::is_nothing(&nothing));
    world
        .switch(PART, None, Some(&hash_of("cand-2")), &nothing)
        .unwrap();
    let states = ["cand-1", "cand-2"].map(|id| world.status(id));
    assert_eq!(states, [S::RolledBack, S::RolledBack]);
    assert!(journal::line(&world.ledger, PART).unwrap().is_empty());
}

/// The switch begins for the version that was judged, in the place of the one that it was compared with, and for nothing else.
#[test]
fn a_switch_begins_only_for_what_was_judged() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    world.well("cand-1");
    let (old, new) = (hash_of("v1"), hash_of("cand-1"));
    for (part, old, new) in [
        ("rule.other", &old, &new),
        (PART, &hash_of("v0"), &new),
        (PART, &old, &hash_of("something else")),
    ] {
        let begun = journal::prepare(&world.ledger, part, Some("cand-1"), Some(old), new);
        assert_eq!(code(begun), "ERR_STALE_BASE");
    }
    journal::prepare(&world.ledger, PART, Some("cand-1"), Some(&old), &new).unwrap();
}

/// Its files are being switched by this program. A switch that was cut off is no such thing: nobody goes on with it.
#[test]
fn nobody_ends_a_change_while_its_files_are_switched() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    world.well("cand-1");
    let (old, new) = (hash_of("v1"), hash_of("cand-1"));
    let row = journal::prepare(&world.ledger, PART, Some("cand-1"), Some(&old), &new).unwrap();
    let (ledger, id, why) = (&world.ledger, "cand-1", "Όχι");
    let codes = || {
        [
            world.refused(|tx| proposals::reject_in(ledger, tx, id, why, true)),
            world.refused(|tx| rollout::take_back_in(ledger, tx, id, why)),
            world.refused(|tx| rollout::give_up_in(ledger, tx, id, why)),
            world.refused(|tx| {
                candidates::move_to_in(ledger, tx, id, S::RolledBack, &Evidence::default())
            }),
        ]
    };
    assert_eq!(codes(), ["ERR_SWITCH_UNDER_WAY"; 4]);
    journal::move_to(ledger, &row.journal_id, State::Switched).unwrap();
    assert_eq!(codes(), ["ERR_SWITCH_UNDER_WAY"; 4]);
    assert_eq!(journal::left(ledger).unwrap(), []);
    journal::let_go(ledger, &row.journal_id);
    world
        .write(|tx| proposals::reject_in(ledger, tx, id, why, true))
        .unwrap();
    assert_eq!(world.status(id), S::Rejected);
}

/// In whatever state the switch was cut off, every end of its change is open.
#[test]
fn a_switch_that_was_cut_off_keeps_no_change_open() {
    for state in [State::Prepared, State::Switched, State::NeedsReview] {
        let world = World::new();
        let (ledger, why) = (&world.ledger, "Όχι");
        for number in 1..=4 {
            let (id, part) = (&format!("cand-{number}"), &format!("rule.part-{number}"));
            world.in_canary(id, part);
            world.well(id);
            let (old, new) = (hash_of("v1"), hash_of(id));
            let row = journal::prepare(ledger, part, Some(id), Some(&old), &new).unwrap();
            if state != State::Prepared {
                journal::move_to(ledger, &row.journal_id, state).unwrap();
            }
            journal::let_go(ledger, &row.journal_id);
            let ended = world.write(|tx| match number {
                1 => proposals::reject_in(ledger, tx, id, why, true).map(drop),
                2 => rollout::take_back_in(ledger, tx, id, why),
                3 => rollout::give_up_in(ledger, tx, id, why),
                _ => candidates::move_to_in(ledger, tx, id, S::RolledBack, &Evidence::default())
                    .map(drop),
            });
            assert_eq!(code(ended), "fine", "{state:?} {number}");
        }
    }
}

/// The way back of its part ends it like any other change. The store lets nobody else switch the part before the old row is settled, so a row
/// that is still open belongs to nobody who works.
#[test]
fn a_change_whose_switch_was_cut_off_is_overtaken_like_any_other() {
    let world = World::new();
    world.in_use("cand-1", PART, "v1");
    world.in_canary_by("cand-2", PART, "cand-1", &[]);
    world.well("cand-2");
    let (old, new) = (hash_of("cand-1"), hash_of("cand-2"));
    let row = journal::prepare(&world.ledger, PART, Some("cand-2"), Some(&old), &new).unwrap();
    journal::let_go(&world.ledger, &row.journal_id);
    world
        .switch(PART, None, Some(&old), &hash_of("v1"))
        .unwrap();
    let both = ["cand-1", "cand-2"].map(|id| world.status(id));
    assert_eq!(both, [S::RolledBack, S::Undecided]);
}

/// The live folder can hold anything then. Nobody gets a version of which nobody knows the bytes, whoever they are.
#[test]
fn after_a_switch_that_was_cut_off_every_run_has_the_safe_version() {
    let world = World::new();
    let ledger = &world.ledger;
    world.in_use("cand-1", PART, "v1");
    world.in_canary_by("cand-2", PART, "cand-1", &[]);
    world.well("cand-2");
    let (old, new) = (hash_of("cand-1"), hash_of("cand-2"));
    world.session_in("sess-a", PILOT, Surface::Tui);
    world.submit("sess-a", PILOT, "run-a", None, None);
    world.submit("sess-a", PILOT, "run-trial", None, Some(OriginId::EvalRun));
    let has = |run: &str, is_whole: bool| {
        let served = world
            .write(|tx| rollout::versions_in(ledger, tx, run, &RULES, |_| true, |_, _| is_whole))
            .unwrap();
        let mut here = served.into_iter().filter(|one| one.artifact_id == PART);
        let one = here.next();
        assert_eq!(here.next(), None, "one version for each part");
        one.map(|one| (one.candidate_id, one.arm, one.sha256))
    };
    // To the new version: the one from before is the safe one.
    let row = journal::prepare(ledger, PART, Some("cand-2"), Some(&old), &new).unwrap();
    assert_eq!(has("run-trial", true), None, "a switch that goes on");
    journal::let_go(ledger, &row.journal_id);
    for run in ["run-a", "run-trial"] {
        let name = |sha256| Some(("cand-2".to_owned(), "old".to_owned(), sha256));
        assert_eq!(has(run, true), name(Some(old.clone())), "{run}");
        assert_eq!(has(run, false), name(None), "{run}");
    }
    journal::move_to(ledger, &row.journal_id, State::Reverted).unwrap();
    // The way back: the version to which it leads.
    let row = journal::prepare(ledger, PART, None, Some(&old), &hash_of("v1")).unwrap();
    journal::let_go(ledger, &row.journal_id);
    for run in ["run-a", "run-trial"] {
        let name = |sha256| Some(("cand-1".to_owned(), "old".to_owned(), sha256));
        assert_eq!(has(run, true), name(Some(hash_of("v1"))), "{run}");
    }
}

/// Nobody can go on with an open row that does not read. Its change says what it was about, and without one it is closed.
#[test]
fn an_open_switch_that_does_not_read_is_written_anew_or_closed() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    world.well("cand-1");
    let (ledger, old, new) = (&world.ledger, hash_of("v1"), hash_of("cand-1"));
    let row = journal::prepare(ledger, PART, Some("cand-1"), Some(&old), &new).unwrap();
    let lost = journal::prepare(ledger, "rule.other", None, Some(&old), &new).unwrap();
    let whole = journal::prepare(ledger, "rule.third", None, Some(&old), &new).unwrap();
    let not_whole = [&row.journal_id, &lost.journal_id];
    let damage = |set: &str| {
        for id in not_whole {
            world.raw(&format!(
                "UPDATE promotion_journal SET {set} WHERE journal_id = '{id}'"
            ));
        }
    };
    damage("new_sha256 = x'00', old_sha256 = 'zz'");
    let mended = journal::mend_open(ledger, Vec::new).unwrap();
    let told: Vec<_> = mended
        .iter()
        .map(|one| {
            (
                one.artifact_id.as_deref(),
                one.candidate_id.as_deref(),
                one.is_whole_again,
            )
        })
        .collect();
    assert_eq!(
        told,
        [
            (Some(PART), Some("cand-1"), true),
            (Some("rule.other"), None, false)
        ]
    );
    let mut open = journal::open_rows(ledger).unwrap();
    open.sort_by(|one, other| one.artifact_id.cmp(&other.artifact_id));
    assert_eq!(open.len(), 2);
    let again = (&open[0].old_sha256, &open[0].new_sha256, open[0].state);
    assert_eq!(again, (&Some(old), &new, State::Prepared));
    assert_eq!(open[1], whole);
    assert_eq!(
        journal::mend_open(ledger, Vec::new).unwrap(),
        [],
        "once is enough"
    );
}

/// Another program can have written the no. Then the switch does not end well, and the store puts the old version back.
#[test]
fn a_change_that_has_ended_does_not_come_into_use_with_a_late_switch() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    world.well("cand-1");
    let (old, new) = (hash_of("v1"), hash_of("cand-1"));
    let row = journal::prepare(&world.ledger, PART, Some("cand-1"), Some(&old), &new).unwrap();
    world.raw("UPDATE evolution_candidates SET status = 'rejected' WHERE candidate_id = 'cand-1'");
    let end = |to| journal::move_to(&world.ledger, &row.journal_id, to);
    end(State::Switched).unwrap();
    assert_eq!(code(end(State::Finalized)), "ERR_INVALID_TRANSITION");
    end(State::Reverted).unwrap();
    assert_eq!(world.status("cand-1"), S::Rejected);
    assert!(journal::line(&world.ledger, PART).unwrap().is_empty());
}

#[test]
fn a_switch_and_the_state_of_its_change_are_never_apart() {
    let world = World::new();
    world.in_canary("cand-1", PART);
    world.well("cand-1");
    // The end of the change cannot be written down, so the switch is not written down as done either.
    world.raw(
        "CREATE TRIGGER no_end BEFORE INSERT ON change_ends BEGIN SELECT raise(ABORT, 'full'); END",
    );
    let switch = || {
        world.switch(
            PART,
            Some("cand-1"),
            Some(&hash_of("v1")),
            &hash_of("cand-1"),
        )
    };
    assert_ne!(code(switch()), "fine");
    assert_eq!(world.status("cand-1"), S::Canary);
    let open = journal::open_rows(&world.ledger).unwrap();
    assert_eq!(open.len(), 1, "it is finished when the store recovers");
    world.raw("DROP TRIGGER no_end");
    journal::move_to(&world.ledger, &open[0].journal_id, State::Finalized).unwrap();
    assert_eq!(world.status("cand-1"), S::Promoted);
}
