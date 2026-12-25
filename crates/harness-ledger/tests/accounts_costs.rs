//! The bill of a trial (plan §10.5, H8 "Accounting"): everything that was used for it, in its account and in the month, once.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::books::{Books, TEXT};
use common::exams::{Work, ran, work};
use common::hash_of;
use common::rollouts::World;
use harness_ledger::arena::{self, NewExperiment};
use harness_ledger::budget::{self, AtMost};
use harness_ledger::evolution::accounts::{self, Account, Measure};
use harness_ledger::evolution::gate;
use harness_ledger::{FixedIds, Ledger};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use rusqlite::params;
use std::sync::Arc;

/// The kernel has stored this change as a repair.
fn repairs(books: &Books, id: &str) {
    books.0.raw(&format!(
        "UPDATE evolution_economics SET exempt_reason = 'correctness' WHERE candidate_id = '{id}'"
    ));
}

/// The month that was worked out on paper before anybody read the code. Asked on 20 April at 10:00 UTC, the last 30 days begin on 21 March
/// at 10:00, and March is the last month with costs that is over.
#[test]
fn a_month_that_was_worked_out_by_hand() {
    let books = Books::new();
    let trial = |at: &str, name: &str| {
        books.at(at);
        books.asks(&format!("ask-{name}"));
        let trial = books.begins(
            &format!("ask-{name}"),
            &format!("case-{name}"),
            &format!("rule.{name}"),
        );
        books.below(
            &format!("work-{name}"),
            &format!("ask-{name}"),
            Some(OriginId::EvolveTrial),
        );
        trial
    };
    let pays = |name: &str, tokens, cost| books.pays(&format!("work-{name}"), 1, tokens, cost);
    let holds = |name: &str, tokens, cost| books.reserves(&format!("work-{name}"), 1, tokens, cost);
    trial("2026-03-05T09:00:00Z", "c1");
    pays("c1", 100_000, Some(1.0));
    trial("2026-03-10T12:00:00Z", "c8");
    pays("c8", 30_000, Some(0.3));
    // Nobody knows the price of this one.
    trial("2026-03-25T12:00:00Z", "c3");
    pays("c3", 200_000, None);
    // The program was killed here, so it counts whole after the next start.
    trial("2026-03-26T12:00:00Z", "c4");
    holds("c4", 80_000, Some(0.8));
    trial("2026-03-27T12:00:00Z", "c5");
    let back = holds("c5", 60_000, Some(0.6));
    budget::refund(&books.0.ledger, &back, 0).unwrap();
    trial("2026-03-28T12:00:00Z", "c6");
    let lost = holds("c6", 40_000, Some(0.4));
    budget::mark_uncertain(&books.0.ledger, &lost, 0, AtMost::default()).unwrap();
    // It repairs something.
    let repair = trial("2026-03-28T13:00:00Z", "c7");
    pays("c7", 70_000, Some(0.7));
    books.0.propose("cand-c7", "rule.c7", "c7", |new| {
        new.trial_id = repair;
        new.candidate.cluster_id = "case-c7".into();
        new.economics.trial_cost_usd = Some(0.7);
    });
    repairs(&books, "cand-c7");
    // On both sides of the change of the clock in Athens, and of the end of March there.
    trial("2026-03-29T00:59:00Z", "c10");
    pays("c10", 15_000, Some(0.15));
    books.at("2026-03-29T01:01:00Z");
    books.pays("work-c10", 2, 10_000, Some(0.1));
    trial("2026-03-31T23:30:00Z", "c2");
    pays("c2", 50_000, Some(0.5));
    trial("2026-04-02T12:00:00Z", "c9");
    pays("c9", 20_000, Some(0.2));
    books.below("helper-c9", "work-c9", None);
    books.at("2026-04-02T12:05:00Z");
    books.pays("helper-c9", 1, 10_000, Some(0.1));
    books.at("2026-04-20T10:00:00Z");
    let World {
        home,
        ledger,
        clock,
    } = books.0;
    drop(ledger);
    let ledger = Ledger::open(&home.ledger_path(), clock, Arc::new(FixedIds::new())).unwrap();
    let told = accounts::read(&ledger, 200).unwrap();
    for (month, tokens, dollars) in [
        (told.last_30_days, 425_000, 2.25),
        (told.since_last_costs.unwrap(), 555_000, 3.55),
    ] {
        assert_eq!(month.spent.tokens, tokens);
        assert!(
            (month.spent.cost_usd - dollars).abs() < 1e-9 && !month.spent.is_cost_known,
            "{month:?}"
        );
        assert!((month.result + dollars).abs() < 1e-9 && month.measure == Measure::Usd);
    }
    let exempt: Vec<&Account> = told
        .accounts
        .iter()
        .filter(|one| one.exempt_reason.is_some())
        .collect();
    let [repair] = exempt.as_slice() else {
        panic!("one repair: {exempt:?}")
    };
    assert_eq!((repair.cost.tokens, repair.cost.cost_usd), (70_000, 0.7));
    assert!(accounts::judge(&ledger).unwrap().is_some());
}

#[test]
fn the_month_counts_what_the_account_counts_whatever_origin_a_run_below_the_trial_has() {
    let books = Books::new();
    books.asks("ask-1");
    books.begins("ask-1", "case-1", TEXT);
    books.pays("ask-1", 1, 7, Some(1.0));
    let origins = [
        Some(OriginId::EvolveTrial),
        Some(OriginId::Test),
        Some(OriginId::EvalRun),
        Some(OriginId::Replay),
        Some(OriginId::CronRun),
        None,
    ];
    let mut tokens = 10;
    for (number, origin) in origins.into_iter().enumerate() {
        let run = format!("work-{number}");
        books.below(&run, "ask-1", origin);
        books.pays(&run, 1, tokens, Some(1.0));
        tokens *= 10;
    }
    let told = books.read();
    assert_eq!(told.accounts[0].cost.tokens, 1_111_117);
    assert_eq!(told.last_30_days.spent, told.accounts[0].cost);
    assert!(told.judged_from.is_some());
}

#[test]
fn a_repair_takes_no_other_trial_of_the_same_run_out_of_the_month() {
    let books = Books::new();
    books.asks("ask-1");
    let mut trials = Vec::new();
    for name in ["a", "b"] {
        trials.push(books.begins("ask-1", &format!("case-{name}"), &format!("rule.{name}")));
    }
    books.below("work", "ask-1", Some(OriginId::EvolveTrial));
    books.pays("work", 1, 900_000, Some(9.0));
    for (name, trial) in ["a", "b"].into_iter().zip(trials) {
        // As long as one trial of this run is no repair, everything that it has used counts.
        assert_eq!(books.read().last_30_days.spent.tokens, 900_000, "{name}");
        let id = format!("cand-{name}");
        books.0.propose(&id, &format!("rule.{name}"), name, |new| {
            new.trial_id = trial;
            new.candidate.cluster_id = format!("case-{name}");
            new.economics.trial_cost_tokens = Some(900_000);
            new.economics.trial_cost_usd = Some(9.0);
        });
        repairs(&books, &id);
    }
    assert_eq!(books.read().last_30_days.spent.tokens, 0);
    // Both are shown with what was used for them.
    for id in ["cand-a", "cand-b"] {
        assert_eq!(books.account_of(id).cost.tokens, 900_000);
    }
}

/// The run of a critic, which stands below no other run.
fn critic(run: &'static str, question: &str) -> Work<'static> {
    Work {
        goal: question.into(),
        ..work(run)
    }
}

#[test]
fn a_trial_pays_for_its_critic_once() {
    let books = Books::new();
    let world = &books.0;
    let trial = books.tries("one", 1_000, None);
    world.propose("cand", "rule.one", "one", |new| {
        new.trial_id = trial;
        new.candidate.cluster_id = "case-one".into();
    });
    let experiment = NewExperiment {
        experiment_id: "plan-one".into(),
        candidate_id: Some("cand".into()),
        hypothesis: "Γράφει πιο σύντομα".into(),
        primary_outcome: "tokens".into(),
        margin: 0.1,
        max_attempts: 100,
        stopping_rule: "every stage once".into(),
        scorer_sha256: hash_of("scorer"),
        registered_utc: world.ledger.now(),
        verdict: None,
    };
    arena::register(&world.ledger, &experiment).unwrap();
    let question = "Μπορεί να χρησιμοποιηθεί η Α; Και η Β;";
    // Whoever has the same words before anybody has asked is no critic.
    ran(&world.ledger, &critic("before", question));
    world
        .write(|tx| gate::ask_critic_in(&world.ledger, tx, "cand", "plan-one", "B", question))
        .unwrap();
    // The first one broke off, so a second one was asked. And one says itself for what it works.
    for run in ["critic-1", "critic-2", "critic-3"] {
        ran(&world.ledger, &critic(run, question));
    }
    ran(&world.ledger, &critic("other", "Τι ώρα είναι;"));
    let origin = "DROP TRIGGER run_origins_stay";
    world.raw(origin);
    world.raw("UPDATE run_origins SET origin_id = 'evolve_trial' WHERE run_id = 'critic-3'");
    let connection = rusqlite::Connection::open(world.home.ledger_path()).unwrap();
    for (run, tokens) in [
        ("before", 7_000_000),
        ("critic-1", 150_000),
        ("critic-2", 20_000),
        ("critic-3", 3_000),
        ("other", 7_000_000),
    ] {
        let sql = "UPDATE budget_entries SET kind = 'settled', tokens = ?2 WHERE run_id = ?1";
        assert_eq!(connection.execute(sql, params![run, tokens]).unwrap(), 1);
    }
    assert_eq!(books.account_of("cand").cost.tokens, 174_000);
    assert_eq!(books.read().last_30_days.spent.tokens, 174_000);
    assert!(!books.is_paused());
    let record = harness_ledger::evolution::economics::get(&books.0.ledger, "cand");
    assert_eq!(record.unwrap().unwrap().trial_cost_tokens, Some(174_000));
    // A trial that repairs something has a critic that does the same.
    repairs(&books, "cand");
    assert_eq!(books.read().last_30_days.spent.tokens, 0);
}
