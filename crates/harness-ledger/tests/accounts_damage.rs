//! A record that does not read, and a clock that was wrong, in the accounts of the changes (plan §10.5, §4 rule 9). The owner always gets out
//! of a pause, money that was spent counts, and one damaged record holds up nobody else.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::books::{Books, TEXT};
use harness_ledger::evolution::accounts::{self, Damage};
use harness_ledger::evolution::economics;

const EACH: (i64, i64) = (10_000, 7_000);

#[test]
fn the_owner_ends_a_pause_that_does_not_read_and_nothing_else_does() {
    for damage in [
        "month_json = '{\"from_utc\": 3}'",
        "month_json = x'ff00'",
        "began_at = x'ff00'",
    ] {
        let books = Books::new();
        books.tries("one", 50_000, None);
        books.days(30);
        assert!(books.is_paused());
        books.0.raw(&format!("UPDATE economy_pauses SET {damage}"));
        // A pause that nobody can read is a pause.
        assert!(books.is_paused(), "{damage}");
        assert!(books.read().pause.is_some(), "{damage}");
        assert!(books.goes_on(), "{damage}");
        assert!(!books.is_paused(), "{damage}");
        assert_eq!(books.read().pause, None);
        assert_eq!(books.read().last_30_days.spent.tokens, 0, "{damage}");
    }
}

#[test]
fn a_month_that_has_paid_ends_a_pause_that_does_not_read() {
    let books = Books::new();
    books.tries("one", 50_000, None);
    books.days(30);
    assert!(books.is_paused());
    books.0.raw("UPDATE economy_pauses SET month_json = '{'");
    books.in_use("cand", TEXT, EACH);
    assert!(!books.is_paused());
}

#[test]
fn what_is_spent_after_the_word_of_the_owner_counts_whatever_the_clock_said_then() {
    let books = Books::new();
    books.tries("one", 50_000, None);
    books.in_use("cand", TEXT, EACH);
    books.tries("two", 50_000, None);
    books.days(30);
    assert!(books.is_paused());
    // The clock is four years ahead when the owner says it.
    books.days(4 * 365);
    assert!(books.goes_on());
    books.days(-4 * 365);
    let told = books.read();
    let nothing = (
        told.last_30_days.spent.tokens,
        told.last_30_days.saved.tokens,
    );
    assert_eq!(
        (nothing, told.judged_from),
        ((0, 0), None),
        "what was before is settled"
    );
    books.pays("work-one", 2, 9_000_000, None);
    books.work("later", 1);
    let month = books.read().last_30_days;
    assert_eq!((month.spent.tokens, month.saved.tokens), (9_000_000, 3_000));
    assert!(!books.is_paused(), "a month needs a month");
    books.days(30);
    assert!(books.is_paused());
    assert_eq!(
        books.read().pause.unwrap().month.unwrap().result,
        -8_997_000.0
    );
}

#[test]
fn money_with_a_date_that_does_not_read_was_spent_all_the_same() {
    for date in ["'χθες'", "x'ff'", "'2031-01-01T00:00:00.000Z'"] {
        let books = Books::new();
        books.tries("one", 50_000, None);
        books.tries("two", 1_000, None);
        books.0.raw(&format!(
            "UPDATE budget_entries SET created_at = {date} WHERE run_id = 'work-one'"
        ));
        assert_eq!(books.read().last_30_days.spent.tokens, 51_000, "{date}");
        books.days(40);
        // It counts in every month until the owner has looked.
        let told = books.read();
        assert_eq!(told.last_30_days.spent.tokens, 50_000, "{date}");
        assert_eq!(told.since_last_costs.unwrap().spent.tokens, 51_000);
        assert!(books.is_paused(), "{date}");
        assert!(books.goes_on());
        assert_eq!(books.read().last_30_days.spent.tokens, 0, "{date}");
    }
}

#[test]
fn a_cost_that_does_not_read_holds_up_nobody_and_makes_no_money() {
    for (damage, tokens, dollars) in [
        ("tokens = 'πολλά'", 1_000, true),
        ("tokens = NULL", 1_000, true),
        ("tokens = -5000000", 1_000, true),
        ("tokens = 7.5", 1_000, true),
        ("cost_usd = 'ακριβά'", 51_000, false),
        ("cost_usd = -100.0", 51_000, false),
        ("cost_usd = 9e999", 51_000, false),
    ] {
        let books = Books::new();
        books.tries("one", 50_000, Some(0.5));
        books.tries("two", 1_000, Some(0.25));
        books.0.raw(&format!(
            "UPDATE budget_entries SET {damage} WHERE run_id = 'work-one'"
        ));
        let told = books.read();
        let spent = told.last_30_days.spent;
        assert_eq!(
            (spent.tokens, spent.is_cost_known),
            (tokens, dollars),
            "{damage}"
        );
        let cost = if dollars { 0.75 } else { 0.25 };
        assert_eq!(
            (spent.cost_usd, told.last_30_days.result),
            (cost, -cost),
            "{damage}"
        );
        assert_eq!(told.accounts.len(), 2, "{damage}");
        books.is_paused();
        // It belongs to no session of a canary.
        let named = Damage::Tokens {
            artifact_id: None,
            candidate_id: None,
        };
        let is_named = accounts::damage(&books.0.ledger).unwrap() == [named];
        assert_eq!(is_named, dollars, "{damage}");
    }
}

#[test]
fn a_session_whose_tokens_do_not_read_is_left_out_and_the_others_count() {
    for damage in ["'πολλά'", "-5000000", "NULL"] {
        let books = Books::new();
        books.in_canary("cand", TEXT, EACH, |_| {});
        let world = &books.0;
        let before = books.saving().each;
        assert_eq!(accounts::damage(&world.ledger), Ok(vec![]));
        let arm = |arm: &str| {
            let sql = "SELECT session_id FROM session_versions WHERE arm = ?1 LIMIT 1";
            world
                .ledger
                .read(|connection| Ok(connection.query_row(sql, [arm], |row| row.get(0))?))
                .unwrap()
        };
        let session: String = arm("old");
        world.raw(&format!(
            "UPDATE budget_entries SET tokens = {damage} WHERE run_id = 'run-{session}'"
        ));
        let each = books.saving().each;
        assert_eq!(each.sessions_old, before.sessions_old - 1, "{damage}");
        assert_eq!((each.tokens, each.sessions_new), (before.tokens, 20));
        let named = Damage::Tokens {
            artifact_id: Some(TEXT.into()),
            candidate_id: Some("cand".into()),
        };
        assert_eq!(accounts::damage(&world.ledger), Ok(vec![named]), "{damage}");
        // The change goes on its way, and so does every other one.
        books.comes_into_use("cand", TEXT);
        assert!(!books.is_paused(), "{damage}");
        assert_eq!(
            world
                .ledger
                .write(|tx| accounts::record_in(&world.ledger, tx)),
            Ok(())
        );
        let looked = harness_ledger::evolution::rollout::get(&world.ledger, "cand").unwrap();
        assert_eq!(
            looked.unwrap().look.unwrap().old.sessions,
            each.sessions_old
        );
    }
}

/// Another program has written into the file, without the rules that ours keeps there.
fn breaks(books: &Books, sql: &str) {
    let connection = rusqlite::Connection::open(books.0.home.ledger_path()).unwrap();
    let off = "PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON;";
    connection.execute_batch(off).unwrap();
    assert_eq!(connection.execute(sql, []), Ok(1), "{sql}");
}

#[test]
fn one_record_that_does_not_read_hides_no_other_one_and_stops_no_trial() {
    for damage in [
        "trials SET run_id = x'ff00' WHERE run_id = 'ask-broken'",
        "evolution_candidates SET status = x'ff00' WHERE candidate_id = 'cand'",
        "evolution_candidates SET status = 'of tomorrow' WHERE candidate_id = 'cand'",
        "evolution_economics SET exempt_reason = x'ff00' WHERE candidate_id = 'cand'",
        "runs SET parent_run_id = x'ff00' WHERE run_id = 'work-broken'",
        "runs SET state = x'ff00' WHERE run_id = 'run-cand-0'",
        "runs SET last_seq = x'ff00' WHERE run_id = 'run-cand-0'",
    ] {
        let books = Books::new();
        books.tries("broken", 1_000, None);
        books.in_use("cand", TEXT, EACH);
        books.tries("other", 90_000, None);
        breaks(&books, &format!("UPDATE {damage}"));
        let told = books.read();
        assert_eq!(told.accounts.len(), 3, "{damage}");
        assert_eq!(told.accounts[0].cost.tokens, 90_000, "{damage}");
        // What was used counts, also when nobody can say any more which trial it was for.
        assert_eq!(told.last_30_days.spent.tokens, 91_000, "{damage}");
        // The trials wait because of the month, and not because of the record.
        books.days(31);
        assert!(books.is_paused(), "{damage}");
        assert!(books.goes_on() && !books.is_paused(), "{damage}");
    }
}

#[test]
fn a_change_whose_case_does_not_read_is_a_case_of_its_own() {
    let books = Books::new();
    books.in_use("cand-1", TEXT, EACH);
    books.in_use("cand-2", "rule.other", EACH);
    let saved = |books: &Books| books.read().last_30_days.saved.tokens;
    let one = saved(&books);
    books
        .0
        .raw("UPDATE evolution_candidates SET cluster_id = x'ff00' WHERE candidate_id = 'cand-2'");
    assert!(!books.is_paused());
    assert!(
        saved(&books) > one,
        "nobody can say any more that it is the same case"
    );
    // The name of the trial does not read either, and the others are shown.
    books
        .0
        .raw("UPDATE trials SET cluster_id = x'ff00' WHERE rowid = 2");
    assert_eq!(books.read().accounts.len(), 2);
}

#[test]
fn the_record_of_a_change_shows_never_less_than_what_was_used_and_what_is_put_aside() {
    let books = Books::new();
    let trial = books.tries("one", 400_000, Some(4.0));
    books.0.propose("cand", "rule.one", "one", |new| {
        new.trial_id = trial;
        new.candidate.cluster_id = "case-one".into();
        new.economics.trial_cost_tokens = Some(400_000);
        new.economics.trial_cost_usd = Some(4.0);
        new.economics.expected_saving_30d_tokens = Some(400_001);
    });
    let record = |books: &Books| {
        books.is_paused();
        let told = economics::get(&books.0.ledger, "cand").unwrap().unwrap();
        (told.trial_cost_tokens, told.trial_cost_usd)
    };
    assert_eq!(record(&books), (Some(400_000), Some(4.0)));
    books.reserves("work-one", 2, 1_000, Some(0.5));
    assert_eq!(record(&books), (Some(401_000), Some(4.5)));
    // Nobody knows what this one can cost at most.
    books.reserves("work-one", 3, 1_000, None);
    assert_eq!(record(&books), (Some(402_000), None));
}
