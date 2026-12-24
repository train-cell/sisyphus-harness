//! A run below another one (plan §8.3, decision D32): it may do nothing that the run above it may not, no two that work at once may change
//! the same place, and none of them outlives the run above.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::*;
use common::{contract, fresh, seed_session};
use harness_ledger::runs::{self, CancelRun, RunRecord, SubmitRun};
use harness_ledger::{Ledger, LedgerError, sessions};
use harness_protocol::contracts_generated::run_generated::{
    RunMode, RunState, Surface, TaskContract,
};
use proptest::prelude::*;
use serde_json::{Value, json};

const LEAD: &str = "run-lead";

/// A contract with the given members in place of the usual ones.
fn with(run: &str, change: &Value) -> TaskContract {
    let mut value =
        serde_json::to_value(contract(run, SESSION, "work", &[("tests", true)])).unwrap();
    value["mode"] = json!("accept_edits");
    value["tool_classes"] = json!(["read", "edit", "write", "shell"]);
    value["privacy"] = json!({"local_only": false, "allowed_providers": ["here", "there"]});
    value["acceptance_checks"] = json!([{"check_id": "person", "kind": "person", "description": "a check",
                                         "target": "Is it right?", "required": false}]);
    for (name, member) in change.as_object().unwrap() {
        value[name] = member.clone();
    }
    serde_json::from_value(value).unwrap()
}

fn begin(
    ledger: &Ledger,
    contract: TaskContract,
    above: Option<&str>,
) -> Result<RunRecord, LedgerError> {
    let request = SubmitRun {
        key: key(&format!("submit-{}", contract.run_id.0)),
        contract,
        parent_run_id: above.map(str::to_owned),
    };
    runs::submit(ledger, request).map(|answer| answer.value)
}

fn lead(change: &Value) -> (common::Home, Ledger) {
    let (home, ledger) = fresh();
    seed_session(&home, SESSION);
    begin(&ledger, with(LEAD, change), None).unwrap();
    (home, ledger)
}

fn usual_session() -> sessions::NewSession {
    sessions::NewSession {
        session_id: None,
        surface: Surface::Tui,
        mode: RunMode::Ask,
        model_profile: "profile-one".into(),
        project_id: Some("project-one".into()),
        repo_root: None,
        worktree_path: None,
        git_branch: None,
    }
}

/// A helper that may change these places.
fn helper(ledger: &Ledger, run: &str, places: &[&str]) -> Result<RunRecord, LedgerError> {
    begin(
        ledger,
        with(run, &json!({"editable_scope": places})),
        Some(LEAD),
    )
}

fn cancel(ledger: &Ledger, run: &str) -> RunRecord {
    let request = CancelRun {
        key: key(&format!("cancel-{run}")),
        run_id: run.into(),
        reason: "user_cancelled".into(),
        note: None,
    };
    runs::cancel(ledger, &request).unwrap().value
}

fn state(ledger: &Ledger, run: &str) -> (RunState, Option<String>) {
    let record = runs::get(ledger, run).unwrap();
    (record.state, record.state_reason)
}

#[test]
fn a_run_below_another_one_gets_no_right_that_the_other_one_lacks() {
    let (_home, ledger) = lead(&json!({
        "mode": "ask",
        "editable_scope": ["src", "docs/a.md"],
        "tool_classes": ["read", "edit"],
        "privacy": {"local_only": true, "allowed_providers": ["here"]},
        "deadline_utc": "2026-12-24T10:00:00Z",
    }));
    let own = json!({
        "mode": "ask", "editable_scope": ["src/one"], "tool_classes": ["read"],
        "privacy": {"local_only": true, "allowed_providers": ["here"]},
        "deadline_utc": "2026-12-24T09:00:00Z",
    });
    let wider = [
        ("/mode", "mode", json!("accept_edits")),
        ("/mode", "mode", json!("worktree")),
        ("/mode", "mode", json!("sandbox_eval")),
        ("/editable_scope", "editable_scope", json!(["."])),
        (
            "/editable_scope",
            "editable_scope",
            json!(["src/one", "docs"]),
        ),
        ("/editable_scope", "editable_scope", json!(["srcs"])),
        ("/tool_classes", "tool_classes", json!(["read", "shell"])),
        (
            "/privacy/local_only",
            "privacy",
            json!({"local_only": false, "allowed_providers": ["here"]}),
        ),
        (
            "/privacy/allowed_providers",
            "privacy",
            json!({"local_only": true, "allowed_providers": ["here", "there"]}),
        ),
        (
            "/deadline_utc",
            "deadline_utc",
            json!("2026-12-24T10:00:01Z"),
        ),
    ];
    for (number, (path, name, member)) in wider.into_iter().enumerate() {
        let mut change = own.clone();
        change[name] = member.clone();
        let run = format!("run-wider-{number}");
        let error = begin(&ledger, with(&run, &change), Some(LEAD)).unwrap_err();
        assert!(
            matches!(&error, LedgerError::ContractRule { path: found, .. } if found == path),
            "{member}: {error}"
        );
        assert_eq!(error.code(), "ERR_CONTRACT_RULE");
        assert!(
            runs::get(&ledger, &run).is_err(),
            "nothing was made for {member}"
        );
    }
    begin(&ledger, with("run-own", &own), Some(LEAD)).unwrap();
    let plan = json!({"mode": "plan", "editable_scope": [], "tool_classes": [],
                      "privacy": {"local_only": true, "allowed_providers": []}, "deadline_utc": "2026-12-24T10:00:00Z"});
    begin(&ledger, with("run-plan", &plan), Some(LEAD)).unwrap();
}

/// Without a deadline it could go on when the run above has none left.
#[test]
fn a_run_below_one_with_a_deadline_has_one_too() {
    let (_home, ledger) = lead(&json!({"deadline_utc": "2026-12-24T10:00:00Z"}));
    let error = helper(&ledger, "run-a", &["a"]).unwrap_err();
    assert!(error.to_string().starts_with("/deadline_utc"), "{error}");
}

#[test]
fn a_run_below_another_one_belongs_to_the_same_project() {
    let (_home, ledger) = lead(&json!({}));
    let session = sessions::NewSession {
        session_id: Some("sess-other".into()),
        project_id: Some("project-other".into()),
        ..usual_session()
    };
    sessions::create(&ledger, &session).unwrap();
    let mut other = serde_json::to_value(with("run-other", &json!({}))).unwrap();
    other["session_id"] = json!("sess-other");
    other["project"]["project_id"] = json!("project-other");
    let error = begin(&ledger, serde_json::from_value(other).unwrap(), Some(LEAD)).unwrap_err();
    assert!(error.to_string().starts_with("/project"), "{error}");
}

#[test]
fn two_helpers_at_once_never_may_change_the_same_place() {
    let (_home, ledger) = lead(&json!({}));
    helper(&ledger, "run-a", &["src/one", "Αρχεία/Καφές.md"]).unwrap();
    let same = [
        "src/one",
        "src/one/deep/file.ts",
        "src",
        ".",
        "SRC/One",
        // The same letters, written with marks of their own.
        "Αρχεία/Καφε\u{301}ς.md",
        "ΑΡΧΕΊΑ/ΚΑΦΈΣ.MD",
        "αρχεία",
    ];
    for (number, place) in same.into_iter().enumerate() {
        let error = helper(&ledger, &format!("run-same-{number}"), &["free", place]).unwrap_err();
        assert_eq!(
            (error.code(), error.rpc_code()),
            ("ERR_WRITE_TAKEN", -32002),
            "{place}"
        );
        assert!(error.to_string().contains("run-a"), "{error}");
    }
    // Names that only begin alike are other places.
    helper(
        &ledger,
        "run-b",
        &["src/one-more", "src/on", "Αρχεία/Καφές.md.bak"],
    )
    .unwrap();
    // Whoever changes nothing takes no place.
    let reader = json!({"mode": "plan", "editable_scope": []});
    begin(&ledger, with("run-reader", &reader), Some(LEAD)).unwrap();
}

#[test]
fn a_place_is_free_again_when_its_helper_has_ended() {
    let (_home, ledger) = lead(&json!({}));
    helper(&ledger, "run-a", &["src"]).unwrap();
    assert_eq!(
        helper(&ledger, "run-b", &["src/x"]).unwrap_err().code(),
        "ERR_WRITE_TAKEN"
    );
    cancel(&ledger, "run-a");
    helper(&ledger, "run-b", &["src/x"]).unwrap();
}

/// The helper that takes over from one that failed stands below it, so it holds the same places, and the next one hears about it.
#[test]
fn the_places_of_a_helper_below_a_helper_count_too() {
    let (_home, ledger) = lead(&json!({}));
    helper(&ledger, "run-a", &["src"]).unwrap();
    let below = with("run-a2", &json!({"editable_scope": ["src/one"]}));
    begin(&ledger, below, Some("run-a")).unwrap();
    assert_eq!(
        helper(&ledger, "run-b", &["src/one"]).unwrap_err().code(),
        "ERR_WRITE_TAKEN"
    );
    // Two tasks that a person has begun have nothing to do with each other.
    begin(
        &ledger,
        with("run-else", &json!({"editable_scope": ["src"]})),
        None,
    )
    .unwrap();
}

#[test]
fn a_repeated_submit_of_a_helper_is_no_second_one() {
    let (_home, ledger) = lead(&json!({}));
    let first = helper(&ledger, "run-a", &["src"]).unwrap();
    assert_eq!(helper(&ledger, "run-a", &["src"]).unwrap(), first);
}

#[test]
fn the_end_of_a_run_is_the_end_of_every_run_below_it() {
    let (_home, ledger) = lead(&json!({}));
    helper(&ledger, "run-a", &["a"]).unwrap();
    begin(
        &ledger,
        with("run-a2", &json!({"editable_scope": ["a/b"]})),
        Some("run-a"),
    )
    .unwrap();
    helper(&ledger, "run-b", &["b"]).unwrap();
    helper(&ledger, "run-done", &["c"]).unwrap();
    cancel(&ledger, "run-done");
    let before = runs::get(&ledger, "run-done").unwrap();
    cancel(&ledger, LEAD);
    for run in ["run-a", "run-a2", "run-b"] {
        assert_eq!(
            state(&ledger, run),
            (RunState::Cancelled, Some("above_ended".into())),
            "{run}"
        );
        assert!(runs::receipt(&ledger, run).unwrap().is_some());
        let events = runs::feed(&ledger, run, 0, 100).unwrap().events;
        assert_eq!(
            events.last().unwrap().payload["terminal_state"],
            json!("cancelled")
        );
    }
    assert_eq!(
        runs::get(&ledger, "run-done").unwrap(),
        before,
        "its own end stays"
    );
    let mut below = runs::below(&ledger, LEAD).unwrap();
    below.sort();
    assert_eq!(below, ["run-a", "run-a2", "run-b", "run-done"]);
}

#[test]
fn nothing_begins_below_a_task_that_somebody_has_cancelled() {
    let (_home, ledger) = lead(&json!({}));
    helper(&ledger, "run-a", &["a"]).unwrap();
    cancel(&ledger, LEAD);
    for above in [LEAD, "run-a"] {
        let late = with("run-late", &json!({"editable_scope": ["a"]}));
        let error = begin(&ledger, late, Some(above)).unwrap_err();
        assert_eq!(error.code(), "ERR_INVALID_TRANSITION", "{above}: {error}");
    }
}

/// Whoever goes on with the last conversation means their own, and not one that a helper of it has had since.
#[test]
fn the_talk_of_a_helper_is_no_conversation_of_the_person() {
    let (_home, ledger) = lead(&json!({}));
    let own = sessions::create(&ledger, &usual_session()).unwrap();
    let before = sessions::list(&ledger, Some("project-one"), 50).unwrap();
    assert_eq!(before.len(), 2);
    let mut talk = with("run-a", &json!({"editable_scope": ["a"]}));
    talk.session_id = serde_json::from_value(json!(own.session_id)).unwrap();
    begin(&ledger, talk, Some(LEAD)).unwrap();
    // The run that goes on for this one works in the same conversation, and that is no other one.
    let next = with("run-next", &json!({"editable_scope": ["b"]}));
    begin(&ledger, next, Some(LEAD)).unwrap();
    for project in [Some("project-one"), None] {
        let listed = sessions::list(&ledger, project, 50).unwrap();
        let names: Vec<&str> = listed.iter().map(|one| one.session_id.as_str()).collect();
        assert_eq!(names, [SESSION]);
    }
    assert_eq!(
        sessions::get(&ledger, &own.session_id).unwrap().session_id,
        own.session_id
    );
}

fn place() -> impl Strategy<Value = String> {
    let name = prop::sample::select(vec!["a", "A", "b", "é", "e\u{301}", "ς", "Σ", "σ"]);
    prop::collection::vec(name, 1..4).prop_map(|names| names.join("/"))
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    /// Whatever ten helpers ask for: of those that got a yes, no two may change one place, by a comparison that is written differently.
    #[test]
    fn those_that_work_at_once_never_share_a_place(wanted in prop::collection::vec(prop::collection::hash_set(place(), 1..3), 2..10)) {
        let (_home, ledger) = lead(&json!({}));
        let mut given: Vec<Vec<String>> = Vec::new();
        for (number, places) in wanted.into_iter().enumerate() {
            let places: Vec<String> = places.into_iter().collect();
            let texts: Vec<&str> = places.iter().map(String::as_str).collect();
            let answer = helper(&ledger, &format!("run-{number}"), &texts);
            let plain = |text: &str| -> Vec<String> {
                let one = |name: &str| match name {
                    "A" | "a" => "a",
                    "é" | "e\u{301}" => "é",
                    "ς" | "Σ" | "σ" => "σ",
                    other => other,
                }.to_owned();
                text.split('/').map(one).collect()
            };
            let meets = given.iter().flatten().any(|taken| texts.iter().any(|text| {
                let (one, other) = (plain(taken), plain(text));
                one.iter().zip(&other).all(|(a, b)| a == b)
            }));
            prop_assert_eq!(answer.is_err(), meets, "{:?} beside {:?}", places, given);
            if answer.is_ok() {
                given.push(places);
            }
        }
    }
}
