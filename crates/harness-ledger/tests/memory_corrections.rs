//! Plan §9.1: what a correction ends, and from when, also when it is planned, corrected itself or not the only one.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::notes::{confirmed, find, ids, note, put};
use common::{START_MS, fresh, fresh_clocked};
use harness_ledger::Ledger;
use harness_ledger::memory::{self, By, NoteDraft};

const DAY: i64 = 24 * 60 * 60 * 1000;
/// Before the clock of the tests, which begins on this day at 18:00.
const TODAY: &str = "2026-12-23T11:00:00.000Z";
const TOMORROW: &str = "2026-12-24T11:00:00.000Z";
const LATER: &str = "2026-12-25T11:00:00.000Z";

fn seen(ledger: &Ledger) -> Vec<String> {
    let hits = find(ledger, "θύρα", true);
    let mut found: Vec<String> = ids(&hits).iter().map(ToString::to_string).collect();
    found.sort();
    found
}

fn end_of(ledger: &Ledger, id: &str) -> Option<String> {
    memory::get(ledger, id).unwrap().valid_to
}

fn named(names: &[&str]) -> Vec<String> {
    names.iter().map(|name| format!("note-{name}")).collect()
}

/// A claim that corrects others from a moment on.
fn claim(name: &str, from: &str, corrects: &[&str]) -> NoteDraft {
    NoteDraft {
        valid_from: from.into(),
        replaces: named(corrects),
        ..note(&format!("20_semantic/{name}.md"), "Θύρα", name)
    }
}

fn first(name: &str) -> NoteDraft {
    claim(name, "2026-12-23T10:00:00.000Z", &[])
}

/// A note of the day that was made from others.
fn made(name: &str, sources: &[&str]) -> NoteDraft {
    NoteDraft {
        derived_from: named(sources),
        ..note(&format!("10_episodic/{name}.md"), "Θύρα", name)
    }
}

#[test]
fn a_planned_correction_of_a_correction_does_not_bring_the_first_claim_back() {
    let (_home, ledger, clock) = fresh_clocked();
    confirmed(&ledger, &first("a"));
    put(&ledger, &made("log", &["a"]));
    confirmed(&ledger, &claim("b", TODAY, &["a"]));
    assert_eq!(seen(&ledger), ["note-b"]);
    confirmed(&ledger, &claim("c", LATER, &["b"]));
    assert_eq!(seen(&ledger), ["note-b"], "c is not in force yet");
    assert_eq!(end_of(&ledger, "note-a").as_deref(), Some(TODAY));
    assert_eq!(end_of(&ledger, "note-log").as_deref(), Some(TODAY));
    assert_eq!(end_of(&ledger, "note-b").as_deref(), Some(LATER));
    clock.set(START_MS + 2 * DAY);
    assert_eq!(seen(&ledger), ["note-c"]);
}

#[test]
fn a_correction_of_a_planned_correction_counts_from_its_own_start() {
    let (_home, ledger) = fresh();
    confirmed(&ledger, &first("a"));
    confirmed(&ledger, &claim("b", LATER, &["a"]));
    assert_eq!(seen(&ledger), ["note-a"]);
    confirmed(&ledger, &claim("c", TODAY, &["b"]));
    assert_eq!(seen(&ledger), ["note-c"]);
    assert_eq!(end_of(&ledger, "note-a").as_deref(), Some(TODAY));
}

#[test]
fn of_two_corrections_that_do_not_know_each_other_the_earlier_one_ends_the_claim() {
    let (_home, ledger) = fresh();
    confirmed(&ledger, &first("a"));
    put(&ledger, &made("log", &["a"]));
    confirmed(&ledger, &claim("b", TODAY, &["a"]));
    confirmed(&ledger, &claim("c", LATER, &["a"]));
    assert_eq!(seen(&ledger), ["note-b"]);
    let ended = memory::get(&ledger, "note-a").unwrap();
    assert_eq!(ended.valid_to.as_deref(), Some(TODAY));
    assert_eq!(ended.replaced_by.as_deref(), Some("note-b"));
    assert_eq!(end_of(&ledger, "note-log").as_deref(), Some(TODAY));
}

#[test]
fn a_claim_that_is_reached_in_two_ways_ends_with_the_first_of_them() {
    let (_home, ledger) = fresh();
    confirmed(&ledger, &first("a"));
    for both in [["today", "tomorrow"], ["tomorrow", "today"]] {
        confirmed(&ledger, &claim("today", TODAY, &["a"]));
        confirmed(&ledger, &claim("tomorrow", TOMORROW, &["a"]));
        confirmed(&ledger, &claim("last", LATER, &both));
        assert_eq!(seen(&ledger), ["note-today"], "{both:?}");
        assert_eq!(end_of(&ledger, "note-a").as_deref(), Some(TODAY));
    }
}

#[test]
fn what_was_made_from_a_wrong_claim_does_not_come_back_with_its_own_planned_correction() {
    let (_home, ledger) = fresh();
    confirmed(&ledger, &first("a"));
    put(&ledger, &made("plan", &["a"]));
    put(&ledger, &made("step", &["plan"]));
    confirmed(&ledger, &claim("b", TODAY, &["a"]));
    assert_eq!(seen(&ledger), ["note-b"]);
    confirmed(&ledger, &claim("c", LATER, &["plan"]));
    assert_eq!(seen(&ledger), ["note-b"]);
    assert_eq!(end_of(&ledger, "note-plan").as_deref(), Some(TODAY));
    assert_eq!(end_of(&ledger, "note-step").as_deref(), Some(TODAY));
}

#[test]
fn a_claim_that_ended_by_itself_is_not_made_longer_by_a_planned_correction() {
    let (_home, ledger) = fresh();
    let over = NoteDraft {
        valid_to: Some("2026-12-23T12:00:00.000Z".into()),
        expired_reason: Some("ήταν για μια μέρα".into()),
        ..first("a")
    };
    confirmed(&ledger, &over);
    assert!(seen(&ledger).is_empty());
    confirmed(&ledger, &claim("b", LATER, &["a"]));
    assert!(seen(&ledger).is_empty());
    let ended = memory::get(&ledger, "note-a").unwrap();
    assert_eq!(ended.valid_to, over.valid_to);
    assert_eq!(ended.expired_reason, over.expired_reason);
    assert_eq!(ended.replaced_by, None);
}

/// Says yes as the person, and returns the claims that the answer names as still in force.
fn yes(ledger: &Ledger, draft: &NoteDraft) -> Vec<String> {
    let waiting = put(ledger, draft);
    ledger
        .write(|tx| {
            let claim = &waiting.content_sha256;
            let note = memory::approve_in(ledger, tx, &waiting.note_id, claim, By::Owner)?;
            memory::still_in_force(ledger, tx, &note)
        })
        .unwrap()
}

#[test]
fn a_yes_names_the_confirmed_claim_that_it_does_not_end() {
    let (_home, ledger) = fresh();
    let none: [&str; 0] = [];
    assert_eq!(yes(&ledger, &first("a")), none);
    // Nobody said yes to b, so a stays when b is corrected.
    put(&ledger, &claim("b", TODAY, &["a"]));
    assert_eq!(yes(&ledger, &claim("c", TODAY, &["b"])), ["note-a"]);
    assert_eq!(seen(&ledger), ["note-a", "note-c"]);
    // It is also found behind more than one claim that has no yes, and in a circle.
    put(&ledger, &claim("d", TODAY, &["b", "d2"]));
    put(&ledger, &claim("d2", TODAY, &["d"]));
    assert_eq!(yes(&ledger, &claim("e", TODAY, &["d"])), ["note-a"]);
    // A correction that names it ends it, and then nothing is left to say.
    assert_eq!(yes(&ledger, &claim("f", TODAY, &["d", "a"])), none);
    assert_eq!(seen(&ledger), ["note-c", "note-e", "note-f"]);
}

#[test]
fn a_yes_names_only_what_stands_beside_the_new_claim() {
    let (_home, ledger) = fresh();
    let ends = |name: &str, at: &str| NoteDraft {
        valid_to: Some(at.into()),
        ..first(name)
    };
    for draft in [ends("over", TODAY), ends("soon", TOMORROW), first("no")] {
        confirmed(&ledger, &draft);
    }
    let no = memory::get(&ledger, "note-no").unwrap();
    memory::reject(&ledger, "note-no", &no.content_sha256, "όχι", By::Owner).unwrap();
    let foreign = NoteDraft {
        project_id: "project-two".into(),
        ..first("foreign")
    };
    confirmed(&ledger, &foreign);
    put(&ledger, &first("waits"));
    let all = ["over", "soon", "no", "foreign", "waits", "gone"];
    put(&ledger, &claim("b", TODAY, &all));
    assert_eq!(yes(&ledger, &claim("now", TODAY, &["b"])), ["note-soon"]);
    let none: [&str; 0] = [];
    assert_eq!(yes(&ledger, &claim("later", LATER, &["b"])), none);
}
