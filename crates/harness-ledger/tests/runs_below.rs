//! A run below another one (plan §8.3, decision D32): it may do nothing that the run above it may not, no two that work at once may change
//! the same place, and none of them outlives the run above.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::*;
use common::{contract, fresh, receipt, seed_session};
use harness_ledger::runs::{
    self, CancelRun, FinishRun, Folder, RunRecord, SubmitRun, TransitionRun, Worker, Workplace,
};
use harness_ledger::{Ledger, LedgerError, effects, sessions};
use harness_protocol::contracts_generated::run_generated::{
    EffectState, ResultReceipt, RunMode, RunState, Surface, TaskContract,
};
use harness_protocol::decode::decode;
use proptest::prelude::*;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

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

fn go(ledger: &Ledger, run: &str, states: &[RunState]) {
    for to in states {
        let request = TransitionRun {
            run_id: run.into(),
            lease_epoch: 0,
            to: *to,
            reason: None,
        };
        runs::transition(ledger, &request).unwrap();
    }
}

/// The worker of the run ends it.
fn end(ledger: &Ledger, run: &str, terminal: &str) -> Result<RunRecord, LedgerError> {
    let reason = (terminal != "succeeded").then_some("model_unavailable");
    let value = receipt(run, terminal, reason, &[("tests", "passed")]);
    let request = FinishRun {
        key: key(&format!("end-{run}")),
        lease_epoch: 0,
        receipt: decode::<ResultReceipt>(&value).unwrap(),
    };
    runs::finish(ledger, &request).map(|answer| answer.value)
}

/// A run below any other one, that may change these places.
fn below(
    ledger: &Ledger,
    run: &str,
    places: &[&str],
    above: &str,
) -> Result<RunRecord, LedgerError> {
    let contract = with(run, &json!({"editable_scope": places}));
    begin(ledger, contract, Some(above))
}

fn dispatched(ledger: &Ledger, run: &str) -> String {
    let effect = effects::NewEffect {
        kind: "file_write".into(),
        target: "a/x".into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    };
    let effect = effects::prepare(ledger, run, 0, &effect).unwrap();
    effects::dispatch(ledger, &effect.effect_id, 0).unwrap();
    effect.effect_id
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
    // It says the same as for a run that nobody has: whoever works for one project does not hear of the runs of another one.
    let other: TaskContract = serde_json::from_value(other).unwrap();
    let said = |above: &str| {
        let error = begin(&ledger, other.clone(), Some(above)).unwrap_err();
        (error.code(), error.to_string().replace(above, "RUN"))
    };
    assert_eq!(said(LEAD).0, "ERR_NOT_FOUND");
    assert_eq!(said(LEAD), said("run-nobody"));
}

/// The kernel counts tokens and money for all runs of a task together. Turns and time are counted by each run for itself.
#[test]
fn a_run_below_another_one_has_no_more_turns_and_time() {
    let (_home, ledger) = lead(&json!({"caps": {"max_turns": 2, "max_wall_ms": 60_000}}));
    let wider = [
        (
            json!({"max_turns": 3, "max_wall_ms": 60_000}),
            "/caps/max_turns",
        ),
        (json!({"max_wall_ms": 60_000}), "/caps/max_turns"),
        (
            json!({"max_turns": 2, "max_wall_ms": 60_001}),
            "/caps/max_wall_ms",
        ),
        (json!({"max_turns": 2}), "/caps/max_wall_ms"),
    ];
    for (caps, path) in wider {
        let error = begin(&ledger, with("run-a", &json!({"caps": caps})), Some(LEAD)).unwrap_err();
        assert!(error.to_string().starts_with(path), "{caps}: {error}");
    }
    let own = with(
        "run-a",
        &json!({"caps": {"max_turns": 2, "max_wall_ms": 1000}}),
    );
    begin(&ledger, own, Some(LEAD)).unwrap();
}

/// In `sandbox_eval` nobody is asked: whatever another mode asks about is refused. So a `plan` below it could do more.
#[test]
fn nothing_but_an_evaluation_begins_below_an_evaluation() {
    let (_home, ledger) = lead(&json!({"mode": "sandbox_eval"}));
    for mode in ["plan", "ask", "worktree", "accept_edits"] {
        let error = begin(&ledger, with("run-a", &json!({"mode": mode})), Some(LEAD)).unwrap_err();
        assert!(error.to_string().starts_with("/mode"), "{mode}: {error}");
    }
    let reader = with(
        "run-a",
        &json!({"mode": "sandbox_eval", "editable_scope": []}),
    );
    begin(&ledger, reader, Some(LEAD)).unwrap();
}

fn rooted(run: &str, root: &str, places: &[&str]) -> TaskContract {
    let project = json!({"project_id": "project-one", "root": root, "display_name": "Project one"});
    with(run, &json!({"project": project, "editable_scope": places}))
}

/// Places are compared by their names in the project. In another folder the same name is another place.
#[test]
fn a_run_below_another_one_works_in_its_folder() {
    let (_home, ledger) = lead(&json!({"editable_scope": ["src"]}));
    for root in ["/Users/example/project/src", "/Users/example/other"] {
        let error = begin(&ledger, rooted("run-a", root, &["src"]), Some(LEAD)).unwrap_err();
        assert!(error.to_string().starts_with("/project/root"), "{error}");
    }
}

fn folder(path: &str, inode: &str) -> Folder {
    Folder {
        path: path.into(),
        device: "1".into(),
        inode: inode.into(),
    }
}

fn begin_in(
    ledger: &Ledger,
    contract: TaskContract,
    above: Option<&str>,
    folder: &Folder,
    is_copy_of_above: bool,
) -> Result<RunRecord, LedgerError> {
    let request = SubmitRun {
        key: key(&format!("submit-{}", contract.run_id.0)),
        contract,
        parent_run_id: above.map(str::to_owned),
    };
    let place = Workplace {
        folder,
        is_copy_of_above,
    };
    runs::submit_in(ledger, request, None, Some(&place)).map(|answer| answer.value)
}

/// The kernel has looked at the disk: the name in the contract does not count, but the folder to which it leads.
#[test]
fn a_run_below_another_one_works_in_the_same_real_folder_or_in_a_copy() {
    let (home, ledger) = fresh();
    seed_session(&home, SESSION);
    let first = folder("/Users/example/project", "7");
    let same_name = "/Users/example/project";
    begin_in(
        &ledger,
        rooted(LEAD, same_name, &["."]),
        None,
        &first,
        false,
    )
    .unwrap();
    // The name leads to another folder now.
    let turned = folder(same_name, "8");
    let late = rooted("run-a", same_name, &["src"]);
    let error = begin_in(&ledger, late, Some(LEAD), &turned, false).unwrap_err();
    assert!(error.to_string().starts_with("/project/root"), "{error}");
    // Another name for the same one.
    let link = rooted("run-a", "/Users/example/link", &["src"]);
    begin_in(&ledger, link, Some(LEAD), &first, false).unwrap();
    // The copies of a project come together in the end, so a place is taken in all of them.
    let copy = folder("/Users/example/copies/one", "9");
    let same = rooted("run-b", &copy.path, &["src/deep"]);
    let error = begin_in(&ledger, same, Some(LEAD), &copy, true).unwrap_err();
    assert_eq!(error.code(), "ERR_WRITE_TAKEN");
    let free = rooted("run-b", &copy.path, &["docs"]);
    begin_in(&ledger, free, Some(LEAD), &copy, true).unwrap();
    // A copy can lie in the folder of somebody else. Then one place of the disk has two names.
    let inside = folder("/Users/example/project/src/copy", "10");
    let nested = rooted("run-c", &inside.path, &["tests"]);
    let error = begin_in(&ledger, nested, Some(LEAD), &inside, true).unwrap_err();
    assert!(error.to_string().contains("run run-a"), "{error}");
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

/// The command of a run that was cancelled needs a moment to stop, and writes until then.
#[test]
fn a_place_is_taken_until_the_last_command_of_its_helper_has_ended() {
    let (_home, ledger) = lead(&json!({}));
    helper(&ledger, "run-a", &["src"]).unwrap();
    let effect = dispatched(&ledger, "run-a");
    cancel(&ledger, "run-a");
    let error = helper(&ledger, "run-b", &["src/x"]).unwrap_err();
    assert_eq!(error.code(), "ERR_WRITE_TAKEN", "{error}");
    effects::confirm(&ledger, &effect, 0).unwrap();
    helper(&ledger, "run-b", &["src/x"]).unwrap();
    // When its worker is lost, the kernel gives the outcome up. Nothing of it runs any more then.
    dispatched(&ledger, "run-b");
    cancel(&ledger, "run-b");
    assert!(helper(&ledger, "run-c", &["src/x"]).is_err());
    assert!(runs::abandon_ended(&ledger, "run-b", |_| true).unwrap());
    helper(&ledger, "run-c", &["src/x"]).unwrap();
}

/// The run above has given the place away, and it gets it back when the lower one has ended.
#[test]
fn a_run_begins_nothing_while_a_run_below_it_works_in_its_folder() {
    let (_home, ledger) = lead(&json!({"editable_scope": ["src", "docs"]}));
    let reader = json!({"mode": "plan", "editable_scope": []});
    begin(&ledger, with("run-reader", &reader), Some(LEAD)).unwrap();
    let own = dispatched(&ledger, LEAD);
    effects::confirm(&ledger, &own, 0).unwrap();
    helper(&ledger, "run-a", &["src/one"]).unwrap();
    let effect = effects::NewEffect {
        kind: "command".into(),
        target: "make".into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    };
    let error = effects::prepare(&ledger, LEAD, 0, &effect).unwrap_err();
    assert_eq!(error.code(), "ERR_WRITE_TAKEN");
    assert!(error.to_string().contains("run-a"), "{error}");
    // The lower one works.
    dispatched(&ledger, "run-a");
    cancel(&ledger, "run-a");
    assert!(effects::prepare(&ledger, LEAD, 0, &effect).is_err());
    runs::abandon_ended(&ledger, "run-a", |_| true).unwrap();
    effects::prepare(&ledger, LEAD, 0, &effect).unwrap();
}

/// The other order: what the run above has begun has to be over before somebody below it gets the place. Something that is only
/// prepared can be sent at any time, so it counts as well.
#[test]
fn a_helper_gets_no_place_in_which_the_run_above_it_has_begun_something() {
    let (_home, ledger) = lead(&json!({"editable_scope": ["src", "docs"]}));
    let effect = effects::NewEffect {
        kind: "file_write".into(),
        target: "src/x".into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    };
    let own = effects::prepare(&ledger, LEAD, 0, &effect).unwrap();
    let refused = |run: &str| {
        let error = helper(&ledger, run, &["src/one"]).unwrap_err();
        assert_eq!(error.code(), "ERR_WRITE_TAKEN", "{error}");
        assert!(error.to_string().contains(LEAD), "{error}");
    };
    refused("run-a");
    effects::dispatch(&ledger, &own.effect_id, 0).unwrap();
    refused("run-a");
    let reader = json!({"mode": "plan", "editable_scope": []});
    begin(&ledger, with("run-reader", &reader), Some(LEAD)).unwrap();
    // The one below it is held up by whoever has begun something anywhere above.
    effects::confirm(&ledger, &own.effect_id, 0).unwrap();
    helper(&ledger, "run-a", &["src/one"]).unwrap();
    dispatched(&ledger, "run-a");
    let deeper = below(&ledger, "run-a1", &["src/one"], "run-a").unwrap_err();
    assert_eq!(deeper.code(), "ERR_WRITE_TAKEN", "{deeper}");
}

/// A run has failed, and its last command still writes. Whoever takes over waits as every other run does.
#[test]
fn whoever_takes_over_waits_for_the_last_command_of_the_failed_run() {
    let (_home, ledger) = lead(&json!({}));
    helper(&ledger, "run-a", &["src"]).unwrap();
    go(&ledger, "run-a", &[RunState::Running]);
    let effect = dispatched(&ledger, "run-a");
    let mut value = receipt(
        "run-a",
        "failed",
        Some("model_unavailable"),
        &[("tests", "failed")],
    );
    value["outstanding_effects"] = json!([{"effect_id": effect, "run_id": "run-a", "kind": "file_write",
                                           "target": "a/x", "state": "dispatched"}]);
    let request = FinishRun {
        key: key("end-run-a"),
        lease_epoch: 0,
        receipt: decode::<ResultReceipt>(&value).unwrap(),
    };
    runs::finish(&ledger, &request).unwrap();
    let next = || below(&ledger, "run-a2", &["src"], "run-a");
    assert_eq!(next().unwrap_err().code(), "ERR_WRITE_TAKEN");
    effects::confirm(&ledger, &effect, 0).unwrap();
    next().unwrap();
}

/// The worker of a helper is lost, and its command still writes. Whatever happens to the run in that time, its place is taken until the
/// command has ended.
#[test]
fn a_command_that_still_runs_keeps_the_place_of_a_run_that_changes_hands_or_ends() {
    type Change = fn(&Ledger, &str) -> RunRecord;
    let taken_over: Change = |ledger, effect| {
        let worker = |_: &RunRecord| Worker::Lost(vec![effect.to_owned()]);
        let taken = runs::take_over(ledger, &key("t"), "run-a", worker).unwrap();
        assert_eq!(taken.value.state, RunState::Reconciling);
        cancel(ledger, "run-a")
    };
    let resumed: Change = |ledger, effect| {
        go(
            ledger,
            "run-a",
            &[RunState::Running, RunState::WaitingInput],
        );
        let worker = |_: &RunRecord| Worker::Lost(vec![effect.to_owned()]);
        let resumed = runs::resume(ledger, &key("r"), "run-a", worker).unwrap();
        assert_eq!(resumed.value.state, RunState::Reconciling);
        cancel(ledger, "run-a")
    };
    let closed: Change = |ledger, effect| {
        let worker = |_: &RunRecord| Worker::Lost(vec![effect.to_owned()]);
        runs::close(ledger, &key("c"), "run-a", worker)
            .unwrap()
            .value
    };
    for change in [taken_over, resumed, closed] {
        let (_home, ledger) = lead(&json!({}));
        helper(&ledger, "run-a", &["src"]).unwrap();
        let written = dispatched(&ledger, "run-a");
        let running = dispatched(&ledger, "run-a");
        let ended = change(&ledger, &running);
        assert_eq!(ended.lease_epoch, 1);
        let state = |effect: &str| effects::get(&ledger, effect).unwrap().state;
        assert_eq!(state(&written), EffectState::Unknown);
        assert_eq!(state(&running), EffectState::Dispatched);
        let error = helper(&ledger, "run-b", &["src"]).unwrap_err();
        assert_eq!(error.code(), "ERR_WRITE_TAKEN");
        // It has ended. Whoever ran it had the lease from before, which says nothing any more.
        let late = effects::confirm(&ledger, &running, 0).unwrap_err();
        assert_eq!(late.code(), "ERR_STALE_LEASE");
        effects::give_up(&ledger, &running).unwrap();
        assert_eq!(state(&running), EffectState::Unknown);
        helper(&ledger, "run-b", &["src"]).unwrap();
        // What is known already stays.
        effects::reconcile(&ledger, &running).unwrap();
        effects::give_up(&ledger, &running).unwrap();
        assert_eq!(state(&running), EffectState::Reconciled);
    }
}

/// What a run may not do now, nobody does for it. Looking is always allowed.
#[test]
fn nobody_begins_to_change_something_below_a_run_that_waits() {
    for (state, code) in [
        (RunState::WaitingInput, "ERR_INVALID_TRANSITION"),
        (RunState::WaitingApproval, "ERR_INVALID_TRANSITION"),
        (RunState::Paused, "ERR_INVALID_TRANSITION"),
        (RunState::Reconciling, "ERR_RECONCILE_REQUIRED"),
    ] {
        let (_home, ledger) = lead(&json!({}));
        go(&ledger, LEAD, &[RunState::Running]);
        if state == RunState::Reconciling {
            let effect = dispatched(&ledger, LEAD);
            effects::mark_unknown(&ledger, &effect, 0).unwrap();
        } else {
            go(&ledger, LEAD, &[state]);
        }
        let error = helper(&ledger, "run-a", &["src"]).unwrap_err();
        assert_eq!(error.code(), code, "{state:?}: {error}");
        let reader = json!({"mode": "plan", "editable_scope": []});
        begin(&ledger, with("run-reader", &reader), Some(LEAD)).unwrap();
    }
}

/// In a copy of its own the helper disturbs nobody.
#[test]
fn a_run_goes_on_while_the_run_below_it_works_in_a_copy() {
    let (home, ledger) = fresh();
    seed_session(&home, SESSION);
    let first = folder("/Users/example/project", "7");
    let copy = folder("/Users/example/project-a", "9");
    let own = rooted(LEAD, &first.path, &["."]);
    begin_in(&ledger, own, None, &first, false).unwrap();
    let part = rooted("run-a", &copy.path, &["src"]);
    begin_in(&ledger, part, Some(LEAD), &copy, true).unwrap();
    dispatched(&ledger, LEAD);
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

/// Whatever begins below an ended run is ended by nobody.
#[test]
fn nothing_begins_below_a_run_that_has_done_its_work() {
    let (_home, ledger) = lead(&json!({}));
    go(&ledger, LEAD, &[RunState::Running, RunState::Verifying]);
    end(&ledger, LEAD, "succeeded").unwrap();
    let error = helper(&ledger, "run-late", &["a"]).unwrap_err();
    assert_eq!(error.code(), "ERR_INVALID_TRANSITION", "{error}");
    // Somebody may look at the work, and has nobody below who could change it.
    let look = json!({"mode": "plan", "editable_scope": ["."]});
    begin(&ledger, with("run-look", &look), Some(LEAD)).unwrap();
    assert!(below(&ledger, "run-late", &["a"], "run-look").is_err());
}

/// Work that did not come to its end is not looked at. Somebody goes on with it, or nobody.
#[test]
fn nobody_looks_at_a_run_that_was_cancelled() {
    let (_home, ledger) = lead(&json!({}));
    cancel(&ledger, LEAD);
    let look = with("run-look", &json!({"mode": "plan", "editable_scope": []}));
    let error = begin(&ledger, look, Some(LEAD)).unwrap_err();
    assert_eq!(error.code(), "ERR_INVALID_TRANSITION", "{error}");
}

#[test]
fn a_failed_run_is_taken_over_once() {
    let (_home, ledger) = lead(&json!({}));
    go(&ledger, LEAD, &[RunState::Running]);
    end(&ledger, LEAD, "failed").unwrap();
    below(&ledger, "run-lead-2", &["."], LEAD).unwrap();
    // It has helpers of its own, and it can fail too.
    below(&ledger, "run-a", &["a"], "run-lead-2").unwrap();
    let error = below(&ledger, "run-lead-3", &["."], LEAD).unwrap_err();
    assert_eq!(error.code(), "ERR_INVALID_TRANSITION", "{error}");
    go(&ledger, "run-lead-2", &[RunState::Running]);
    end(&ledger, "run-lead-2", "failed").unwrap();
    below(&ledger, "run-lead-3", &["."], "run-lead-2").unwrap();
    // A person cancels the run that stands for the task. Nobody goes on with it from another place.
    cancel(&ledger, "run-lead-3");
    for above in [LEAD, "run-lead-2", "run-lead-3", "run-a"] {
        let error = below(&ledger, "run-late", &["."], above).unwrap_err();
        assert_eq!(error.code(), "ERR_INVALID_TRANSITION", "{above}: {error}");
    }
}

/// A helper fails, its lead ends, and only then somebody wants to take over from the helper.
#[test]
fn nobody_takes_over_from_a_helper_when_its_lead_has_ended() {
    for lead_end in ["succeeded", "failed", "budget_exhausted"] {
        let (_home, ledger) = lead(&json!({}));
        go(&ledger, LEAD, &[RunState::Running, RunState::Verifying]);
        helper(&ledger, "run-a", &["a"]).unwrap();
        go(&ledger, "run-a", &[RunState::Running]);
        end(&ledger, "run-a", "failed").unwrap();
        end(&ledger, LEAD, lead_end).unwrap();
        let error = below(&ledger, "run-a2", &["a"], "run-a").unwrap_err();
        assert_eq!(
            error.code(),
            "ERR_INVALID_TRANSITION",
            "{lead_end}: {error}"
        );
    }
}

/// The one that takes over is a helper of the same lead, so it ends with it, at every length of the line.
#[test]
fn whoever_takes_over_from_a_helper_ends_with_the_lead() {
    let (_home, ledger) = lead(&json!({}));
    helper(&ledger, "run-a", &["a"]).unwrap();
    for (failed, next) in [("run-a", "run-a2"), ("run-a2", "run-a3")] {
        go(&ledger, failed, &[RunState::Running]);
        end(&ledger, failed, "failed").unwrap();
        below(&ledger, next, &["a"], failed).unwrap();
    }
    cancel(&ledger, LEAD);
    assert_eq!(state(&ledger, "run-a3").1.as_deref(), Some("above_ended"));
}

/// Success says that the whole task is done. An outcome that nobody knows is never called done.
#[test]
fn a_run_does_not_succeed_while_the_outcome_of_a_run_below_it_is_open() {
    let (_home, ledger) = lead(&json!({}));
    go(&ledger, LEAD, &[RunState::Running, RunState::Verifying]);
    helper(&ledger, "run-a", &["a"]).unwrap();
    below(&ledger, "run-deep", &["a"], "run-a").unwrap();
    let effect = dispatched(&ledger, "run-deep");
    let refused = |when: &str| {
        let error = end(&ledger, LEAD, "succeeded").unwrap_err();
        assert_eq!(error.code(), "ERR_RECONCILE_REQUIRED", "{when}: {error}");
        assert!(error.to_string().contains("run-deep"), "{when}: {error}");
    };
    refused("on its way");
    effects::mark_unknown(&ledger, &effect, 0).unwrap();
    refused("unknown");
    cancel(&ledger, "run-a");
    refused("unknown, and its run has ended");
    effects::reconcile(&ledger, &effect).unwrap();
    end(&ledger, LEAD, "succeeded").unwrap();
}

/// It can always end in another way, and then the receipt of the lower run says what is open.
#[test]
fn a_run_can_fail_while_the_outcome_of_a_run_below_it_is_open() {
    let (_home, ledger) = lead(&json!({}));
    go(&ledger, LEAD, &[RunState::Running]);
    helper(&ledger, "run-a", &["a"]).unwrap();
    dispatched(&ledger, "run-a");
    end(&ledger, LEAD, "failed").unwrap();
    let receipt = runs::receipt(&ledger, "run-a").unwrap().unwrap();
    assert_eq!(receipt.outstanding_effects.len(), 1);
}

/// A thread of the kernel has a small stack, and a debug build uses much of it.
#[test]
fn a_long_line_of_runs_ends_at_once() {
    const LEVELS: usize = 400;
    let (_home, ledger) = lead(&json!({}));
    let mut above = LEAD.to_owned();
    for level in 0..LEVELS {
        let run = format!("run-{level:05}");
        below(&ledger, &run, &["a"], &above).unwrap();
        above = run;
    }
    std::thread::scope(|scope| {
        let small = std::thread::Builder::new().stack_size(1024 * 1024);
        let ended = small.spawn_scoped(scope, || cancel(&ledger, LEAD)).unwrap();
        ended.join().unwrap();
    });
    assert_eq!(
        state(&ledger, &above),
        (RunState::Cancelled, Some("above_ended".into()))
    );
    // Whoever stops them begins with the lowest one.
    let names = runs::below(&ledger, LEAD).unwrap();
    assert_eq!((names.len(), &names[0]), (LEVELS, &above));
}

/// Each of them names as many places as a contract can hold. The look happens while nobody else can write.
#[test]
fn many_places_are_compared_quickly() {
    let (_home, ledger) = lead(&json!({}));
    let mut last = Duration::ZERO;
    for run in 0..10 {
        let scope: Vec<String> = (0..4096)
            .map(|place| format!("folder-{run}/deep/deeper/place-{place}"))
            .collect();
        let texts: Vec<&str> = scope.iter().map(String::as_str).collect();
        let begun = Instant::now();
        helper(&ledger, &format!("run-{run}"), &texts).unwrap();
        last = begun.elapsed();
    }
    // Before, 1.8 s in a release build and much more in a debug one. The wide limit is for a busy computer.
    assert!(last < Duration::from_secs(5), "{last:?}");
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

/// A person has begun a task in this conversation. That a helper of another task works in it later does not hide it.
#[test]
fn a_conversation_of_the_person_stays_in_the_list() {
    let (_home, ledger) = lead(&json!({}));
    let own = sessions::create(&ledger, &usual_session()).unwrap();
    let in_it = |run: &str| {
        let mut contract = with(run, &json!({"editable_scope": ["a"]}));
        contract.session_id = serde_json::from_value(json!(own.session_id)).unwrap();
        contract
    };
    begin(&ledger, in_it("run-own"), None).unwrap();
    cancel(&ledger, "run-own");
    begin(&ledger, in_it("run-a"), Some(LEAD)).unwrap();
    let listed = sessions::list(&ledger, None, 50).unwrap();
    assert!(listed.iter().any(|one| one.session_id == own.session_id));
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
