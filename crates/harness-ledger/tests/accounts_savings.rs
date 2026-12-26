//! What a change has saved (plan §10.5, H11 "eligible success"): only tasks that ended well with it at work, and nothing after its end.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::books::{Books, TEXT, uses};
use common::rollouts::{BAD, Day, GOOD, PILOT, used};
use harness_ledger::evolution::rollout;
use harness_protocol::contracts_generated::telemetry_generated::OriginId;

const EACH: (i64, i64) = (10_000, 7_000);

#[test]
fn only_a_task_that_ended_well_has_saved_something() {
    let books = Books::new();
    let tasks = books.in_use("cand", TEXT, EACH);
    books.work_as("failed", 40, BAD);
    let out_of_budget = Day {
        end: "budget_exhausted",
        ..GOOD
    };
    books.work_as("spent", 3, out_of_budget);
    assert_eq!(books.saving().tasks, tasks);
    // Another model has taken this one over and brought it to a good end.
    let first = books.begins_work("taken-over");
    let world = &books.0;
    world.works(&first, BAD);
    let second = "run-second";
    world.submit(
        "taken-over",
        PILOT,
        second,
        Some(&first),
        Some(OriginId::User),
    );
    world.works(second, GOOD);
    assert_eq!(books.saving().tasks, tasks + 1);
}

#[test]
fn a_task_counts_only_when_the_part_was_at_work_in_it() {
    let books = Books::new();
    let tasks = books.in_use("cand", TEXT, EACH);
    let world = &books.0;
    let works = |session: &str, said: Option<&[&str]>| {
        let run = books.begins_work(session);
        let said = said.map(|parts| used("small", parts));
        world.works_with(&run, GOOD, said.as_ref());
    };
    works("another-part", Some(&["rule.other"]));
    works("no-part", Some(&[]));
    // Unknown is not "it was there".
    works("says-nothing", None);
    assert_eq!(books.saving().tasks, tasks);
    works("with-it", Some(&["rule.other", TEXT]));
    assert_eq!(books.saving().tasks, tasks + 1);
    // One task is one, however often and in whatever letters it names the part.
    works("names-it-twice", Some(&[TEXT, &TEXT.to_uppercase()]));
    assert_eq!(books.saving().tasks, tasks + 2);
    // The run that has asked no model has used it for nothing.
    let run = books.begins_work("asks-nobody");
    world.works_with(&run, GOOD, Some(&used("small", &[TEXT])));
    world.raw(&format!(
        "UPDATE budget_entries SET kind = 'refunded' WHERE run_id = '{run}'"
    ));
    assert_eq!(books.saving().tasks, tasks + 2);
}

#[test]
fn a_part_for_one_model_saves_something_only_in_the_tasks_of_that_model() {
    let books = Books::new();
    // The first 24 letters of the digest of the name `small`, as `shortName` in `packages/cli/src/parts/rules.ts` makes them.
    let part = "flags.for-81db8ebbbbc69c6c6ad4a6aa";
    let tasks = books.in_use("cand", part, EACH);
    let world = &books.0;
    for (number, (model, counted)) in [("small", 1), ("large", 1), ("small", 2)]
        .into_iter()
        .enumerate()
    {
        let run = books.begins_work(&format!("later-{number}"));
        world.works_with(&run, GOOD, Some(&used(model, &[part])));
        assert_eq!(books.saving().tasks, tasks + counted, "{model}");
    }
    // A rule for everybody is for everybody.
    let books = Books::new();
    let tasks = books.in_use("cand", "rule.for-everybody", EACH);
    let run = books.begins_work("later");
    books
        .0
        .works_with(&run, GOOD, Some(&used("large", &["rule.for-everybody"])));
    assert_eq!(books.saving().tasks, tasks + 1);
}

#[test]
fn a_canary_that_was_given_up_saves_nothing_more() {
    let books = Books::new();
    let tasks = books.in_canary("cand", TEXT, EACH, |_| {});
    let world = &books.0;
    let with_it: String = world
        .ledger
        .read(|connection| {
            let sql = "SELECT session_id FROM session_versions WHERE arm = 'new' LIMIT 1";
            Ok(connection.query_row(sql, [], |row| row.get(0))?)
        })
        .unwrap();
    let goes_on = |run: &str| {
        world.clock.advance(1_000);
        world.submit(&with_it, PILOT, run, None, None);
        world.works(run, uses(10_000));
    };
    goes_on("run-before");
    assert_eq!(books.saving().tasks, tasks + 1);
    world
        .write(|tx| rollout::give_up_in(&world.ledger, tx, "cand", "too few sessions"))
        .unwrap();
    for number in 0..5 {
        goes_on(&format!("run-after-{number}"));
    }
    assert_eq!(books.saving().tasks, tasks + 1);
}

#[test]
fn the_order_of_things_says_what_came_after_an_undo_and_not_the_clock() {
    let books = Books::new();
    let tasks = books.in_use("cand", TEXT, EACH);
    books.work("with", 5);
    // The clock is a year ahead for a moment, and in that moment the owner takes the change back.
    books.days(365);
    books.undo("cand", TEXT);
    books.days(-365);
    books.work("without", 50);
    assert_eq!(books.saving().tasks, tasks + 5);
    books.days(366);
    assert_eq!(books.saving().tasks, tasks + 5);
}

#[test]
fn a_case_in_other_letters_is_the_same_case() {
    let books = Books::new();
    books.in_use("cand-1", TEXT, EACH);
    books.in_use_with("cand-2", "rule.other", EACH, |new| {
        new.candidate.cluster_id = "CASE-1".into();
    });
    let told = books.read();
    let of_each = told.accounts.iter().filter_map(|one| one.saving);
    let largest = of_each.map(|one| one.saved.tokens).max().unwrap();
    assert_eq!(told.last_30_days.saved.tokens, largest);
}

#[test]
fn a_second_canary_claims_nothing_that_was_done_without_the_change() {
    let books = Books::new();
    let world = &books.0;
    books.in_use("other", "rule.other", (100, 100));
    let with_it = books.in_canary("cand", TEXT, EACH, |_| {});
    let tasks = || books.account_of("cand").saving.unwrap().tasks;
    assert_eq!(tasks(), with_it);
    let session: String = world
        .ledger
        .read(|connection| {
            let sql = "SELECT session_id FROM session_versions WHERE candidate_id = 'cand' AND arm = 'new' LIMIT 1";
            Ok(connection.query_row(sql, [], |row| row.get(0))?)
        })
        .unwrap();
    let goes_on = |run: &str| {
        world.clock.advance(1_000);
        world.submit(&session, PILOT, run, None, None);
        world.works(run, GOOD);
    };
    world
        .write(|tx| rollout::give_up_in(&world.ledger, tx, "cand", "too few sessions"))
        .unwrap();
    goes_on("run-between");
    assert_eq!(tasks(), with_it);
    // The gate has accepted it once more. The conversation of the first canary goes on with the old version.
    world.decide("cand", "accept", "automatic");
    world.shadow("cand").unwrap();
    world.canary("cand").unwrap();
    goes_on("run-later");
    assert_eq!(tasks(), 0);
    // The next one that gets it has it.
    let is_new =
        |number: &i32| world.session(&format!("again-{number}"), "cand", |_| GOOD) == "new";
    assert!((0..100).any(|number| is_new(&number)));
    assert_eq!(tasks(), 1);
}
