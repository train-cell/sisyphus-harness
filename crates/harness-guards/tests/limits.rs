//! The limits of the owner: no file means the careful defaults, and a file that cannot be used stops everything.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::{Home, mode};
use harness_guards::Code;
use harness_guards::limits::{Cap, Limits, SetBy, Trials};
use std::os::unix::fs::symlink;

#[test]
fn without_a_file_nothing_costs_money_and_trials_are_few() {
    let limits = Limits::read(Home::new().path()).unwrap();
    assert_eq!(limits.day.max_cost_usd, Some(0.0));
    assert_eq!(
        (limits.trials.max_per_cluster, limits.trials.cooldown_hours),
        (3, 24)
    );
    assert!(limits.trials.max_per_day > 0);
}

/// The money of a trial is held as long as it is open.
#[test]
fn a_trial_has_two_weeks_or_what_the_owner_says_between_a_day_and_sixty() {
    let days = |text: &str| {
        let home = Home::new();
        home.write("limits.json", text);
        Limits::read(home.path()).map(|limits| limits.trials.max_days)
    };
    assert_eq!(days("{}").unwrap(), 14);
    for asked in [1, 60] {
        let text = format!(r#"{{"trials":{{"max_days":{asked}}}}}"#);
        assert_eq!(days(&text).unwrap(), asked);
    }
    for asked in ["0", "61", "-1", "1.5", "null", "\"7\""] {
        let error = days(&format!(r#"{{"trials":{{"max_days":{asked}}}}}"#)).unwrap_err();
        assert_eq!(error.code(), Code::SettingsInvalid, "{asked}");
    }
    let home = Home::new();
    home.write("limits.json", r#"{"trials":{"max_days":3}}"#);
    let (_, shown) = Limits::read_shown(home.path()).unwrap();
    let one = shown
        .iter()
        .find(|one| one.path == "/trials/max_days")
        .unwrap();
    assert_eq!(
        (one.value.to_string(), one.set_by),
        ("3".to_owned(), SetBy::Owner)
    );
}

#[test]
fn a_file_changes_what_it_names() {
    let home = Home::new();
    home.write(
        "limits.json",
        r#"{"day":{"max_tokens":5000,"max_cost_usd":2.5},"providers":{"πάροχος":{"max_tokens":7}},"trials":{"cooldown_hours":48}}"#,
    );
    let limits = Limits::read(home.path()).unwrap();
    assert_eq!(limits.day.max_tokens, Some(5000));
    assert_eq!(limits.of_provider("πάροχος").max_tokens, Some(7));
    assert_eq!(limits.of_provider("other"), Cap::default());
    assert_eq!(limits.trials.cooldown_hours, 48);
    assert_eq!(
        limits.trials.max_per_cluster,
        Trials::default().max_per_cluster
    );
}

/// Whoever writes a limit of tokens has said nothing about money. Only the word `null` lifts the limit of zero dollars.
#[test]
fn a_day_that_names_only_tokens_still_costs_nothing() {
    for (text, money) in [
        (r#"{"day":{"max_tokens":1000000}}"#, Some(0.0)),
        (r#"{"day":{}}"#, Some(0.0)),
        ("{}", Some(0.0)),
        (r#"{"trials":{"max_per_day":1}}"#, Some(0.0)),
        (r#"{"day":{"max_cost_usd":null}}"#, None),
        (r#"{"day":{"max_cost_usd":3}}"#, Some(3.0)),
    ] {
        let home = Home::new();
        home.write("limits.json", text);
        assert_eq!(
            Limits::read(home.path()).unwrap().day.max_cost_usd,
            money,
            "{text}"
        );
    }
}

/// The same for one provider: what it does not name is the limit of every provider.
#[test]
fn a_provider_that_names_only_tokens_keeps_the_money_limit_of_all_providers() {
    let home = Home::new();
    home.write(
        "limits.json",
        r#"{"provider_day":{"max_cost_usd":2,"max_tokens":9},
            "providers":{"a":{"max_tokens":7},"b":{},"c":{"max_cost_usd":null}}}"#,
    );
    let limits = Limits::read(home.path()).unwrap();
    let cap = |id| {
        let cap = limits.of_provider(id);
        (cap.max_tokens, cap.max_cost_usd)
    };
    assert_eq!(cap("a"), (Some(7), Some(2.0)));
    assert_eq!(cap("b"), (Some(9), Some(2.0)));
    assert_eq!(cap("c"), (Some(9), None));
    assert_eq!(cap("d"), (Some(9), Some(2.0)));
}

/// The list says of every limit who set it, also when what the owner wrote equals the default.
#[test]
fn every_limit_says_who_set_it() {
    let shown = |text: Option<&str>, path: &str| {
        let home = Home::new();
        if let Some(text) = text {
            home.write("limits.json", text);
        }
        let (_, shown) = Limits::read_shown(home.path()).unwrap();
        let found = shown.iter().find(|limit| limit.path == path).unwrap();
        (found.value.to_string(), found.set_by)
    };
    let zero = ("0.0".to_owned(), SetBy::Default);
    assert_eq!(shown(None, "/day/max_cost_usd"), zero);
    // Without a word of the owner a day costs nothing, so a turn and a month need no limit of their own.
    for path in ["/turn/max_cost_usd", "/month/max_cost_usd"] {
        assert_eq!(shown(None, path), ("null".to_owned(), SetBy::Default));
    }
    let tokens = Some(r#"{"day":{"max_tokens":5}}"#);
    assert_eq!(shown(tokens, "/day/max_cost_usd"), zero);
    for (text, path, value) in [
        (r#"{"day":{"max_tokens":5}}"#, "/day/max_tokens", "5"),
        (r#"{"day":{"max_cost_usd":0}}"#, "/day/max_cost_usd", "0.0"),
        (
            r#"{"day":{"max_cost_usd":null}}"#,
            "/day/max_cost_usd",
            "null",
        ),
        (
            r#"{"providers":{"a/b":{"max_tokens":7}}}"#,
            "/providers/a~1b/max_tokens",
            "7",
        ),
        (r#"{"turn":{"max_tokens":9}}"#, "/turn/max_tokens", "9"),
        (
            r#"{"month":{"max_cost_usd":30}}"#,
            "/month/max_cost_usd",
            "30.0",
        ),
        // What this provider does not name was written for all of them.
        (
            r#"{"provider_day":{"max_cost_usd":2},"providers":{"a":{}}}"#,
            "/providers/a/max_cost_usd",
            "2.0",
        ),
    ] {
        assert_eq!(
            shown(Some(text), path),
            (value.to_owned(), SetBy::Owner),
            "{text}"
        );
    }
    let trials = Some(r#"{"trials":{"max_per_day":2}}"#);
    assert_eq!(
        shown(trials, "/trials/cooldown_hours"),
        ("24".to_owned(), SetBy::Default)
    );
}

#[test]
fn the_owner_can_call_days_of_the_clock_wrong_and_sees_them_beside_the_limits() {
    let home = Home::new();
    home.write(
        "limits.json",
        br#"{"wrong_days":["2099-01-01","2099-01-02"]}"#,
    );
    let (limits, shown) = Limits::read_shown(home.path()).unwrap();
    assert_eq!(limits.wrong_days, ["2099-01-01", "2099-01-02"]);
    // Nothing else has changed: still nothing may cost money.
    assert_eq!(limits.day, Limits::default().day);
    let last = shown.last().unwrap();
    assert_eq!(
        (last.path.as_str(), last.set_by),
        ("/wrong_days", SetBy::Owner)
    );
}

#[test]
fn a_file_that_cannot_be_used_is_not_the_same_as_no_file() {
    let texts: [&[u8]; 24] = [
        b"",
        b"null",
        b"[]",
        br#"{"day":[5000,2.5]}"#,
        br#"{"day":null}"#,
        br#"{"trials":[9,0,99]}"#,
        br#"{"day":{"max_tokens":-1}}"#,
        br#"{"day":{"max_cost_usd":-0.5}}"#,
        br#"{"day":{"max_cost_usd":1e999}}"#,
        br#"{"provider_day":{"max_tokens":"5"}}"#,
        br#"{"turn":{"max_tokens":-1}}"#,
        br#"{"month":{"max_cost_usd":-1}}"#,
        br#"{"trials":{"max_per_cluster":-3}}"#,
        br#"{"Day":{"max_tokens":1}}"#,
        br#"{"day":{"max_tokens":1},"day":{}}"#,
        b"{\"day\":{}} \xff",
        br#"{"wrong_days":null}"#,
        br#"{"wrong_days":"2099-01-01"}"#,
        br#"{"wrong_days":["2099-1-1"]}"#,
        br#"{"wrong_days":["2099-02-30"]}"#,
        br#"{"wrong_days":[20990101]}"#,
        br#"{"wrong_days":[["2099-01-01"]]}"#,
        br#"{"wrong_days":["2099-01-01T00:00:00.000Z"]}"#,
        br#"{"wrong_days":[],"day":[5000,2.5]}"#,
    ];
    for text in texts {
        let home = Home::new();
        home.write("limits.json", text);
        let error = Limits::read(home.path()).unwrap_err();
        let shown = String::from_utf8_lossy(text);
        assert_eq!(error.code(), Code::SettingsInvalid, "{shown}");
    }
}

#[test]
fn a_file_that_others_can_change_or_a_link_does_not_count() {
    let home = Home::new();
    let path = home.write("limits.json", "{}");
    assert!(Limits::read(home.path()).is_ok());
    mode(&path, 0o622);
    assert_eq!(
        Limits::read(home.path()).unwrap_err().code(),
        Code::SettingsInvalid
    );
    std::fs::rename(&path, home.config("other.json")).unwrap();
    mode(&home.config("other.json"), 0o600);
    symlink(home.config("other.json"), &path).unwrap();
    assert_eq!(
        Limits::read(home.path()).unwrap_err().code(),
        Code::SettingsInvalid
    );
}
