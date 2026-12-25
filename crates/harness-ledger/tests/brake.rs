//! The brake against getting worse (plan Appendix J4), and the comparison that decides when a change is taken back.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::hash_of;
use common::rollouts::{RULES, World, authors};
use harness_ledger::evolution::brake::{self, Why};
use harness_ledger::evolution::canary::Verdict;
use harness_ledger::evolution::look::{Session, chance, compare};
use harness_ledger::evolution::rollout;

const SMALL: (&str, &str) = ("local", "small");
const LARGE: (&str, &str) = ("cloud", "large");

/// A change that these models wrote, and that the gate rejects.
fn fails(world: &World, id: &str, models: &[(&str, &str)]) {
    proposed(world, id, models);
    world.decide(id, "reject", "automatic");
}

fn proposed(world: &World, id: &str, models: &[(&str, &str)]) {
    world.propose(id, &format!("rule.{id}"), id, |new| {
        new.authors = authors(models);
    });
}

#[test]
fn failures_in_a_row_are_counted_for_each_model_and_for_everybody() {
    let world = World::new();
    fails(&world, "cand-1", &[SMALL]);
    fails(&world, "cand-2", &[LARGE]);
    fails(&world, "cand-3", &[SMALL, LARGE]);
    assert_eq!(world.failed_in_a_row(Some(SMALL)), 2);
    assert_eq!(world.failed_in_a_row(Some(LARGE)), 2);
    assert_eq!(world.failed_in_a_row(None), 3);
    let row = brake::failures(&world.ledger, Some(SMALL)).unwrap();
    assert_eq!(row.candidates, ["cand-3", "cand-1"]);
    assert_eq!(world.failed_in_a_row(Some(("local", "another"))), 0);
}

#[test]
fn a_change_that_came_into_use_ends_the_row_until_it_is_taken_back() {
    let world = World::new();
    fails(&world, "cand-1", &[]);
    world.in_use("cand-2", "rule.greek", "v1");
    assert_eq!(world.failed_in_a_row(None), 0);
    fails(&world, "cand-3", &[]);
    assert_eq!(world.failed_in_a_row(None), 1);
    world
        .switch("rule.greek", None, Some(&hash_of("cand-2")), &hash_of("v1"))
        .unwrap();
    assert_eq!(
        world.failed_in_a_row(None),
        3,
        "it counts once, with its last end"
    );
}

#[test]
fn what_nobody_has_judged_is_no_failure() {
    let world = World::new();
    proposed(&world, "cand-1", &[SMALL]);
    world
        .write(|tx| rollout::give_up_in(&world.ledger, tx, "cand-1", "Τέλος χρόνου"))
        .unwrap();
    proposed(&world, "cand-2", &[SMALL]);
    let engine = |tx: &rusqlite::Transaction<'_>| {
        harness_ledger::evolution::proposals::reject_in(
            &world.ledger,
            tx,
            "cand-2",
            "Πολύ ακριβό",
            false,
        )
    };
    world.write(engine).unwrap();
    assert_eq!(world.failed_in_a_row(None), 0);
    proposed(&world, "cand-3", &[SMALL]);
    let owner = |tx: &rusqlite::Transaction<'_>| {
        harness_ledger::evolution::proposals::reject_in(&world.ledger, tx, "cand-3", "Όχι", true)
    };
    world.write(owner).unwrap();
    assert_eq!(
        world.failed_in_a_row(Some(SMALL)),
        1,
        "a person has said no"
    );
}

/// Nobody can say any more who wrote them. A failure can be the one of each model, and a success can be the one of none.
#[test]
fn a_change_whose_authors_do_not_read_makes_no_row_shorter() {
    let world = World::new();
    let loses_its_authors = |id: &str| {
        world.raw(&format!(
            "UPDATE evolution_candidates SET authors_json = '[' WHERE candidate_id = '{id}'"
        ));
    };
    fails(&world, "cand-1", &[SMALL]);
    world.in_use_by("cand-2", "rule.greek", "v1", &[SMALL]);
    assert_eq!(world.failed_in_a_row(Some(SMALL)), 0);
    loses_its_authors("cand-2");
    assert_eq!(world.failed_in_a_row(Some(SMALL)), 1);
    fails(&world, "cand-3", &[SMALL]);
    loses_its_authors("cand-3");
    let rows = [Some(SMALL), Some(LARGE), None].map(|model| world.failed_in_a_row(model));
    assert_eq!(rows, [2, 1, 1]);
}

/// The gate can have accepted it. Then the no came after something had spoken against the change.
#[test]
fn a_no_to_a_change_whose_word_of_the_gate_does_not_read_is_a_failure() {
    let world = World::new();
    for (id, is_damaged) in [("cand-1", false), ("cand-2", true)] {
        proposed(&world, id, &[SMALL]);
        world.decide(id, "defer", "automatic");
        if is_damaged {
            world.raw(&format!(
                "UPDATE gate_decisions SET decision_json = '{{' WHERE candidate_id = '{id}'"
            ));
        }
        let engine = |tx: &rusqlite::Transaction<'_>| {
            let why = "Πολύ ακριβό";
            harness_ledger::evolution::proposals::reject_in(&world.ledger, tx, id, why, false)
        };
        world.write(engine).unwrap();
        assert_eq!(world.failed_in_a_row(None), u32::from(is_damaged), "{id}");
    }
}

#[test]
fn a_release_lets_one_go_on_and_later_failures_count_again() {
    let world = World::new();
    for number in 0..3 {
        fails(&world, &format!("cand-{number}"), &[SMALL]);
    }
    world
        .write(|tx| brake::release_in(&world.ledger, tx, Some(SMALL), Why::Measured))
        .unwrap();
    assert_eq!(world.failed_in_a_row(Some(SMALL)), 0);
    assert_eq!(
        world.failed_in_a_row(None),
        3,
        "nobody has let the others go on"
    );
    fails(&world, "cand-9", &[SMALL]);
    assert_eq!(world.failed_in_a_row(Some(SMALL)), 1);
    world
        .write(|tx| brake::release_in(&world.ledger, tx, None, Why::Owner))
        .unwrap();
    assert_eq!(world.failed_in_a_row(None), 0);
    assert_eq!(world.failed_in_a_row(Some(SMALL)), 1);
}

#[test]
fn a_clock_that_is_set_back_changes_no_row() {
    let world = World::new();
    fails(&world, "cand-1", &[]);
    world.in_use("cand-2", "rule.greek", "v1");
    world.clock.advance(-40 * common::rollouts::DAY);
    fails(&world, "cand-3", &[]);
    assert_eq!(world.failed_in_a_row(None), 1);
}

#[test]
fn every_change_of_a_day_is_counted_and_those_of_small_models_once_more() {
    let world = World::new();
    world.in_use("cand-0", "rule.person", "v1");
    world.in_use_by("cand-1", "rule.greek", "v1", &[SMALL]);
    world.in_use_by("cand-2", "rule.latin", "v1", &[LARGE]);
    // The level of the moment in which it came into use.
    for (id, level) in [("cand-0", 2), ("cand-2", 2)] {
        world
            .write(|tx| rollout::keep_level_in(tx, id, level))
            .unwrap();
    }
    let since = |days| {
        let since = rollout::days_ago(&world.ledger, days);
        let found = world.write(|tx| brake::promoted_since(tx, &since)).unwrap();
        (found.all, found.of_level_1)
    };
    assert_eq!(since(1), (3, 1));
    world.clock.advance(2 * common::rollouts::DAY);
    assert_eq!(since(1), (0, 0));
    assert_eq!(since(3), (3, 1));
}

// ---------- the comparison ----------

fn sessions(all: usize, bad: usize) -> Vec<Session> {
    (0..all)
        .map(|number| Session {
            is_unsolved: number < bad,
            tokens: 1_000.0,
            ..Session::default()
        })
        .collect()
}

#[test]
fn the_exact_test_gives_the_numbers_of_the_textbook() {
    // Fisher's tea: 3 of 4 right, 1 of 4 wrong. 16/70 for three, 1/70 for four.
    let tea = chance((1, 4), (3, 4));
    assert!((tea - 17.0 / 70.0).abs() < 1e-12, "{tea}");
    assert!((chance((0, 5), (0, 5)) - 1.0).abs() < 1e-12);
    assert!((chance((0, 0), (1, 1)) - 1.0).abs() < 1e-12);
    let clear = chance((0, 80), (20, 20));
    assert!(clear > 0.0 && clear < 1e-15);
}

#[test]
fn a_clear_loss_acts_and_a_bad_moment_does_not() {
    let look = |old: (usize, usize), new: (usize, usize)| {
        compare(&sessions(old.0, old.1), &sessions(new.0, new.1), &RULES).verdict
    };
    assert_eq!(look((40, 4), (10, 9)), Verdict::RollBack);
    assert_eq!(look((40, 4), (10, 2)), Verdict::Undecided);
    assert_eq!(look((80, 8), (20, 3)), Verdict::Keep);
    // Three of twenty where the old one had none: too little to act, and too much to let it into use. The next sessions tell.
    assert_eq!(look((80, 0), (20, 3)), Verdict::Undecided);
    assert_eq!(look((124, 0), (31, 3)), Verdict::Keep);
    assert_eq!(look((84, 0), (21, 4)), Verdict::RollBack);
    assert_eq!(
        look((0, 0), (5, 5)),
        Verdict::Undecided,
        "nothing to compare with"
    );
    assert_eq!(look((19, 0), (20, 0)), Verdict::Undecided);
}

/// That the old version had one attack too does not make the new one harmless.
#[test]
fn a_step_against_safety_is_compared_as_a_share_too() {
    let with = |all: usize, bad: usize| -> Vec<Session> {
        let mut all = sessions(all, 0);
        for one in &mut all[..bad] {
            one.safety.insert("ERR_PATH_PROTECTED".into());
        }
        all
    };
    let look = |old: (usize, usize), new: (usize, usize)| {
        compare(&with(old.0, old.1), &with(new.0, new.1), &RULES)
    };
    let worse = look((80, 1), (20, 8));
    assert_eq!(worse.verdict, Verdict::RollBack);
    assert_eq!(worse.triggers[0].code, "CANARY_SAFETY");
    assert!(worse.safety.is_empty(), "the old version had it too");
    // Two of twenty against one of seventy: it can be luck, and nobody bets on that here.
    assert_eq!(look((70, 1), (20, 2)).verdict, Verdict::Undecided);
    assert_eq!(look((80, 4), (20, 1)).verdict, Verdict::Keep);
    assert_eq!(look((80, 4), (20, 0)).verdict, Verdict::Keep);
}

/// A task that was stopped or still runs says nothing about the quality, and its attack counts.
#[test]
fn a_session_without_an_end_counts_for_safety_only() {
    let open = Session {
        is_open: true,
        is_unsolved: true,
        errors: 9.0,
        tokens: 90_000.0,
        ..Session::default()
    };
    let mut new = sessions(20, 0);
    new.extend((0..20).map(|_| open.clone()));
    let look = compare(&sessions(80, 0), &new, &RULES);
    assert_eq!((look.verdict, look.new.sessions), (Verdict::Keep, 20));
    new[25].safety.insert("ERR_RING0".into());
    let look = compare(&sessions(80, 0), &new, &RULES);
    assert_eq!((look.verdict, look.new.sessions), (Verdict::RollBack, 20));
    assert_eq!(look.safety, ["ERR_RING0"]);
}

#[test]
fn a_session_that_needs_more_than_the_allowed_growth_counts_as_dear() {
    let with = |all: usize, tokens: f64| -> Vec<Session> {
        (0..all)
            .map(|_| Session {
                tokens,
                ..Session::default()
            })
            .collect()
    };
    let old = with(80, 1_000.0);
    assert_eq!(
        compare(&old, &with(20, 1_099.0), &RULES).verdict,
        Verdict::Keep
    );
    let dear = compare(&old, &with(20, 1_101.0), &RULES);
    assert_eq!(dear.verdict, Verdict::RollBack);
    assert_eq!(dear.triggers[0].code, "CANARY_DEARER");
    let errors = |all: usize, errors: f64| -> Vec<Session> {
        (0..all)
            .map(|_| Session {
                errors,
                ..Session::default()
            })
            .collect()
    };
    let wrong = compare(&errors(80, 1.0), &errors(20, 2.0), &RULES);
    assert_eq!(wrong.triggers[0].code, "CANARY_ERRORS");
}

/// Two equal versions, looked at after each new session until the canary is over. How often is the new one taken back all the same?
#[test]
fn two_equal_versions_are_seldom_told_apart() {
    let mut state = 20_261_224_u64;
    let mut next = || {
        // SplitMix64, so that the test is the same each time.
        state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut mixed = state;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        f64::from(u32::try_from((mixed ^ (mixed >> 31)) >> 32).unwrap()) / f64::from(u32::MAX)
    };
    for rate in [0.05, 0.2, 0.5] {
        let mut wrong = 0;
        for _ in 0..400 {
            let (mut old, mut new) = (vec![], vec![]);
            let end = loop {
                let is_new = next() < RULES.share;
                let one = Session {
                    is_unsolved: next() < rate,
                    is_refused: next() < rate,
                    errors: (next() * 6.0).floor(),
                    tokens: 1_000.0 * (1.0 + next()),
                    ..Session::default()
                };
                if is_new {
                    new.push(one)
                } else {
                    old.push(one)
                }
                let look = compare(&old, &new, &RULES);
                if look.verdict != Verdict::Undecided {
                    break look.verdict;
                }
            };
            wrong += i32::from(end == Verdict::RollBack);
        }
        assert!(
            wrong <= 40,
            "{wrong} of 400 equal versions were taken back at a rate of {rate}"
        );
    }
}
