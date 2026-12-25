//! What the changes of the harness have cost and saved, and the pause after a month that has cost more (plan §10.5, H8 "Accounting", H11
//! "Payback example").
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::rollouts::{DAY, Day, GOOD, PILOT, World};
use common::runs::{RUN, SESSION};
use harness_ledger::budget::{self, AtMost, Reservation};
use harness_ledger::evolution::accounts::{self, Accounts, Measure, surely_less};
use harness_ledger::evolution::economics;
use harness_ledger::evolution::proposals::NewProposal;
use harness_ledger::evolution::rollout;
use harness_ledger::trials::{self, NewTrial};
use harness_ledger::{FixedIds, Ledger};
use harness_protocol::contracts_generated::run_generated::Surface;
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use std::sync::Arc;

const TEXT: &str = "rule.greek";

/// A session that needs so many tokens.
const fn uses(tokens: i64) -> Day {
    Day { tokens, ..GOOD }
}

struct Books(World);

impl Books {
    fn new() -> Self {
        Self(World::new())
    }

    fn read(&self) -> Accounts {
        accounts::read(&self.0.ledger, 50).unwrap()
    }

    fn is_paused(&self) -> bool {
        accounts::judge(&self.0.ledger).unwrap().is_some()
    }

    fn at(&self, text: &str) {
        let millis = harness_ledger::clock::contract_millis(text).unwrap();
        self.0.clock.set(millis);
    }

    fn days(&self, days: i64) {
        self.0.clock.advance(days * DAY);
    }

    /// One request of a run of the engine, below the run that asked for the trial. `None`: nobody knows how it ended.
    fn spends(&self, run: &str, tokens: i64, cost_usd: Option<f64>) -> String {
        self.0
            .submit(SESSION, PILOT, run, Some(RUN), Some(OriginId::EvolveTrial));
        self.0.starts(run);
        let entry = self.reserves(run, 1, tokens, cost_usd);
        budget::settle(&self.0.ledger, &entry, 0, Some(tokens), cost_usd).unwrap();
        entry
    }

    /// A request of a trial that has not ended.
    fn reserves_below(&self, run: &str, tokens: i64, cost_usd: Option<f64>) -> String {
        self.0
            .submit(SESSION, PILOT, run, Some(RUN), Some(OriginId::EvolveTrial));
        self.0.starts(run);
        self.reserves(run, 1, tokens, cost_usd)
    }

    fn reserves(&self, run: &str, attempt: i64, tokens: i64, cost_usd: Option<f64>) -> String {
        let wish = Reservation {
            run_id: run.into(),
            attempt,
            provider_id: "local".into(),
            tokens_high: tokens,
            cost_usd_high: cost_usd,
            turn: None,
            model_id: None,
        };
        budget::reserve(&self.0.ledger, &wish).unwrap().entry_id
    }

    /// A change that came into use after a canary in which each task needed so many tokens. The answer is how many tasks had it.
    fn in_use(&self, id: &str, artifact: &str, (old, new): (i64, i64)) -> i64 {
        self.in_use_with(id, artifact, (old, new), |_| {})
    }

    fn in_use_with(
        &self,
        id: &str,
        artifact: &str,
        (old, new): (i64, i64),
        edit: impl FnOnce(&mut NewProposal),
    ) -> i64 {
        let world = &self.0;
        world.propose(id, artifact, id, edit);
        world.decide(id, "accept", "automatic");
        world.shadow(id).unwrap();
        world.canary(id).unwrap();
        let mut with_it = 0;
        for number in 0.. {
            let arm = world.session(&format!("{id}-{number}"), id, |arm| {
                uses(if arm == "new" { new } else { old })
            });
            with_it += i64::from(arm == "new");
            if with_it == 20 {
                break;
            }
        }
        world.look(id);
        let base = world.candidate(id).baseline_sha256;
        let sha256 = world.candidate(id).candidate_sha256;
        world
            .switch(artifact, Some(id), base.as_deref(), &sha256)
            .unwrap();
        with_it
    }

    /// Later work, each task in a session of its own.
    fn work(&self, name: &str, tasks: i64) {
        for number in 0..tasks {
            let session = format!("{name}-{number}");
            self.0.clock.advance(1_000);
            self.0.session_in(&session, PILOT, Surface::Tui);
            let run = format!("run-{session}");
            self.0.submit(&session, PILOT, &run, None, None);
            self.0.works(&run, GOOD);
        }
    }

    fn goes_on(&self) -> bool {
        let world = &self.0;
        let ended = world.write(|tx| accounts::go_on_in(&world.ledger, tx));
        ended.unwrap().is_some()
    }
}

#[test]
fn a_difference_counts_only_as_far_as_it_cannot_be_chance() {
    let numbers = |from: i32| (from..from + 20).map(f64::from).collect::<Vec<_>>();
    // Ten less, with the same spread: something of it is sure, and never all of it.
    let sure = surely_less(&numbers(110), &numbers(100)).unwrap();
    assert!((0.0..10.0).contains(&sure) && sure > 5.0, "{sure}");
    // The two groups are the same, or the new one is dearer.
    assert!(surely_less(&numbers(100), &numbers(100)).unwrap() < 0.0);
    assert!(surely_less(&numbers(100), &numbers(110)).unwrap() < -10.0);
    // One huge task on either side changes nothing.
    let mut old = numbers(100);
    old[3] = 9.0e9;
    assert!(surely_less(&old, &numbers(100)).unwrap() < 0.0);
    // Where every task needs the same there is no doubt.
    assert_eq!(surely_less(&[5.0; 20], &[2.0; 20]), Some(3.0));
    // Too few to say anything: with three against three even the clearest order comes by luck in one of twenty times.
    assert_eq!(surely_less(&[9.0; 3], &[1.0; 3]), None);
    assert!(surely_less(&[9.0; 4], &[1.0; 4]).is_some());
    assert_eq!(surely_less(&[], &[1.0; 50]), None);
}

#[test]
fn a_number_that_is_none_gives_no_saving() {
    assert_eq!(surely_less(&[f64::NAN; 20], &[1.0; 20]), None);
    assert_eq!(surely_less(&[f64::INFINITY; 20], &[1.0; 20]), None);
}

#[test]
fn a_trial_costs_what_all_its_runs_have_used() {
    let books = Books::new();
    common::candidates::trial(&books.0.ledger, TEXT, "evolution");
    let first = books.spends("write", 1_000, Some(0.25));
    books.spends("compare", 5_000, Some(0.5));
    // Nobody knows how this one ended, so it counts whole.
    let lost = books.reserves("compare", 2, 700, Some(0.125));
    budget::mark_uncertain(&books.0.ledger, &lost, 0, AtMost::default()).unwrap();
    // This one was never sent.
    let back = books.reserves("compare", 3, 9_000, Some(9.0));
    budget::refund(&books.0.ledger, &back, 0).unwrap();
    books.reserves("compare", 4, 40, Some(0.01));
    let told = books.read();
    let [account] = told.accounts.as_slice() else {
        panic!("one trial: {told:?}")
    };
    assert_eq!((account.cost.tokens, account.cost.cost_usd), (6_700, 0.875));
    assert!(account.cost.is_cost_known);
    assert_eq!(account.set_aside_tokens, 40);
    // It has brought no change, and nobody has read anything. It has costs all the same.
    assert_eq!(
        (&account.candidate_id, account.reading_minutes),
        (&None, 0.0)
    );
    assert!(account.saving.is_none());
    assert_eq!(told.last_30_days.spent, account.cost);
    assert_eq!(told.last_30_days.measure, Measure::Usd);
    assert!((told.last_30_days.result + 0.875).abs() < 1e-12);
    assert!(!first.is_empty());
}

#[test]
fn what_nobody_knows_is_not_zero() {
    let books = Books::new();
    common::candidates::trial(&books.0.ledger, TEXT, "evolution");
    books.spends("paid", 1_000, Some(0.25));
    books.spends("local", 2_000, None);
    let month = books.read().last_30_days;
    assert_eq!((month.spent.tokens, month.spent.cost_usd), (3_000, 0.25));
    // The dollars are "at least", so the month is judged by its tokens.
    assert!(!month.spent.is_cost_known);
    assert_eq!((month.measure, month.result), (Measure::Tokens, -3_000.0));
}

#[test]
fn the_payback_example_of_the_plan() {
    let books = Books::new();
    common::candidates::trial(&books.0.ledger, TEXT, "evolution");
    books.spends("trial", 120_000, None);
    let tasks = books.in_use("cand", TEXT, (10_000, 7_000));
    let account = |books: &Books| books.read().accounts[0].clone();
    let saving = account(&books).saving.unwrap();
    assert_eq!((saving.each.tokens, saving.tasks), (3_000.0, tasks));
    assert_eq!(saving.saved.tokens, 60_000);
    assert_eq!(saving.each.sessions_new, 20);
    books.work("later", 40 - tasks - 1);
    assert_eq!(books.read().last_30_days.result, -3_000.0);
    // The fortieth task pays the last of it.
    books.work("fortieth", 1);
    let month = books.read().last_30_days;
    assert_eq!((month.saved.tokens, month.result), (120_000, 0.0));
    books.work("more", 1);
    assert_eq!(books.read().last_30_days.result, 3_000.0);
    // A person has read nothing here: the change needed nobody's yes.
    assert_eq!(account(&books).reading_minutes, 0.0);
}

#[test]
fn the_record_of_a_change_says_what_was_counted_and_no_longer_what_was_expected() {
    let books = Books::new();
    let world = &books.0;
    let record = |id: &str| {
        economics::get(&books.0.ledger, id)
            .unwrap()
            .expect("a record")
    };
    common::candidates::trial(&world.ledger, TEXT, "evolution");
    let open = books.reserves_below("trial", 90_000, Some(0.75));
    let tasks = books.in_use("cand", TEXT, (10_000, 7_000));
    let expected = record("cand");
    assert!(!books.is_paused());
    // The trial still has something put aside, so nobody knows its cost, and the guess stays.
    assert_eq!(
        (
            record("cand").trial_cost_tokens,
            record("cand").trial_cost_usd
        ),
        (expected.trial_cost_tokens, expected.trial_cost_usd)
    );
    budget::settle(&world.ledger, &open, 0, Some(50_000), Some(0.5)).unwrap();
    assert!(!books.is_paused());
    let told = record("cand");
    assert_eq!(
        (told.trial_cost_tokens, told.trial_cost_usd),
        (Some(50_000), Some(0.5))
    );
    assert_eq!(told.measured_saving_30d_tokens, Some(tasks * 3_000));
    // What was expected stays beside it, and nobody has measured the minutes of a person.
    assert_eq!(
        told.expected_saving_30d_tokens,
        expected.expected_saving_30d_tokens
    );
    assert_eq!(told.measured_saving_30d_minutes, None);
    // After a month without work with it nothing was saved in the last 30 days.
    books.days(31);
    books.is_paused();
    assert_eq!(record("cand").measured_saving_30d_tokens, Some(0));
    assert!(!record("cand").has_paid_back());
}

#[test]
fn a_change_goes_on_by_itself_only_when_it_is_worth_what_its_trial_has_really_cost() {
    for (used, goes) in [(100_000, true), (400_000, false)] {
        let books = Books::new();
        let world = &books.0;
        world.propose("cand", TEXT, "case-1", |new| {
            new.economics.trial_cost_tokens = Some(200_000);
            new.economics.expected_saving_30d_tokens = Some(300_000);
        });
        // The comparison comes after the proposal, and it can cost more than anybody expected.
        books.spends("trial", used, None);
        world.decide("cand", "accept", "automatic");
        assert_eq!(world.shadow("cand").is_ok(), goes, "{used}");
    }
}

#[test]
fn a_change_that_was_taken_back_saves_nothing_from_then_on() {
    let books = Books::new();
    let tasks = books.in_use("cand", TEXT, (10_000, 7_000));
    books.work("with", 5);
    let world = &books.0;
    world.clock.advance(1_000);
    let old = world.candidate("cand").baseline_sha256.unwrap();
    world
        .write(|tx| rollout::intend_undo_in(tx, "cand", "OWNER_UNDO", Some(&old), None))
        .unwrap();
    let sha256 = world.candidate("cand").candidate_sha256;
    world.switch(TEXT, None, Some(&sha256), &old).unwrap();
    books.work("without", 7);
    let saving = books.read().accounts[0].saving.unwrap();
    assert_eq!(saving.tasks, tasks + 5);
}

#[test]
fn a_difference_inside_the_noise_saves_nothing_and_a_dearer_version_too() {
    let books = Books::new();
    let world = &books.0;
    world.in_canary("cand", TEXT);
    let mut number = 0;
    let mut with_it = 0;
    while with_it < 20 {
        number += 1;
        // Between 1,000 and 1,900, whichever version it is.
        let tokens = 1_000 + (number * 37 % 10) * 100;
        let arm = world.session(&format!("s-{number}"), "cand", |_| uses(tokens));
        with_it += i32::from(arm == "new");
    }
    let saving = books.read().accounts[0].saving.unwrap();
    assert_eq!((saving.each.tokens, saving.saved.tokens), (0.0, 0));
}

#[test]
fn a_month_is_judged_after_a_month_and_the_pause_outlives_a_restart() {
    let books = Books::new();
    // Who has spent nothing is never held.
    books.days(90);
    assert!(!books.is_paused());
    assert_eq!(books.read().judged_from, None);
    books.spends("trial", 50_000, None);
    books.days(29);
    assert!(!books.is_paused());
    books.days(1);
    assert!(books.is_paused());
    let pause = books.read().pause.unwrap();
    assert_eq!(pause.month.result, -50_000.0);
    // It stays when the spending has left both windows: a month in which nothing was tried has saved nothing.
    books.days(75);
    assert!(books.is_paused());
    assert_eq!(books.read().last_30_days.result, 0.0);
    let World {
        home,
        ledger,
        clock,
    } = books.0;
    drop(ledger);
    let ids = Arc::new(FixedIds::new());
    let again = Ledger::open(&home.ledger_path(), clock, ids).unwrap();
    assert_eq!(accounts::judge(&again).unwrap().unwrap(), pause);
}

#[test]
fn the_word_of_the_owner_ends_a_pause_and_what_was_before_does_not_count_again() {
    let books = Books::new();
    books.spends("trial", 50_000, None);
    books.days(30);
    assert!(books.is_paused());
    assert!(books.goes_on());
    assert!(!books.goes_on(), "there is no second pause to end");
    books.0.clock.advance(1);
    assert!(!books.is_paused());
    assert_eq!(books.read().last_30_days.spent.tokens, 0);
    // The new month begins with the first thing that is spent in it.
    books.days(10);
    books.spends("second", 10, None);
    books.days(29);
    assert!(!books.is_paused());
    books.days(1);
    assert!(books.is_paused());
    assert_eq!(books.read().pause.unwrap().month.result, -10.0);
}

#[test]
fn a_month_that_has_saved_more_than_it_cost_ends_a_pause_and_one_that_is_even_does_not() {
    let books = Books::new();
    books.spends("trial", 100_000, None);
    books.days(30);
    assert!(books.is_paused());
    // The first costs leave the last 30 days, and a change that was on its way comes into use.
    books.0.clock.advance(1_000);
    let tasks = books.in_use("cand", TEXT, (10_000, 7_000));
    books.spends("second", 3_000 * tasks, None);
    assert_eq!(books.read().last_30_days.result, 0.0);
    assert!(books.is_paused());
    books.work("one-more", 1);
    assert!(!books.is_paused());
    assert!(books.read().pause.is_none());
}

#[test]
fn a_month_of_the_calendar_has_the_days_that_it_has() {
    for (spent, asked, from) in [
        ("2026-12-31T23:59:59Z", "2027-01-31T00:00:00Z", "2026-12-01"),
        ("2027-01-31T23:59:59Z", "2027-03-03T00:00:00Z", "2027-01-01"),
        ("2027-02-28T23:59:59Z", "2027-03-31T00:00:00Z", "2027-02-01"),
        ("2028-02-29T12:00:00Z", "2028-03-31T00:00:00Z", "2028-02-01"),
        ("2027-04-30T12:00:00Z", "2027-09-15T12:00:00Z", "2027-04-01"),
    ] {
        let books = Books::new();
        books.at(spent);
        books.spends("trial", 50_000, None);
        // As long as the month goes on it is no month yet.
        assert_eq!(books.read().since_last_costs, None, "{spent}");
        books.at(asked);
        // The last 30 days have nothing any more, and the trial is not forgotten.
        let told = books.read();
        assert_eq!(told.last_30_days.result, 0.0, "{spent}");
        let month = told.since_last_costs.unwrap();
        assert_eq!(month.from_utc, format!("{from}T00:00:00.000Z"));
        assert_eq!(month.result, -50_000.0);
        assert!(books.is_paused(), "{spent}");
        assert_eq!(books.read().pause.unwrap().month, month);
    }
}

#[test]
fn what_a_change_saves_later_counts_for_the_month_that_paid_for_it() {
    let books = Books::new();
    books.at("2027-01-31T12:00:00Z");
    books.spends("trial", 60_000, None);
    books.in_use("cand", TEXT, (10_000, 7_000));
    books.at("2027-02-10T12:00:00Z");
    books.work("later", 5);
    // Nobody has worked since. January has cost less than what came of it.
    books.at("2027-05-10T12:00:00Z");
    let told = books.read();
    assert_eq!(told.last_30_days.result, 0.0);
    assert_eq!(told.since_last_costs.unwrap().result, 15_000.0);
    assert!(!books.is_paused());
}

#[test]
fn two_changes_for_one_case_do_not_save_the_same_thing_twice() {
    let books = Books::new();
    let first = books.in_use("cand-1", TEXT, (10_000, 7_000));
    // The same case, with a change of another part. It saves less.
    let second = books.in_use("cand-2", "rule.other", (10_000, 9_000));
    let told = books.read();
    let saved = |place: usize| told.accounts[place].saving.unwrap();
    let (newer, older) = (saved(0), saved(1));
    assert_eq!(newer.saved.tokens, 1_000 * second);
    assert!(older.tasks > first, "the later sessions had it, too");
    assert_eq!(told.last_30_days.saved.tokens, older.saved.tokens);
}

#[test]
fn a_change_for_another_case_adds_its_own_saving() {
    let books = Books::new();
    books.in_use("cand-1", TEXT, (10_000, 7_000));
    let world = &books.0;
    let wish = NewTrial {
        cluster_id: "case-2".into(),
        artifact_id: "rule.other".into(),
        part: "evolution".into(),
        run_id: RUN.into(),
    };
    let begun = world
        .write(|tx| trials::begin_in(&world.ledger, tx, &wish, 0, |_| Ok(())))
        .unwrap();
    books.in_use_with("cand-2", "rule.other", (10_000, 9_000), |new| {
        new.trial_id = begun.trial_id;
        new.candidate.cluster_id = "case-2".into();
    });
    let told = books.read();
    let both: i64 = told
        .accounts
        .iter()
        .filter_map(|one| one.saving)
        .map(|one| one.saved.tokens)
        .sum();
    assert_eq!(told.last_30_days.saved.tokens, both);
}

#[test]
fn a_repair_of_something_wrong_does_not_have_to_pay_for_itself() {
    let books = Books::new();
    let world = &books.0;
    world.propose("cand", TEXT, "cand", |new| {
        new.economics.exempt_reason = Some("correctness".into());
        new.economics.expected_saving_30d_tokens = None;
    });
    books.spends("trial", 80_000, None);
    books.days(40);
    let told = books.read();
    assert_eq!(told.accounts[0].cost.tokens, 80_000);
    assert_eq!(
        told.accounts[0].exempt_reason.as_deref(),
        Some("correctness")
    );
    assert_eq!(
        (told.last_30_days.spent.tokens, told.judged_from),
        (0, None)
    );
    assert!(!books.is_paused());
}

#[test]
fn a_wish_of_the_owner_is_good_for_one_trial() {
    let books = Books::new();
    let world = &books.0;
    let takes = |case: &str| world.write(|tx| accounts::take_wish_in(tx, case)).unwrap();
    assert!(!takes("case-1"));
    for _ in 0..2 {
        world
            .write(|tx| accounts::wish_in(&world.ledger, tx, "case-1"))
            .unwrap();
    }
    assert!(!takes("case-2"));
    assert!(takes("case-1"));
    assert!(!takes("case-1"), "two wishes for one case are one");
    let code = world.refused(|tx| accounts::wish_in(&world.ledger, tx, "μια υπόθεση"));
    assert_eq!(code, "ERR_SCHEMA_PATTERN");
}

#[test]
fn a_pause_that_nobody_can_read_is_no_yes() {
    let books = Books::new();
    books.spends("trial", 50_000, None);
    books.days(30);
    assert!(books.is_paused());
    books
        .0
        .raw("UPDATE economy_pauses SET month_json = '{\"from_utc\": 3}'");
    assert!(accounts::judge(&books.0.ledger).is_err());
    assert!(accounts::read(&books.0.ledger, 5).is_err());
}

#[test]
fn very_large_numbers_stay_exact() {
    const MOST: i64 = (1 << 53) - 1;
    let books = Books::new();
    common::candidates::trial(&books.0.ledger, TEXT, "evolution");
    books.spends("large", MOST - 1, None);
    books.spends("small", 1, None);
    let month = books.read().last_30_days;
    assert_eq!(month.spent.tokens, MOST);
    #[allow(clippy::cast_precision_loss)] // It fits.
    let wanted = -(MOST as f64);
    assert_eq!(month.result.to_bits(), wanted.to_bits());
}
