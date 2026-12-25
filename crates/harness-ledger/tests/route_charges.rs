//! What a run was charged (plan §8.5 and H8, chunk M2.2): what nobody knows is never told as nothing, and never as a number.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::routes::{World, decision, no_use, open, with};
use harness_ledger::budget::{self, AtMost};
use harness_ledger::routes::{self, Asked};
use serde_json::{Value, json};

#[test]
fn a_decision_carries_what_its_run_and_its_helpers_were_charged() {
    let world = World::new();
    for (run, parent) in [
        ("root", None),
        ("helper", Some("root")),
        ("below", Some("helper")),
        ("other", Some("root")),
        ("last", None),
    ] {
        world.run(run, parent, &open());
    }
    let nothing = world.record(&decision("root", "small")).charged;
    // No request was made, or every one was given back. That has cost nothing, and it is known.
    assert_eq!(
        (nothing.attempts, nothing.tokens, nothing.cost_usd),
        (0, 0, Some(0.0))
    );
    // This helper chose its own model, so it has its own record.
    world.record(&decision("other", "large"));
    world.paid("root", 1, 10, Some(0.25));
    world.paid("root", 2, 10, Some(0.25));
    world.paid("below", 1, 5, Some(0.5));
    world.paid("other", 1, 1_000, Some(8.0));
    world.paid("last", 1, 1_000, Some(8.0));
    let charged = |run: &str| {
        let asked = Asked {
            run_id: Some(run),
            limit: 1,
            ..Asked::default()
        };
        routes::list(&world.ledger, &asked).unwrap().items[0].charged
    };
    let root = charged("root");
    assert_eq!(
        (root.attempts, root.tokens, root.cost_usd),
        (3, 25, Some(1.0))
    );
    assert_eq!(charged("other").cost_usd, Some(8.0));
    // One price that nobody knows makes the sum unknown. It is not zero.
    world.paid("helper", 1, 1, None);
    assert_eq!(
        (charged("root").attempts, charged("root").cost_usd),
        (4, None)
    );
}

/// Zero is said only when nothing in the whole tree of runs shows that a model did something. An entry that is missing is no proof.
#[test]
fn a_cost_is_nothing_only_when_no_run_of_the_tree_shows_any_use() {
    let nobody_knows = json!({"input_uncached_tokens": null, "input_cached_tokens": null, "output_tokens": null, "cost_usd": null});
    let only = |member: &str, value: Value| with(no_use(), member, value);
    for (name, state, usage, cost) in [
        ("refused", "failed", no_use(), Some(0.0)),
        // Whoever closes a run after a crash writes this. Nothing was reserved, so no request has left.
        ("closed", "failed", nobody_knows, Some(0.0)),
        ("answered", "succeeded", no_use(), None),
        (
            "read",
            "failed",
            only("input_uncached_tokens", json!(1)),
            None,
        ),
        (
            "cached",
            "failed",
            only("input_cached_tokens", json!(1)),
            None,
        ),
        ("wrote", "failed", only("output_tokens", json!(1)), None),
        ("kept", "failed", only("cache_write_tokens", json!(1)), None),
        (
            "thought",
            "failed",
            only("reasoning_tokens", json!(1)),
            None,
        ),
        ("paid", "failed", only("cost_usd", json!(0.02)), None),
    ] {
        for is_helper in [false, true] {
            let world = World::new();
            world.run("root", None, &open());
            world.record(&decision("root", "small"));
            let who = if is_helper { "helper" } else { "root" };
            if is_helper {
                // The run above it is known to the last cent, and that does not help.
                world.run("middle", Some("root"), &open());
                world.run("helper", Some("middle"), &open());
                world.paid("root", 1, 10, Some(0.0));
            }
            let outcome = if state == "succeeded" {
                "passed"
            } else {
                "failed"
            };
            world.end_with(who, state, outcome, usage.clone());
            let charged = world.all().remove(0).charged;
            assert_eq!(charged.cost_usd, cost, "{name}, helper: {is_helper}");
            assert_eq!(charged.attempts, i64::from(is_helper), "{name}");
        }
    }
}

/// An entry that was given back is no entry for a request that was made.
#[test]
fn a_refunded_entry_does_not_cover_a_use() {
    let world = World::new();
    for (run, usage, cost) in [
        ("refused", no_use(), Some(0.0)),
        ("used", with(no_use(), "output_tokens", json!(50)), None),
    ] {
        world.run(run, None, &open());
        world.record(&decision(run, "small"));
        let entry = world.charge(run, 1, 10, Some(0.5));
        budget::refund(&world.ledger, &entry, 0).unwrap();
        world.end_with(run, "failed", "failed", usage);
        assert_eq!(world.all().remove(0).charged.cost_usd, cost, "{run}");
    }
}

/// Asking for the list of models is an attempt of no tokens and no money. It says nothing about an answer.
#[test]
fn an_attempt_of_no_tokens_does_not_cover_a_use() {
    let world = World::new();
    for (run, usage, cost) in [
        ("listed", no_use(), Some(0.0)),
        ("used", with(no_use(), "output_tokens", json!(50)), None),
    ] {
        world.run(run, None, &open());
        world.record(&decision(run, "small"));
        let entry = world.charge(run, 1, 0, Some(0.0));
        budget::settle(&world.ledger, &entry, 0, Some(0), Some(0.0)).unwrap();
        world.end_with(run, "failed", "failed", usage);
        assert_eq!(world.all().remove(0).charged.cost_usd, cost, "{run}");
    }
}

/// What was reserved is the most that a request can cost. It is no cost, and only the attempts that have told theirs have one.
#[test]
fn the_most_that_an_attempt_can_have_cost_is_not_told_as_its_cost() {
    let world = World::new();
    world.run("root", None, &open());
    world.run("helper", Some("root"), &open());
    world.record(&decision("root", "small"));
    let now = || world.all().remove(0).charged;
    let entry = world.charge("root", 1, 100, Some(3.0));
    let open_one = now();
    assert_eq!((open_one.attempts, open_one.uncertain), (1, 1));
    assert_eq!(
        (open_one.cost_usd, open_one.cost_usd_at_most),
        (None, Some(3.0))
    );
    let most = AtMost {
        tokens: Some(80),
        cost_usd: Some(2.0),
    };
    budget::mark_uncertain(&world.ledger, &entry, 0, most).unwrap();
    world.paid("helper", 1, 20, Some(0.5));
    let left = now();
    assert_eq!((left.attempts, left.uncertain), (2, 1));
    assert_eq!((left.tokens, left.uncertain_tokens), (100, 80));
    assert_eq!((left.cost_usd, left.cost_usd_at_most), (None, Some(2.5)));
    // Once it is known, both are the same.
    budget::settle(&world.ledger, &entry, 0, Some(40), Some(1.0)).unwrap();
    let known = now();
    assert_eq!((known.uncertain, known.uncertain_tokens), (0, 0));
    assert_eq!(
        (known.cost_usd, known.cost_usd_at_most),
        (Some(1.5), Some(1.5))
    );
}

/// A model of this computer bills nothing, however its request ended. A price that nobody knows has no upper bound.
#[test]
fn what_can_cost_nothing_at_most_has_cost_nothing_and_an_unknown_price_has_no_bound() {
    let world = World::new();
    for (run, cost, told) in [("near", Some(0.0), Some(0.0)), ("far", None, None)] {
        world.run(run, None, &open());
        world.record(&decision(run, "small"));
        let entry = world.charge(run, 1, 100, cost);
        budget::mark_uncertain(&world.ledger, &entry, 0, AtMost::default()).unwrap();
        world.end(run, "failed", "failed");
        let charged = world.all().remove(0).charged;
        assert_eq!((charged.cost_usd, charged.cost_usd_at_most), (told, told));
        assert_eq!((charged.uncertain, charged.uncertain_tokens), (1, 100));
    }
    // A use without an attempt has no bound either.
    world.run("hidden", None, &open());
    world.record(&decision("hidden", "small"));
    world.end("hidden", "succeeded", "passed");
    assert_eq!(world.all().remove(0).charged.cost_usd_at_most, None);
}

#[test]
fn the_cost_of_an_outcome_is_unknown_when_one_try_has_not_told_its_own() {
    let world = World::new();
    for run in ["one", "two"] {
        world.run(run, None, &open());
        world.record(&decision(run, "small"));
        let entry = world.charge(run, 1, 100, Some(3.0));
        if run == "one" {
            budget::settle(&world.ledger, &entry, 0, Some(10), Some(0.1)).unwrap();
        } else {
            budget::mark_uncertain(&world.ledger, &entry, 0, AtMost::default()).unwrap();
        }
        world.end(run, "succeeded", "passed");
        let cost = (run == "one").then_some(0.1);
        assert_eq!(routes::outcomes(&world.ledger).unwrap()[0].cost_usd, cost);
    }
}
