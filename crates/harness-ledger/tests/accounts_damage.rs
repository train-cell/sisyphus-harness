//! A record that does not read, and a clock that was wrong, in the accounts of the changes (plan §10.5, §4 rule 9). The owner always gets out
//! of a pause, money that was spent counts, and one damaged record holds up nobody else.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::books::{Books, TEXT};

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
