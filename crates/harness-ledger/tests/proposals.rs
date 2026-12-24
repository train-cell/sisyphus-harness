//! Proposals: a candidate comes with its trial, its contract, its costs and the models that wrote it, or not at all.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::candidates::{proposal, trial};
use common::runs::{RUN, SESSION, key, submit_goal};
use common::{fresh_clocked, hash_of, seed_session_on};
use harness_ledger::budget::{self, Reservation};
use harness_ledger::evolution::candidates::{self, CandidateStatus as S, Evidence, Mode};
use harness_ledger::evolution::pages::{self, Filter};
use harness_ledger::evolution::proposals::{self, Author, Ended, NewProposal, Proposal};
use harness_ledger::runs::{self, CancelRun};
use harness_ledger::{FixedClock, Ledger, LedgerError};
use rusqlite::Transaction;
use serde_json::json;
use std::sync::Arc;

struct World {
    _home: common::Home,
    ledger: Ledger,
    clock: Arc<FixedClock>,
}

/// A trial of an artifact, in a run that goes on.
fn world() -> World {
    let (home, ledger, clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit_goal(&ledger, "cmd-1", "goal").unwrap();
    World {
        _home: home,
        ledger,
        clock,
    }
}

impl World {
    fn trial(&self, artifact: &str, part: &str) -> String {
        trial(&self.ledger, artifact, part)
    }

    fn propose(&self, new: &NewProposal) -> Result<Proposal, LedgerError> {
        self.ledger
            .write(|tx| proposals::propose_in(&self.ledger, tx, new))
    }

    fn reject(&self, id: &str, reason: &str) -> Result<Ended, LedgerError> {
        self.ledger
            .write(|tx| proposals::reject_in(&self.ledger, tx, id, reason, true))
    }

    fn ask_a_model(&self, attempt: i64, model: Option<&str>) -> String {
        let reservation = Reservation {
            run_id: RUN.into(),
            attempt,
            provider_id: "local".into(),
            tokens_high: 10,
            cost_usd_high: Some(0.0),
            turn: None,
            model_id: model.map(str::to_owned),
        };
        let entry = budget::reserve(&self.ledger, &reservation).unwrap();
        entry.entry_id
    }

    fn page(&self, filter: &Filter, limit: u32, after: Option<&str>) -> Vec<String> {
        let page = pages::page(&self.ledger, filter, limit, after).unwrap();
        page.items
            .into_iter()
            .map(|one| one.candidate.candidate_id)
            .collect()
    }
}

fn author(model: &str) -> Author {
    Author {
        provider_id: "local".into(),
        model_id: model.into(),
        version: "v1".into(),
        quantization: Some("8bit".into()),
    }
}

fn code<T: std::fmt::Debug>(result: Result<T, LedgerError>) -> &'static str {
    result.unwrap_err().code()
}

#[test]
fn a_proposal_is_read_back_as_it_was_made() {
    let world = world();
    world.ask_a_model(1, Some("qwen-3"));
    let trial = world.trial("rule.greek", "evolution");
    let mut new = proposal("cand-1", &trial, "v2");
    new.authors = vec![author("qwen-3"), author("gemma")];
    let made = world.propose(&new).unwrap();
    assert_eq!(made.candidate.status, S::Staged);
    assert_eq!(
        (&made.contract, &made.economics),
        (&new.contract, &new.economics)
    );
    assert_eq!(
        (
            &made.authors,
            &made.trial_id,
            &made.change_key,
            &made.reason
        ),
        (&new.authors, &trial, &new.change_key, &None)
    );
    let page = pages::page(&world.ledger, &Filter::default(), 10, None).unwrap();
    assert_eq!((page.items, page.unreadable.len()), (vec![made], 0));
}

/// Nothing of a refused proposal stays, so the next attempt is not in its way.
#[test]
fn a_proposal_that_lacks_a_part_leaves_nothing() {
    let world = world();
    let trial = world.trial("rule.greek", "evolution");
    let good = proposal("cand-1", &trial, "v2");
    let mut no_undo = good.clone();
    no_undo.contract.undo = vec![];
    assert_eq!(code(world.propose(&no_undo)), "ERR_SCHEMA_ITEMS");
    let mut no_fix = good.clone();
    no_fix.contract.expected_fixes = vec![];
    assert_eq!(code(world.propose(&no_fix)), "ERR_CONTRACT_RULE");
    let mut below_zero = good.clone();
    below_zero.economics.trial_cost_minutes = Some(-1.0);
    assert_eq!(code(world.propose(&below_zero)), "ERR_SCHEMA_RANGE");
    let mut other_id = good.clone();
    other_id.economics.candidate_id = "cand-2".into();
    assert_eq!(code(world.propose(&other_id)), "ERR_CONTRACT_RULE");
    let mut twice = good.clone();
    twice.authors = vec![author("gemma"), author("gemma")];
    assert_eq!(code(world.propose(&twice)), "ERR_CONTRACT_RULE");
    assert!(world.page(&Filter::default(), 10, None).is_empty());
    world.propose(&good).unwrap();
}

#[test]
fn the_trial_has_to_be_the_one_that_was_admitted_for_this() {
    let world = world();
    let trial = world.trial("rule.greek", "evolution");
    assert_eq!(
        code(world.propose(&proposal("cand-1", "trial-nobody", "v2"))),
        "ERR_NOT_FOUND"
    );
    for change in [
        |new: &mut NewProposal| new.candidate.cluster_id = "case-2".into(),
        |new: &mut NewProposal| new.candidate.artifact_id = "rule.other".into(),
        |new: &mut NewProposal| {
            new.candidate.mode = Mode::OrganicGrowth;
            new.contract.mode = Mode::OrganicGrowth;
        },
    ] {
        let mut new = proposal("cand-1", &trial, "v2");
        change(&mut new);
        assert_eq!(code(world.propose(&new)), "ERR_CONTRACT_RULE");
    }
    world.propose(&proposal("cand-1", &trial, "v2")).unwrap();
    world.reject("cand-1", "slower").unwrap();
    // One trial gives one candidate, also after a rejection.
    assert_eq!(
        code(world.propose(&proposal("cand-2", &trial, "v3"))),
        "ERR_CONTRACT_RULE"
    );
    // Nobody works for a run that has ended.
    let late = world.trial("rule.greek", "evolution");
    let end = CancelRun {
        key: key("cmd-end"),
        run_id: RUN.into(),
        reason: "user_cancelled".into(),
        note: None,
    };
    runs::cancel(&world.ledger, &end).unwrap();
    assert_eq!(
        code(world.propose(&proposal("cand-3", &late, "v3"))),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn one_artifact_has_one_open_change() {
    let world = world();
    let (first, second) = (
        world.trial("rule.greek", "evolution"),
        world.trial("Rule.Greek", "evolution"),
    );
    world.propose(&proposal("cand-1", &first, "v2")).unwrap();
    // On the usual disk `Rule.Greek` is the same folder.
    let mut other = proposal("cand-2", &second, "v3");
    other.candidate.artifact_id = "Rule.Greek".into();
    let refusal = world.propose(&other).unwrap_err();
    assert_eq!(refusal.code(), "ERR_CANDIDATE_OPEN");
    assert!(refusal.to_string().contains("cand-1"), "{refusal}");
    let none = Evidence::default();
    candidates::move_to(&world.ledger, "cand-1", S::Evaluating, &none).unwrap();
    assert_eq!(code(world.propose(&other)), "ERR_CANDIDATE_OPEN");
    // Without a clear result it does not keep the place, and takes it back only when it is free.
    candidates::move_to(&world.ledger, "cand-1", S::Undecided, &none).unwrap();
    world.propose(&other).unwrap();
    let back = candidates::move_to(&world.ledger, "cand-1", S::Evaluating, &none);
    assert_eq!(code(back), "ERR_CONTRACT_RULE");
}

#[test]
fn a_rejected_change_is_known_again_with_its_reason() {
    let world = world();
    let next = || world.trial("rule.greek", "evolution");
    world.propose(&proposal("cand-1", &next(), "v2")).unwrap();
    for (reason, wanted) in [
        ("  \n", "ERR_CONTRACT_RULE"),
        ("\u{200b}…", "ERR_CONTRACT_RULE"),
        (&"λ".repeat(1001), "ERR_CONTRACT_RULE"),
    ] {
        assert_eq!(code(world.reject("cand-1", reason)), wanted);
    }
    let rejected = world.reject("cand-1", "Χάνει την αλλαγή έργου").unwrap();
    assert_eq!(rejected.status, S::Rejected);
    let kept = pages::page(&world.ledger, &Filter::default(), 1, None).unwrap();
    assert_eq!(kept.items[0].candidate.status, S::Rejected);
    assert_eq!(kept.items[0].reason, Some(rejected.reason));
    assert_eq!(
        code(world.reject("cand-1", "again")),
        "ERR_INVALID_TRANSITION"
    );

    // Another reason and other words around it do not make another change of it.
    let mut again = proposal("cand-2", &next(), "v2");
    again.contract.weakness = "Something else".into();
    let refusal = world.propose(&again).unwrap_err();
    assert_eq!(refusal.code(), "ERR_CHANGE_KNOWN");
    assert!(refusal.to_string().contains("Χάνει την αλλαγή έργου"));
    again.change_key = hash_of("v3");
    world.propose(&again).unwrap();
    // The same content is another change in another artifact that is there already, and the same idea as a new part.
    let elsewhere = |id: &str, part: &str, mode: Mode| {
        let mut new = proposal(id, &world.trial("rule.other", part), "v2");
        new.candidate.artifact_id = "rule.other".into();
        (new.candidate.mode, new.contract.mode) = (mode, mode);
        world.propose(&new)
    };
    let grown = elsewhere("cand-3", "growth", Mode::OrganicGrowth);
    assert_eq!(code(grown), "ERR_CHANGE_KNOWN");
    elsewhere("cand-4", "evolution", Mode::RepairOptimize).unwrap();
}

#[test]
fn a_new_part_is_not_tried_under_two_names_at_once() {
    let world = world();
    let named = |id: &str, name: &str, content: &str| {
        let mut new = proposal(id, &world.trial(name, "growth"), content);
        new.candidate.artifact_id = name.into();
        (new.candidate.mode, new.contract.mode) = (Mode::OrganicGrowth, Mode::OrganicGrowth);
        world.propose(&new)
    };
    named("cand-1", "rule.one", "v2").unwrap();
    let again = named("cand-2", "rule.two", "v2").unwrap_err();
    assert_eq!(again.code(), "ERR_CHANGE_KNOWN");
    assert!(again.to_string().contains("cand-1"), "{again}");
    named("cand-3", "rule.two", "v3").unwrap();
}

/// Everything in the run of the trial and below it counts, whether it was only set aside, used, or nobody knows.
#[test]
fn a_cost_is_at_least_what_was_used() {
    let world = world();
    let first = world.ask_a_model(1, None);
    let epoch = runs::get(&world.ledger, RUN).unwrap().lease_epoch;
    budget::settle(&world.ledger, &first, epoch, Some(700), Some(0.02)).unwrap();
    // What is only set aside, and what was never used, is no cost.
    world.ask_a_model(2, None);
    let unused = world.ask_a_model(3, None);
    budget::refund(&world.ledger, &unused, epoch).unwrap();
    let trial = world.trial("rule.greek", "evolution");
    let mut new = proposal("cand-1", &trial, "v2");
    for (tokens, dollars, wanted) in [
        (Some(699), None, "/economics/trial_cost_tokens"),
        (Some(700), Some(0.019), "/economics/trial_cost_usd"),
        (None, Some(0.0), "/economics/trial_cost_usd"),
    ] {
        new.economics.trial_cost_tokens = tokens;
        new.economics.trial_cost_usd = dollars;
        let refusal = world.propose(&new).unwrap_err();
        assert_eq!(refusal.code(), "ERR_CONTRACT_RULE");
        assert!(refusal.to_string().contains(wanted), "{refusal}");
    }
    new.economics.trial_cost_tokens = Some(700);
    new.economics.trial_cost_usd = Some(0.02);
    world.propose(&new).unwrap();
}

/// An answer of the kernel has a size at most. A page that would be larger ends before that, and none is lost.
#[test]
fn a_page_of_large_proposals_ends_early() {
    let world = world();
    let words = "Ω".repeat(256);
    let mut made = Vec::new();
    for at in 0..45 {
        let artifact = format!("rule.{at}");
        let mut new = proposal(
            &format!("cand-{at:02}"),
            &world.trial(&artifact, "evolution"),
            &format!("v{at}"),
        );
        new.candidate.artifact_id = artifact;
        new.contract.expected_risks = (0..64)
            .map(|task| json!({"task_id": format!("task-{task}"), "risk": words}))
            .collect();
        new.contract.expected_fixes = (0..64)
            .map(|task| json!({"task_id": format!("task-{task}"), "outcome": words}))
            .collect();
        world.propose(&new).unwrap();
        made.push(new.contract.candidate_id);
        world.clock.advance(1000);
    }
    made.reverse();
    let (mut seen, mut after, mut pages_seen) = (Vec::new(), None, 0);
    loop {
        let page = pages::page(&world.ledger, &Filter::default(), 200, after.as_deref()).unwrap();
        let text = serde_json::to_string(&page).unwrap();
        assert!(text.len() < 5 << 19, "{} bytes", text.len());
        seen.extend(page.items.into_iter().map(|one| one.candidate.candidate_id));
        pages_seen += 1;
        after = page.next_cursor;
        if after.is_none() {
            break;
        }
    }
    assert_eq!(seen, made);
    assert!(pages_seen > 1);
}

/// The computer was off for a week. That says nothing about the change.
#[test]
fn a_change_that_nobody_has_tried_may_come_again() {
    let world = world();
    let next = || world.trial("rule.greek", "evolution");
    let late = |id: &str| {
        let work = |tx: &Transaction<'_>| {
            proposals::lapse_in(&world.ledger, tx, id, "nobody has tried it")
        };
        world.ledger.write(work)
    };
    world.propose(&proposal("cand-1", &next(), "v2")).unwrap();
    let ended = late("cand-1").unwrap();
    assert_eq!(
        (ended.status, ended.reason.as_str()),
        (S::Undecided, "nobody has tried it")
    );
    let page = pages::page(&world.ledger, &Filter::default(), 1, None).unwrap();
    assert!(page.items[0].is_untried);
    assert_eq!(page.items[0].reason.as_ref(), Some(&ended.reason));
    world.propose(&proposal("cand-2", &next(), "v2")).unwrap();
    // What somebody has said no to does not come again, whatever was before.
    world.reject("cand-2", "Χάνει την αλλαγή έργου").unwrap();
    assert_eq!(code(late("cand-2")), "ERR_INVALID_TRANSITION");
    let again = world.propose(&proposal("cand-3", &next(), "v2"));
    assert_eq!(code(again), "ERR_CHANGE_KNOWN");
}

/// Whoever was asked for text in this run has written a part of it, as far as anybody can know.
#[test]
fn a_model_that_was_asked_is_named() {
    let world = world();
    world.ask_a_model(1, Some("qwen-3"));
    // The runs that will compare the versions are set aside without a model, and what was given back was never asked.
    world.ask_a_model(2, None);
    let unused = world.ask_a_model(3, Some("gemma"));
    let epoch = runs::get(&world.ledger, RUN).unwrap().lease_epoch;
    budget::refund(&world.ledger, &unused, epoch).unwrap();
    let trial = world.trial("rule.greek", "evolution");
    let mut new = proposal("cand-1", &trial, "v2");
    let refusal = world.propose(&new).unwrap_err();
    assert_eq!(refusal.code(), "ERR_CONTRACT_RULE");
    assert!(refusal.to_string().contains("qwen-3"), "{refusal}");
    new.authors = vec![author("qwen-3")];
    world.propose(&new).unwrap();
}

#[test]
fn the_newest_come_first_and_a_page_ends() {
    let world = world();
    for (at, id) in ["cand-b", "cand-c", "cand-a"].iter().enumerate() {
        let trial = world.trial("rule.greek", "evolution");
        world
            .propose(&proposal(id, &trial, &format!("v{at}")))
            .unwrap();
        if at < 2 {
            world.reject(id, "slower").unwrap();
        }
        // Two of them have the same time.
        world.clock.advance(if at == 0 { 0 } else { 1000 });
    }
    let all = Filter::default();
    assert_eq!(world.page(&all, 10, None), ["cand-a", "cand-c", "cand-b"]);
    let first = pages::page(&world.ledger, &all, 2, None).unwrap();
    assert_eq!(first.next_cursor.as_deref(), Some("cand-c"));
    assert_eq!(world.page(&all, 2, Some("cand-c")), ["cand-b"]);
    let some = |filter: Filter| world.page(&filter, 10, None);
    assert_eq!(
        some(Filter {
            status: Some(S::Rejected),
            ..Filter::default()
        }),
        ["cand-c", "cand-b"]
    );
    assert_eq!(
        some(Filter {
            artifact_id: Some("RULE.greek".into()),
            ..Filter::default()
        })
        .len(),
        3
    );
    assert!(
        some(Filter {
            cluster_id: Some("case-9".into()),
            ..Filter::default()
        })
        .is_empty()
    );
    let in_other_letters = some(Filter {
        cluster_id: Some("CASE-1".into()),
        ..Filter::default()
    });
    assert_eq!(in_other_letters.len(), 3);
    let unknown = pages::page(&world.ledger, &all, 2, Some("cand-z"));
    assert_eq!(code(unknown), "ERR_NOT_FOUND");
}
