//! Which cases the ledger knows (plan §10.5): what went wrong in real work twice, and what a person has taught. The names in here were made by
//! `python/harness_evolve/observe/cases.py` out of the same events.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::books::Books;
use common::cases::{WRONG_TOOL, event, facts, failed_twice, keep, taught};
use harness_ledger::Ledger;
use harness_ledger::evolution::cases::{exemption_on, is_taught_on};
use harness_ledger::evolution::economics;
use harness_ledger::telemetry::EventKind;
use serde_json::{Value, json};

const RULE: &str = "rule.greek";

fn exemption(ledger: &Ledger, case: &str) -> Option<&'static str> {
    ledger
        .read(|connection| exemption_on(connection, case, RULE))
        .unwrap()
}

/// Two tasks that have failed with these facts.
fn fail(ledger: &Ledger, cause: &str, more: &Value) {
    for seq in [1, 2] {
        let mut facts = facts(seq, &format!("request {seq}"));
        for (name, value) in more.as_object().unwrap() {
            facts[name] = value.clone();
        }
        let talk = format!("talk {seq}");
        keep(
            ledger,
            &event(EventKind::TaskFail, Some(cause), &talk, facts),
        );
    }
}

#[test]
fn a_case_has_the_name_that_the_engine_gives_it() {
    let (_home, ledger) = common::fresh();
    assert_eq!(exemption(&ledger, WRONG_TOOL), None);
    failed_twice(&ledger);
    assert_eq!(exemption(&ledger, WRONG_TOOL), Some("correctness"));
    let upper = WRONG_TOOL.to_uppercase();
    assert_eq!(exemption(&ledger, &upper), Some("correctness"));
    let (_home, ledger) = common::fresh();
    let words = json!({"at": "read\"\\é\n\u{7f}", "project_type": "python", "language": "el"});
    fail(&ledger, "wrong_tool", &words);
    let case = "case-c8261d84a4a9773857655f37efc69b7e";
    assert_eq!(exemption(&ledger, case), Some("correctness"));
    assert_eq!(exemption(&ledger, WRONG_TOOL), None);
}

#[test]
fn what_no_event_says_is_no_case() {
    let (_home, ledger) = common::fresh();
    let same = |seq: i64, talk: &str, request: &str| {
        let failed = event(
            EventKind::TaskFail,
            Some("wrong_tool"),
            talk,
            facts(seq, request),
        );
        keep(&ledger, &failed);
    };
    // One person who asks for the same thing again and again, and one talk in which everything goes wrong, are one trouble each.
    same(1, "a", "first");
    assert_eq!(exemption(&ledger, WRONG_TOOL), None);
    same(2, "a", "second");
    assert_eq!(exemption(&ledger, WRONG_TOOL), None);
    // The first task has a last run that ended well.
    keep(
        &ledger,
        &event(EventKind::TaskDone, None, "a", {
            let mut done = facts(9, "first");
            done["task_id"] = json!("run-seen-1");
            done
        }),
    );
    // Work of a trial, and events that do not read, say nothing.
    let mut of_a_trial = event(
        EventKind::TaskFail,
        Some("wrong_tool"),
        "b",
        facts(3, "third"),
    );
    of_a_trial.origin_id = "evolve_trial".into();
    keep(&ledger, &of_a_trial);
    let mut other = facts(4, "fourth");
    other["form"] = json!(2);
    keep(
        &ledger,
        &event(EventKind::TaskFail, Some("wrong_tool"), "c", other),
    );
    let mut wrong = facts(5, "fifth");
    wrong["seq"] = json!("πέντε");
    keep(
        &ledger,
        &event(EventKind::TaskFail, Some("wrong_tool"), "d", wrong),
    );
    assert_eq!(exemption(&ledger, WRONG_TOOL), None);
    same(6, "e", "sixth");
    assert_eq!(exemption(&ledger, WRONG_TOOL), Some("correctness"));
}

#[test]
fn a_model_that_runs_into_a_limit_has_only_worked_for_nothing() {
    let words = json!({"at": "read\"\\é\n\u{7f}", "project_type": "python", "language": "el"});
    for (cause, case) in [
        ("model_limit", "case-f4230ffe7ba6fb335cb0b3e5d302d871"),
        // An ability that is not there is no wrong result, and a cause that nobody knows can be cured by nobody.
        ("capability_gap", "case-d8d80e6b56a60188d681ea9d05db855f"),
        ("unknown", "case-f1c8f48b9b26f6e39a844fc34ccd862b"),
    ] {
        let (_home, ledger) = common::fresh();
        fail(&ledger, cause, &words);
        assert_eq!(exemption(&ledger, case), None, "{cause}");
    }
}

#[test]
fn a_task_that_lost_something_when_its_talk_was_made_shorter_went_wrong() {
    let (_home, ledger) = common::fresh();
    let case = "case-f0f4f7ea9be6b83a97d511253b54cf94";
    for (number, talk) in [(10, "a"), (20, "b")] {
        for (seq, compactions, ended) in [(1, 1, "2026-12-01"), (2, 0, "2026-12-02")] {
            let mut facts = facts(number + seq, &format!("request {number} {seq}"));
            facts["compactions"] = json!(compactions);
            facts["ended_utc"] = json!(format!("{ended}T00:00:00.000Z"));
            facts["project_type"] = json!("python");
            // The person says it in the second task, and what was lost was lost in the first one. The other one would be another case.
            facts["language"] = json!(if seq == 1 { "el" } else { "en" });
            keep(&ledger, &event(EventKind::TaskDone, None, talk, facts));
        }
        assert_eq!(exemption(&ledger, case), None);
        let said = event(
            EventKind::UserCorrection,
            Some("proposed"),
            talk,
            json!({"way": "correction"}),
        );
        keep(&ledger, &said);
    }
    assert_eq!(exemption(&ledger, case), Some("correctness"));
}

#[test]
fn a_lesson_is_known_when_a_person_has_taught_it_for_this_part() {
    let (_home, ledger) = common::fresh();
    let knows = |case: &str, part: &str| {
        let asked = ledger.read(|connection| is_taught_on(connection, case, part));
        asked.unwrap()
    };
    let case = "lesson-0123456789abcdef-d743b0076764";
    assert!(!knows(case, RULE));
    // A hard task has written a skill. No person has said anything.
    let mut tried = event(
        EventKind::Retry,
        Some("proposed"),
        "a talk",
        json!({"way": "experience", "test_id": "lesson-0123456789abcdef"}),
    );
    tried.artifact_versions = json!({RULE: "0.0.1"});
    tried.project_id = Some("shop".into());
    keep(&ledger, &tried);
    assert!(!knows(case, RULE));
    assert_eq!(taught(&ledger, RULE), case);
    assert!(knows(case, RULE) && knows(&case.to_uppercase(), "RULE.greek"));
    assert_eq!(exemption(&ledger, case), Some("correctness"));
    for (case, part) in [
        (case, "rule.other"),
        ("lesson-0123456789abcdef", RULE),
        ("lesson-0123456789abcdef-anything", RULE),
        ("lesson-ffffffffffffffff-d743b0076764", RULE),
        ("lesson-anything", "rule.anything"),
    ] {
        assert!(!knows(case, part), "{case} {part}");
    }
}

#[test]
fn a_lesson_has_one_case_in_each_project_and_nobody_can_make_more_of_it() {
    let (_home, ledger) = common::fresh();
    let knows = |place: &str| {
        let case = format!("lesson-0123456789abcdef-{place}");
        let asked = ledger.read(|connection| is_taught_on(connection, &case, RULE));
        asked.unwrap()
    };
    taught(&ledger, RULE);
    let of_the_shop = "d743b0076764";
    assert!(knows(of_the_shop));
    // A case has three trials. Another ending would be another case with three more, and so on without an end.
    for place in [
        "abcdef012345",
        "000000000000",
        "ffffffffffff",
        "b31a8230839a",
    ] {
        assert!(!knows(place), "{place}");
    }
    let of_the_other = "e5e683150cb3";
    assert!(!knows(of_the_other));
    let mut lesson = event(
        EventKind::UserCorrection,
        Some("proposed"),
        "another talk",
        json!({"way": "correction", "test_id": "lesson-0123456789abcdef"}),
    );
    lesson.artifact_versions = json!({RULE: "0.0.1"});
    keep(&ledger, &lesson);
    assert!(!knows(of_the_other), "nobody knows where that was");
    lesson.project_id = Some("bakery".into());
    keep(&ledger, &lesson);
    assert!(knows(of_the_other) && knows(of_the_shop));
}

#[test]
fn a_change_need_not_pay_only_when_its_case_is_known() {
    let books = Books::new();
    let kept = |id: &str, artifact: &str, case: &str, claim: Option<&str>| {
        books.0.propose_for(id, artifact, case, |new| {
            new.economics.exempt_reason = claim.map(str::to_owned);
        });
        let told = economics::get(&books.0.ledger, id).unwrap().unwrap();
        told.exempt_reason
    };
    // The engine says it, and nothing that has happened says it.
    assert_eq!(kept("cand-1", "rule.a", WRONG_TOOL, Some("safety")), None);
    failed_twice(&books.0.ledger);
    let known = Some("correctness".to_owned());
    assert_eq!(kept("cand-2", "rule.b", WRONG_TOOL, Some("safety")), known);
    assert_eq!(kept("cand-3", "rule.c", WRONG_TOOL, None), known);
    assert_eq!(
        kept("cand-4", "rule.d", "case-other", Some("correctness")),
        None
    );
}
