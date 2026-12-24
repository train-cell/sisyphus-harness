//! Route decisions (plan §8.2 and H8, chunk M2.2): written once, never wider than the contract of the run, and judged by what the ledger
//! knows about the end of the run and not by what anybody says.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Home, contract, fresh_clocked, receipt, runs::key, seed_session_on};
use harness_ledger::budget::{self, Reservation};
use harness_ledger::routes::{self, Asked, RouteRecord};
use harness_ledger::runs::{self, FinishRun, SubmitRun, TransitionRun};
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::{FixedClock, Ledger, LedgerError};
use harness_protocol::contracts_generated::run_generated::{RunMode, RunState, Surface};
use harness_protocol::decode::decode;
use serde_json::{Value, json};
use std::sync::Arc;

struct World {
    _home: Home,
    ledger: Ledger,
    clock: Arc<FixedClock>,
}

impl World {
    fn new() -> Self {
        let (home, ledger, clock) = fresh_clocked();
        seed_session_on(&ledger, "session-one");
        Self {
            _home: home,
            ledger,
            clock,
        }
    }

    fn run(&self, run: &str, parent: Option<&str>, privacy: &Value) {
        self.run_in("session-one", run, parent, privacy);
    }

    fn run_in(&self, session: &str, run: &str, parent: Option<&str>, privacy: &Value) {
        let mut contract = contract(run, session, "Διόρθωσε το test", &[("tests", true)]);
        contract.privacy = serde_json::from_value(privacy.clone()).unwrap();
        // The helpers of these tests change nothing, so any number of them can work at once.
        if parent.is_some() {
            contract.editable_scope.clear();
        }
        let request = SubmitRun {
            key: key(&format!("cmd-{run}")),
            contract,
            parent_run_id: parent.map(str::to_owned),
        };
        runs::submit(&self.ledger, request).unwrap();
    }

    fn record(&self, decision: &Value) -> RouteRecord {
        routes::record(&self.ledger, decision).unwrap()
    }

    /// The code and the place of the refusal. Whatever was refused is not there afterwards.
    fn refused(&self, decision: &Value) -> (&'static str, String) {
        let before = self.all().len();
        let error = routes::record(&self.ledger, decision).unwrap_err();
        assert_eq!(self.all().len(), before);
        let place = match &error {
            LedgerError::ContractRule { path, .. } => path.clone(),
            _ => String::new(),
        };
        (error.code(), place)
    }

    fn all(&self) -> Vec<RouteRecord> {
        let asked = Asked {
            limit: 100,
            ..Asked::default()
        };
        routes::list(&self.ledger, &asked).unwrap().items
    }

    fn charge(&self, run: &str, attempt: i64, tokens: i64, cost: Option<f64>) {
        let wish = Reservation {
            run_id: run.into(),
            attempt,
            provider_id: "local".into(),
            tokens_high: tokens,
            cost_usd_high: cost,
            turn: None,
        };
        budget::reserve(&self.ledger, &wish).unwrap();
    }

    fn end(&self, run: &str, state: &str, outcome: &str) {
        for to in [RunState::Queued, RunState::Running, RunState::Verifying] {
            let step = TransitionRun {
                run_id: run.into(),
                lease_epoch: 0,
                to,
                reason: None,
            };
            runs::transition(&self.ledger, &step).unwrap();
        }
        let reason = (state != "succeeded").then_some("tests_failed");
        let mut value = receipt(run, state, reason, &[("tests", outcome)]);
        value["usage"] = json!({"input_uncached_tokens": 900, "input_cached_tokens": 100, "output_tokens": 50, "cost_usd": 0.02});
        let request = FinishRun {
            key: key(&format!("end-{run}")),
            lease_epoch: 0,
            receipt: decode(&value).unwrap(),
        };
        runs::finish(&self.ledger, &request).unwrap();
    }
}

fn open() -> Value {
    json!({"local_only": false, "allowed_providers": ["local", "cloud"]})
}

fn route(id: &str, provider: &str, is_local: bool) -> Value {
    json!({"route_id": id, "provider_id": provider, "model_id": format!("model-{id}"), "model_revision": "2026-12", "local": is_local})
}

fn decision(run: &str, selected: &str) -> Value {
    json!({
        "run_id": run, "step": 0, "task_class": "bug_fix", "language": "mixed", "project_type": "python",
        "policy": "3b".repeat(32), "preference": "balanced",
        "eligible": [route("small", "local", true), route("large", "cloud", false)],
        "refused": [{"route_id": "far", "name": "far/model", "reasons": ["nobody has said what it costs"]}],
        "selected": selected, "reason": "το φθηνότερο που αρκεί", "shadow_choice": "large",
    })
}

fn with(mut decision: Value, member: &str, value: Value) -> Value {
    decision[member] = value;
    decision
}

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
    world.charge("root", 1, 10, Some(0.25));
    world.charge("root", 2, 10, Some(0.25));
    world.charge("below", 1, 5, Some(0.5));
    world.charge("other", 1, 1_000, Some(8.0));
    world.charge("last", 1, 1_000, Some(8.0));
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
    world.charge("helper", 1, 1, None);
    assert_eq!(
        (charged("root").attempts, charged("root").cost_usd),
        (4, None)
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
        world.charge(run, 1, 10, Some(0.5));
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
        world.record(&with(decision(run, "small"), member, value));
        world.end(run, "succeeded", "passed");
    }
    let counted = routes::outcomes(&world.ledger).unwrap();
    let tries: i64 = counted.iter().map(|one| one.tries).sum();
    assert_eq!((counted.len(), tries), (5, 8));
    // They have an answer, and nobody has reserved a request for it: their cost is not known, and not zero.
    assert_eq!(
        counted.iter().filter(|one| one.cost_usd.is_none()).count(),
        4
    );

    // A task whose requests were all refused has cost nothing. It does not take the cost of the others away.
    world.run("refused", None, &open());
    world.record(&with(decision("refused", "large"), "language", json!("el")));
    world.end("refused", "failed", "failed");
    world.run("paid", None, &open());
    world.record(&with(decision("paid", "large"), "language", json!("el")));
    world.charge("paid", 1, 100, Some(0.5));
    world.end("paid", "succeeded", "passed");
    let counted = routes::outcomes(&world.ledger).unwrap();
    let both = counted.iter().find(|one| one.tries == 2).unwrap();
    assert_eq!(both.cost_usd, Some(0.5));
}
