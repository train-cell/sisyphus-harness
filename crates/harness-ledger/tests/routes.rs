//! Route decisions (plan §8.2 and H8, chunk M2.2): written once, never wider than the contract of the run, and judged by what the ledger
//! knows about the end of the run and not by what anybody says.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::receipt;
use common::routes::{World, decision, no_use, open, route, with};
use harness_ledger::budget;
use harness_ledger::routes::{self, Asked};
use harness_ledger::sessions::{self, NewSession};
use harness_protocol::contracts_generated::run_generated::{RunMode, RunState, Surface};
use serde_json::json;

#[test]
fn a_decision_is_written_once_and_never_anew() {
    let world = World::new();
    world.run("run-one", None, &open());
    let first = world.record(&decision("run-one", "small"));
    assert_eq!(first.decision.selected.0, "small");
    assert_eq!(first.decision.reason, "το φθηνότερο που αρκεί");
    assert_eq!(
        (first.state, first.is_verified),
        (RunState::Accepted, false)
    );
    world.clock.advance(60_000);
    // The answer was lost and the same decision comes again: it is the one from before, with its time.
    assert_eq!(world.record(&decision("run-one", "small")), first);
    let (code, _) = world.refused(&decision("run-one", "large"));
    assert_eq!(code, "ERR_COMMAND_CONFLICT");
    // Another step of the same run is another decision.
    world.record(&with(decision("run-one", "large"), "step", json!(1)));
    assert_eq!(world.all().len(), 2);
}

#[test]
fn a_route_never_allows_more_than_the_contract_of_the_run() {
    let world = World::new();
    world.run("open", None, &open());
    world.run(
        "here",
        None,
        &json!({"local_only": true, "allowed_providers": ["local", "cloud"]}),
    );
    world.run(
        "one",
        None,
        &json!({"local_only": false, "allowed_providers": ["local"]}),
    );
    world.run(
        "nobody",
        None,
        &json!({"local_only": false, "allowed_providers": []}),
    );
    let rule = |place: &str| ("ERR_CONTRACT_RULE", place.to_owned());
    // The large model is far away. It may not even be a possible choice, whatever was chosen.
    assert_eq!(
        world.refused(&decision("here", "small")),
        rule("/eligible/1/local")
    );
    assert_eq!(
        world.refused(&decision("one", "small")),
        rule("/eligible/1/provider_id")
    );
    assert_eq!(
        world.refused(&decision("nobody", "small")),
        rule("/eligible/1/provider_id")
    );
    assert_eq!(world.refused(&decision("open", "far")), rule("/selected"));
    assert_eq!(
        world.refused(&decision("open", "missing")),
        rule("/selected")
    );
    let shadow = with(decision("open", "small"), "shadow_choice", json!("far"));
    assert_eq!(world.refused(&shadow), rule("/shadow_choice"));
    let twice = json!([
        route("small", "local", true),
        route("small", "cloud", false)
    ]);
    assert_eq!(
        world.refused(&with(decision("open", "small"), "eligible", twice)),
        rule("/eligible/1/route_id")
    );
    let both = json!([{"route_id": "large", "name": "cloud/large", "reasons": ["too dear"]}]);
    assert_eq!(
        world.refused(&with(decision("open", "small"), "refused", both)),
        rule("/refused/0/route_id")
    );
    // With an empty list only the models of this computer are left.
    let mut alone = with(
        decision("nobody", "small"),
        "eligible",
        json!([route("small", "local", true)]),
    );
    alone["shadow_choice"] = json!("small");
    world.record(&alone);
}

#[test]
fn a_decision_is_about_a_run_that_is_still_open() {
    let world = World::new();
    assert_eq!(
        world.refused(&decision("nowhere", "small")).0,
        "ERR_NOT_FOUND"
    );
    world.run("run-one", None, &open());
    let known = world.record(&decision("run-one", "small"));
    world.end("run-one", "succeeded", "passed");
    let late = with(decision("run-one", "small"), "step", json!(1));
    assert_eq!(
        world.refused(&late),
        ("ERR_CONTRACT_RULE", "/run_id".into())
    );
    // Whoever repeats the old one still gets its answer.
    assert_eq!(
        world.record(&decision("run-one", "small")).decided_utc,
        known.decided_utc
    );
}

/// Nobody can say that a model did well or was cheap: both come from the receipt, and a receipt needs a passed check.
#[test]
fn what_became_of_a_run_comes_from_its_receipt() {
    let world = World::new();
    world.run("run-one", None, &open());
    let usage = json!({"input_uncached_tokens": 1, "input_cached_tokens": 0, "output_tokens": 1, "cost_usd": 0.0});
    let told = with(decision("run-one", "small"), "actual", usage);
    assert_eq!(
        world.refused(&told),
        ("ERR_CONTRACT_RULE", "/actual".into())
    );

    let before = world.record(&decision("run-one", "small"));
    assert_eq!((before.decision.actual, before.wall_ms), (None, None));
    world.end("run-one", "succeeded", "passed");
    let after = world.all().remove(0);
    let used = after.decision.actual.unwrap();
    assert_eq!(
        (
            used.input_uncached_tokens,
            used.output_tokens,
            used.cost_usd
        ),
        (Some(900), Some(50), Some(0.02))
    );
    assert_eq!(
        (after.state, after.is_verified, after.wall_ms),
        (RunState::Succeeded, true, Some(1_000))
    );

    world.run("run-two", None, &open());
    world.record(&decision("run-two", "small"));
    world.end("run-two", "failed", "failed");
    let failed = world.all().remove(0);
    assert_eq!(
        (failed.state, failed.is_verified),
        (RunState::Failed, false)
    );

    // The use of a run with two routes belongs to neither of them.
    world.run("run-three", None, &open());
    world.record(&decision("run-three", "small"));
    world.record(&with(decision("run-three", "large"), "step", json!(1)));
    world.end("run-three", "succeeded", "passed");
    assert!(
        world.all()[..2]
            .iter()
            .all(|one| one.decision.actual.is_none())
    );
}

#[test]
fn a_list_comes_in_pages_and_keeps_to_a_run_or_a_project() {
    let world = World::new();
    for number in 0..5 {
        world.run(&format!("run-{number}"), None, &open());
        world.record(&decision(&format!("run-{number}"), "small"));
    }
    let page = |before: Option<&str>| {
        let asked = Asked {
            limit: 2,
            before,
            ..Asked::default()
        };
        routes::list(&world.ledger, &asked).unwrap()
    };
    let (mut seen, mut cursor) = (Vec::new(), None);
    loop {
        let found = page(cursor.as_deref());
        seen.extend(found.items.into_iter().map(|one| one.decision.run_id.0));
        cursor = found.next_cursor;
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(seen, ["run-4", "run-3", "run-2", "run-1", "run-0"]);
    let of = |project: &str| {
        let asked = Asked {
            project_id: Some(project),
            limit: 100,
            ..Asked::default()
        };
        routes::list(&world.ledger, &asked).unwrap().items.len()
    };
    assert_eq!((of("project-one"), of("project-two")), (5, 0));
    for (limit, before) in [(0, None), (100_000, None), (1, Some("somewhere"))] {
        let asked = Asked {
            limit,
            before,
            ..Asked::default()
        };
        assert!(
            routes::list(&world.ledger, &asked).is_err(),
            "{limit} {before:?}"
        );
    }
}

#[test]
fn outcomes_count_finished_work_of_a_person_and_nothing_else() {
    let world = World::new();
    let surfaces = [("trial", Surface::Eval), ("calendar", Surface::Cron)];
    for (session, surface) in surfaces {
        let new = NewSession {
            session_id: Some(session.into()),
            surface,
            mode: RunMode::Ask,
            model_profile: "profile-one".into(),
            project_id: Some("project-one".into()),
            repo_root: None,
            worktree_path: None,
            git_branch: None,
        };
        sessions::create(&world.ledger, &new).unwrap();
        world.run_in(session, &format!("run-{session}"), None, &open());
        world.record(&decision(&format!("run-{session}"), "small"));
        world.end(&format!("run-{session}"), "succeeded", "passed");
    }
    assert_eq!(routes::outcomes(&world.ledger).unwrap(), []);

    for (run, state, outcome) in [
        ("good", "succeeded", "passed"),
        ("again", "succeeded", "passed"),
        ("bad", "failed", "failed"),
        ("spent", "budget_exhausted", "missing"),
    ] {
        world.run(run, None, &open());
        world.record(&decision(run, "small"));
        world.paid(run, 1, 10, Some(0.5));
        world.end(run, state, outcome);
    }
    // Still going on, stopped by a person, and with two routes: no proof for anybody.
    world.run("open", None, &open());
    world.record(&decision("open", "small"));
    world.run("stopped", None, &open());
    world.record(&decision("stopped", "small"));
    world.end("stopped", "cancelled", "missing");
    world.run("mixed", None, &open());
    world.record(&decision("mixed", "small"));
    world.record(&with(decision("mixed", "large"), "step", json!(1)));
    world.end("mixed", "succeeded", "passed");
    // Without a language nobody knows which tasks it can be compared with.
    world.run("older", None, &open());
    let mut older = decision("older", "small");
    older.as_object_mut().unwrap().remove("language");
    world.record(&older);
    world.end("older", "succeeded", "passed");

    let counted = routes::outcomes(&world.ledger).unwrap();
    assert_eq!(counted.len(), 1);
    let one = &counted[0];
    assert_eq!((one.tries, one.verified), (4, 2));
    // The failed tries were paid too.
    assert_eq!((one.cost_usd, one.wall_ms), (Some(2.0), Some(4_000)));
    assert_eq!(
        (one.group.model_id.as_str(), one.group.task_class.as_str()),
        ("model-small", "bug_fix")
    );

    // Another language, another kind of project, another model or another edition of the rules is another count.
    for (run, member, value) in [
        ("greek", "language", json!("el")),
        ("rust", "project_type", json!("rust")),
        ("newer", "policy", json!("4c".repeat(32))),
        ("large", "selected", json!("large")),
    ] {
        world.run(run, None, &open());
        let chosen = with(decision(run, "small"), member, value);
        world.record(&chosen);
        // Nobody knows the price of this one.
        let provider = if run == "large" { "cloud" } else { "local" };
        let entry = world.charge_at((run, 1), (provider, None), 10, None);
        budget::settle(&world.ledger, &entry, 0, Some(10), None).unwrap();
        world.end(run, "succeeded", "passed");
    }
    let counted = routes::outcomes(&world.ledger).unwrap();
    let tries: i64 = counted.iter().map(|one| one.tries).sum();
    assert_eq!((counted.len(), tries), (5, 8));
    // A cost that is not known is not zero.
    assert_eq!(
        counted.iter().filter(|one| one.cost_usd.is_none()).count(),
        4
    );

    // A task whose requests were all refused has cost nothing. It does not take the cost of the others away.
    world.run("refused", None, &open());
    world.record(&with(decision("refused", "large"), "language", json!("el")));
    world.end_with("refused", "failed", "failed", no_use());
    world.run("paid", None, &open());
    world.record(&with(decision("paid", "large"), "language", json!("el")));
    let entry = world.charge_at(("paid", 1), ("cloud", Some("model-large")), 100, Some(0.5));
    budget::settle(&world.ledger, &entry, 0, Some(100), Some(0.5)).unwrap();
    world.end("paid", "succeeded", "passed");
    let counted = routes::outcomes(&world.ledger).unwrap();
    let both = counted.iter().find(|one| one.tries == 2).unwrap();
    assert_eq!(both.cost_usd, Some(0.5));
}

/// A decision can be written until the run ends, so also after the work. Who did the work is said by the requests that were paid for.
#[test]
fn a_model_that_was_not_asked_gets_no_proof_from_the_work_of_another_one() {
    let world = World::new();
    for (run, asked, tries, verified) in [
        ("asked", vec![("local", Some("model-small"))], 1, 1),
        ("unnamed", vec![("local", None)], 1, 1),
        // A summary may be written by a smaller model of the same provider.
        (
            "helped",
            vec![("local", Some("model-small")), ("local", Some("tiny"))],
            1,
            1,
        ),
        ("other", vec![("cloud", Some("model-large"))], 0, 0),
        (
            "both",
            vec![
                ("local", Some("model-small")),
                ("cloud", Some("model-large")),
            ],
            0,
            0,
        ),
        ("namesake", vec![("cloud", Some("model-small"))], 0, 0),
        ("sister", vec![("local", Some("model-large"))], 0, 0),
        ("nobody", vec![], 0, 0),
    ] {
        let world_of_one = World::new();
        for world in [&world, &world_of_one] {
            world.run(run, None, &open());
            for (attempt, whom) in (1..).zip(&asked) {
                let entry = world.charge_at((run, attempt), *whom, 10, Some(0.0));
                budget::settle(&world.ledger, &entry, 0, Some(10), Some(0.0)).unwrap();
            }
            world.record(&decision(run, "small"));
            world.end(run, "succeeded", "passed");
        }
        let counted = routes::outcomes(&world_of_one.ledger).unwrap();
        let sums = counted
            .first()
            .map_or((0, 0), |one| (one.tries, one.verified));
        assert_eq!(sums, (tries, verified), "{run}");
    }
    let counted = routes::outcomes(&world.ledger).unwrap();
    assert_eq!((counted.len(), counted[0].tries), (1, 3));
}

/// Asking for a list of models is no work, and a failure without any request is still a try that did not come to its end.
#[test]
fn a_failed_try_counts_without_a_request_and_a_list_of_models_is_none() {
    let world = World::new();
    world.run("listed", None, &open());
    let entry = world.charge_at(("listed", 1), ("cloud", None), 0, Some(0.0));
    budget::settle(&world.ledger, &entry, 0, Some(0), Some(0.0)).unwrap();
    world.record(&decision("listed", "small"));
    world.end_with("listed", "failed", "failed", no_use());
    let counted = routes::outcomes(&world.ledger).unwrap();
    assert_eq!((counted[0].tries, counted[0].verified), (1, 0));
    assert_eq!(counted[0].cost_usd, Some(0.0));
}

/// A run that ended before it began has a time that nobody knows. It was not done in no time.
#[test]
fn a_clock_that_goes_back_in_a_run_gives_it_no_time_of_zero() {
    let world = World::new();
    for (run, finished, wall) in [
        ("back", "2026-12-23T17:59:59.999Z", None),
        ("still", "2026-12-23T18:00:00.000Z", Some(0)),
    ] {
        world.run(run, None, &open());
        world.record(&decision(run, "small"));
        world.paid(run, 1, 10, Some(0.0));
        world.work(run);
        let mut value = receipt(run, "succeeded", None, &[("tests", "passed")]);
        value["finished_utc"] = json!(finished);
        world.finish(run, &value);
        assert_eq!(world.all().remove(0).wall_ms, wall, "{run}");
        assert_eq!(routes::outcomes(&world.ledger).unwrap()[0].wall_ms, None);
    }
}
