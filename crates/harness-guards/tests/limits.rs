//! The limits of the owner: no file means the careful defaults, and a file that cannot be used stops everything.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::{Home, mode};
use harness_guards::Code;
use harness_guards::limits::{Cap, Limits, Trials};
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

#[test]
fn a_file_that_cannot_be_used_is_not_the_same_as_no_file() {
    let texts: [&[u8]; 14] = [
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
        br#"{"trials":{"max_per_cluster":-3}}"#,
        br#"{"Day":{"max_tokens":1}}"#,
        br#"{"day":{"max_tokens":1},"day":{}}"#,
        b"{\"day\":{}} \xff",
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
