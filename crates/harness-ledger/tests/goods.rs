//! The last good state, when a comparison with it is due, and what a way back moves (plan §10.4 "Drift check", Appendix J4).
//! The whole way with files stands in `crates/harness-kernel/tests/last_good.rs`.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::hash_of;
use common::rollouts::{DAY, World, code};
use harness_ledger::evolution::goods::{
    self, Compared, Due, GoodState, Items, Reason, Step, Verdict, When, Why,
};

const WHEN: When = When {
    promotions: 2,
    days: 30,
    most_lost: 0.05,
};

/// Parts with the names of their versions.
fn items(parts: &[(&str, &str)]) -> Items {
    let named = parts.iter();
    named
        .map(|(part, version)| ((*part).to_owned(), hash_of(version)))
        .collect()
}

fn keep(world: &World, why: Why, live: &Items) -> GoodState {
    world
        .write(|tx| goods::keep_in(&world.ledger, tx, why, live, None))
        .unwrap()
}

fn due(world: &World) -> Option<Due> {
    goods::standing(&world.ledger, &WHEN).unwrap().unwrap().2
}

fn steps(world: &World, state: &GoodState, live: &Items, is_for_the_owner: bool) -> Vec<Step> {
    world
        .write(|tx| goods::steps_on(tx, state, live, is_for_the_owner))
        .unwrap()
}

fn names(steps: &[Step]) -> Vec<&str> {
    steps.iter().map(|one| one.artifact_id.as_str()).collect()
}

#[test]
fn a_comparison_is_due_after_changes_and_never_without_one() {
    let world = World::new();
    assert_eq!(goods::newest(&world.ledger).unwrap(), None);
    assert_eq!(goods::standing(&world.ledger, &WHEN).unwrap(), None);
    let first = keep(&world, Why::First, &items(&[("rule.greek", "v1")]));
    assert_eq!((first.why, first.through), (Why::First, 0));
    world.clock.advance(40 * DAY);
    assert_eq!(due(&world), None, "it is old, and nothing has changed");
    world.in_use("cand-1", "rule.greek", "v1");
    assert_eq!(due(&world), Some(Due::Days));
    keep(&world, Why::Owner, &items(&[("rule.greek", "cand-1")]));
    assert_eq!(due(&world), None);
    world.in_use("cand-2", "rule.greek", "cand-1");
    assert_eq!(due(&world), None);
    world.in_use("cand-3", "rule.greek", "cand-2");
    assert_eq!(due(&world), Some(Due::Promotions));
    // One that was taken back is no change since then.
    world
        .switch(
            "rule.greek",
            None,
            Some(&hash_of("cand-3")),
            &hash_of("cand-2"),
        )
        .unwrap();
    assert_eq!(due(&world), None);
    // A clock that was set back makes nothing old.
    world.clock.advance(-90 * DAY);
    assert_eq!(due(&world), None);
}

#[test]
fn what_an_undo_took_away_comes_back_only_for_the_owner() {
    let world = World::new();
    world.in_use("cand-1", "rule.greek", "v1");
    world.in_use("cand-2", "rule.short", "s1");
    let state = keep(
        &world,
        Why::Owner,
        &items(&[("rule.greek", "cand-1"), ("rule.short", "cand-2")]),
    );
    // One goes on, one is taken back, and a new one comes.
    world.in_use("cand-3", "rule.greek", "cand-1");
    world
        .switch("rule.short", None, Some(&hash_of("cand-2")), &hash_of("s1"))
        .unwrap();
    let live = items(&[
        ("rule.greek", "cand-3"),
        ("rule.short", "s1"),
        ("rule.new", "n1"),
    ]);
    let by_itself = steps(&world, &state, &live, false);
    assert_eq!(names(&by_itself), ["rule.greek", "rule.new"]);
    assert_eq!(by_itself[0].to_sha256, Some(hash_of("cand-1")));
    assert_eq!(by_itself[1].to_sha256, None);
    let for_the_owner = steps(&world, &state, &live, true);
    assert_eq!(
        names(&for_the_owner),
        ["rule.greek", "rule.new", "rule.short"]
    );
    // A part that is not there any more was taken away by somebody.
    let gone = items(&[("rule.greek", "cand-1")]);
    assert!(steps(&world, &state, &gone, false).is_empty());
    assert_eq!(names(&steps(&world, &state, &gone, true)), ["rule.short"]);
}

#[test]
fn a_way_back_is_written_down_before_it_begins_and_stays_open_until_its_end() {
    let world = World::new();
    world.in_use("cand-1", "rule.greek", "v1");
    let state = keep(&world, Why::Owner, &items(&[("rule.greek", "cand-1")]));
    world.in_use("cand-2", "rule.greek", "cand-1");
    world.in_use("cand-3", "rule.greek", "cand-2");
    let live = items(&[("rule.greek", "cand-3")]);
    let plan = steps(&world, &state, &live, true);
    let begun = world
        .write(|tx| goods::begin_restore_in(&world.ledger, tx, &state, Reason::Owner, &plan))
        .unwrap();
    let open = goods::open_restore(&world.ledger).unwrap().unwrap();
    assert_eq!((&open, &open.steps), (&begun, &plan));
    world
        .switch(
            "rule.greek",
            None,
            Some(&hash_of("cand-3")),
            &hash_of("cand-1"),
        )
        .unwrap();
    for id in ["cand-2", "cand-3"] {
        let reason = world.reason(id).unwrap();
        assert!(reason.contains("last good state"), "{id}: {reason}");
    }
    assert_eq!(world.reason("cand-1"), None);
    let result = serde_json::json!({"parts": plan, "left": []});
    world
        .write(|tx| goods::end_restore_in(&world.ledger, tx, &begun.restore_id, &result))
        .unwrap();
    assert_eq!(goods::open_restore(&world.ledger).unwrap(), None);
}

#[test]
fn a_state_or_a_way_back_that_was_changed_from_outside_is_an_error() {
    let world = World::new();
    let state = keep(&world, Why::First, &items(&[("rule.greek", "v1")]));
    let corrupt = "ERR_LEDGER_CORRUPT";
    for sql in [
        "UPDATE good_states SET items_json = '{}'",
        "UPDATE good_states SET items_json = 'nothing'",
        "UPDATE good_states SET items_json = '[1]'",
    ] {
        world.raw(sql);
        assert_eq!(code(goods::newest(&world.ledger)), corrupt, "{sql}");
        assert_eq!(
            code(goods::standing(&world.ledger, &WHEN)),
            corrupt,
            "{sql}"
        );
    }
    world.raw(&format!(
        "INSERT INTO restores (restore_id, state_id, why, plan_json, begun_at) VALUES ('back-1', '{}', 'owner', '[7]', 'now')",
        state.state_id
    ));
    assert_eq!(code(goods::open_restore(&world.ledger)), corrupt);
}

#[test]
fn the_same_two_states_are_compared_once() {
    let world = World::new();
    let state = keep(&world, Why::First, &items(&[("rule.greek", "v1")]));
    let live = hash_of("live");
    let compared = |live: &str| goods::compared(&world.ledger, &state.state_id, live).unwrap();
    assert_eq!(compared(&live), None);
    let found = Compared {
        experiment_id: "plan-1".into(),
        verdict: Verdict::Undecided,
        code: "DEFER_UNDECIDED".into(),
        reason: "μια απώλεια δεν αποκλείεται".into(),
        difference: Some(-0.02),
    };
    let note = |live: &str, found: &Compared| {
        world.write(|tx| goods::note_compared_in(&world.ledger, tx, &state.state_id, live, found))
    };
    note(&live, &found).unwrap();
    assert_eq!(compared(&live), Some(found.clone()));
    // Whoever tries again until it says yes gets nothing for it.
    let luckier = Compared {
        experiment_id: "plan-2".into(),
        verdict: Verdict::Fine,
        ..found.clone()
    };
    note(&live, &luckier).unwrap_err();
    assert_eq!(compared(&live), Some(found));
    // Other live versions are another question.
    let other = hash_of("other");
    note(&other, &luckier).unwrap();
    assert_eq!(compared(&other).unwrap().verdict, Verdict::Fine);
}
