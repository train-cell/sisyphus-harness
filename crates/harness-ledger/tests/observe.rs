//! What the observer of the self-upgrade engine sees of the runs (plan §10.1 step 1, H10): codes, names of tools and numbers, and
//! never a word.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{contract, hash_of, receipt, routes::World, runs::key};
use harness_ledger::budget::{self, Reservation};
use harness_ledger::observe::{self, Findings, ObservedRun, Unread};
use harness_ledger::runs::{
    self, CancelRun, EventDraft, FinishRun, RunEventRequest, SubmitRun, TransitionRun,
};
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::telemetry::{self, EventKind, NewTelemetry};
use harness_ledger::{FixedClock, Ledger, routes};
use harness_protocol::contracts_generated::run_generated::{
    RunEventType, RunMode, RunState, Surface,
};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use harness_protocol::decode::decode;
use serde_json::{Value, json};

const TALK: &str = "talk-one";

struct Desk(World);

impl Desk {
    fn new() -> Self {
        let desk = Self(World::new());
        desk.session(TALK, Surface::Tui);
        desk
    }

    fn ledger(&self) -> &Ledger {
        &self.0.ledger
    }

    fn clock(&self) -> &FixedClock {
        &self.0.clock
    }

    fn session(&self, id: &str, surface: Surface) {
        let new = NewSession {
            session_id: Some(id.into()),
            surface,
            mode: RunMode::Ask,
            model_profile: "profile-one".into(),
            project_id: Some("project-one".into()),
            repo_root: None,
            worktree_path: None,
            git_branch: None,
        };
        sessions::create(self.ledger(), &new).unwrap();
    }

    /// A run that has begun to work.
    fn begin(&self, run: &str, session: &str, goal: &str, above: Option<&str>) {
        self.begin_as(run, session, goal, above, None);
    }

    fn begin_as(
        &self,
        run: &str,
        session: &str,
        goal: &str,
        above: Option<&str>,
        origin: Option<OriginId>,
    ) {
        let mut contract = contract(run, session, goal, &[("tests", true)]);
        if above.is_some() {
            contract.editable_scope.clear();
        }
        let request = SubmitRun {
            key: key(&format!("cmd-{run}")),
            contract,
            parent_run_id: above.map(str::to_owned),
        };
        runs::submit_from(self.ledger(), request, origin).unwrap();
        self.go(run, RunState::Queued);
        self.go(run, RunState::Running);
    }

    fn go(&self, run: &str, to: RunState) {
        let step = TransitionRun {
            run_id: run.into(),
            lease_epoch: 0,
            to,
            reason: None,
        };
        runs::transition(self.ledger(), &step).unwrap();
    }

    fn event(&self, run: &str, event_type: RunEventType, payload: Value) {
        let request = RunEventRequest {
            key: None,
            run_id: run.into(),
            lease_epoch: 0,
            draft: EventDraft {
                event_type,
                payload,
                handle: None,
                correlation_id: None,
            },
            next_state: None,
            state_reason: None,
            effects: vec![],
        };
        runs::append_event(self.ledger(), &request).unwrap();
    }

    fn status(&self, run: &str, payload: Value) {
        self.event(run, RunEventType::Status, payload);
    }

    /// A call of a tool that takes a quarter of a second. `end` is the code of its failure.
    fn call(
        &self,
        run: &str,
        turn: i64,
        (class, tool): (&str, &str),
        what: &str,
        end: Option<&str>,
    ) {
        self.event(
            run,
            RunEventType::ToolStart,
            json!({"turn": turn, "call": 0, "call_id": "c", "tool": tool, "tool_class": class, "summary": what}),
        );
        self.clock().advance(250);
        let mut result = json!({
            "turn": turn, "call": 0, "call_id": "c", "tool": tool, "ok": end.is_none(), "call_key": hash_of(what)
        });
        if let Some(code) = end {
            result["code"] = json!(code);
            result["failure_key"] = json!(hash_of(code));
        }
        self.event(run, RunEventType::ToolResult, result);
    }

    fn end(&self, run: &str, state: &str, reason: Option<&str>) {
        self.go(run, RunState::Verifying);
        let outcome = if state == "succeeded" {
            "passed"
        } else {
            "failed"
        };
        let mut value = receipt(run, state, reason, &[("tests", outcome)]);
        value["usage"] = json!({
            "input_uncached_tokens": 900, "input_cached_tokens": 100, "output_tokens": 50, "cost_usd": 0.02
        });
        let request = FinishRun {
            key: key(&format!("end-{run}")),
            lease_epoch: 0,
            receipt: decode(&value).unwrap(),
        };
        runs::finish(self.ledger(), &request).unwrap();
    }

    fn done(&self, run: &str, session: &str, goal: &str) {
        self.begin(run, session, goal, None);
        self.end(run, "succeeded", None);
    }

    fn unread(&self) -> Unread {
        observe::unread(self.ledger(), observe::MOST_RUNS).unwrap()
    }

    fn only(&self) -> ObservedRun {
        let [run] = self.unread().runs.try_into().unwrap();
        run
    }

    fn keep(&self, page: &Unread, events: Vec<NewTelemetry>) {
        let found = Findings {
            after: page.after,
            through: page.through,
            events,
        };
        assert_eq!(observe::keep(self.ledger(), &found).unwrap(), page.through);
    }
}

fn ids(page: &Unread) -> Vec<&str> {
    page.runs.iter().map(|run| run.run_id.as_str()).collect()
}

fn finding(kind: EventKind) -> NewTelemetry {
    NewTelemetry {
        origin_id: "user".into(),
        session_hash: hash_of(TALK),
        project_id: Some("project-one".into()),
        model_id: "small".into(),
        provider_id: "local".into(),
        kind,
        failure_class: Some("missing_input".into()),
        gap_signature: None,
        artifact_versions: json!({}),
        prompt_tokens: None,
        cached_tokens: None,
        completion_tokens: None,
        predicted_tokens: None,
        wall_ms: None,
        ttft_ms: None,
        decode_tps: None,
        metadata: json!({"run_id": "run-a"}),
    }
}

fn findings(desk: &Desk) -> usize {
    telemetry::query(desk.ledger(), None, "2020-01-01T00:00:00Z", 100)
        .unwrap()
        .len()
}

#[test]
fn a_run_is_told_in_codes_and_numbers() {
    let desk = Desk::new();
    desk.begin("run-a", TALK, "Διόρθωσε το test", None);
    routes::record(desk.ledger(), &json!({
        "run_id": "run-a", "step": 0, "task_class": "bug_fix", "language": "mixed", "project_type": "python",
        "policy": "3b".repeat(32), "preference": "balanced",
        "eligible": [{"route_id": "small", "provider_id": "local", "model_id": "small", "model_revision": "1", "local": true}],
        "refused": [], "selected": "small", "reason": "το φθηνότερο που αρκεί"
    }))
    .unwrap();
    for turn in 1..=3 {
        desk.status("run-a", json!({"phase": "request", "turn": turn}));
    }
    let retry = json!({"phase": "retry", "turn": 1, "reason": "provider_timeout", "wait_ms": 5});
    desk.status("run-a", retry.clone());
    desk.status("run-a", retry);
    desk.status(
        "run-a",
        json!({"phase": "answer", "turn": 2, "calls": 1, "refused": "ERR_TOOL_ARGUMENTS"}),
    );
    desk.status("run-a", json!({"phase": "answer", "turn": 3, "calls": 1}));
    desk.status(
        "run-a",
        json!({"phase": "context", "turn": 1, "messages": 4, "follows": {"run_id": "run-0"}}),
    );
    desk.status(
        "run-a",
        json!({"phase": "context", "turn": 3, "messages": 4}),
    );
    desk.status("run-a", json!({"phase": "repair", "round": 1}));
    desk.call(
        "run-a",
        1,
        ("read", "read"),
        "διάβασε a.txt",
        Some("ERR_FILE_MISSING"),
    );
    desk.call(
        "run-a",
        2,
        ("read", "read"),
        "διάβασε a.txt",
        Some("ERR_FILE_MISSING"),
    );
    desk.call(
        "run-a",
        3,
        ("shell", "bash"),
        "npm test",
        Some("ERR_TOOL_TIMEOUT"),
    );
    desk.call("run-a", 4, ("shell", "bash"), "npm test", None);
    desk.status("run-a", json!({"phase": "inside_result", "turn": 4, "parent": "c", "inside": 1, "tool": "grep", "ok": true, "ms": 7}));
    let wish = Reservation {
        run_id: "run-a".into(),
        attempt: 1,
        provider_id: "cloud".into(),
        tokens_high: 2_000,
        cost_usd_high: Some(0.05),
        turn: Some(1),
        model_id: Some("large".into()),
    };
    let entry = budget::reserve(desk.ledger(), &wish).unwrap().entry_id;
    budget::settle(desk.ledger(), &entry, 0, Some(1_050), Some(0.02)).unwrap();
    desk.end("run-a", "failed", Some("repeated_failure"));

    let run = desk.only();
    let told = serde_json::to_value(&run).unwrap();
    let step = |tool: &str,
                code: Option<&str>,
                times: i64,
                is_last: bool,
                total_ms: i64,
                longest_ms: i64| {
        json!({"tool": tool, "code": code, "times": times, "is_last": is_last, "total_ms": total_ms, "longest_ms": longest_ms})
    };
    assert_eq!(
        told,
        json!({
            "seq": run.seq, "run_id": "run-a", "task_id": "run-a", "went_on_as": null, "is_helper": false,
            "conversation_id": TALK, "project_id": "project-one", "mode": "ask", "came_from": ["user"],
            "state": "failed", "state_reason": "repeated_failure", "ended_utc": "2026-12-23T18:00:01.000Z", "wall_ms": 1_000,
            // Who was asked, and not who was chosen.
            "provider_id": "cloud", "model_id": "large",
            "task_class": "bug_fix", "language": "mixed", "project_type": "python", "policy": "3b".repeat(32),
            "prompt_tokens": 1_000, "cached_tokens": 100, "completion_tokens": 50, "cost_usd": 0.02,
            "turns": 3, "compactions": 1, "repairs": 1,
            "checks": [{"kind": "command", "is_required": true, "outcome": "failed", "times": 1}],
            "retries": [{"code": "provider_timeout", "times": 2}],
            "refused_answers": [{"code": "ERR_TOOL_ARGUMENTS", "times": 1}],
            "steps": [
                step("bash", None, 1, true, 250, 250),
                step("bash", Some("ERR_TOOL_TIMEOUT"), 1, false, 250, 250),
                step("grep", None, 1, true, 7, 7),
                step("read", Some("ERR_FILE_MISSING"), 2, true, 500, 250),
            ],
            "same_request_as": null, "same_work_as": null
        })
    );
}

/// The answer goes to a program that nobody should have to trust with leaving something out. So the test puts words of a person, of a
/// model and of a file wherever an event has room for them, and looks for each one, and for its digest.
#[test]
fn no_word_and_no_digest_of_a_word_is_in_the_answer() {
    let desk = Desk::new();
    let secret = "Ο κωδικός μου είναι ήλιος 77";
    desk.begin("run-a", TALK, secret, None);
    desk.event("run-a", RunEventType::TokenDelta, json!({"text": secret}));
    desk.event(
        "run-a",
        RunEventType::Error,
        json!({"message": secret, "code": secret}),
    );
    desk.event("run-a", RunEventType::DiffPreview, json!({"diff": secret}));
    for phase in [
        "setup",
        "board",
        "check",
        "prompt_refused",
        "no_budget",
        "takeover",
        secret,
    ] {
        desk.status("run-a", json!({"phase": phase, "model": secret, "reason": secret, "detail": secret, "limit": secret}));
    }
    desk.status("run-a", json!({"phase": "retry", "reason": secret}));
    desk.status("run-a", json!({"phase": "answer", "refused": secret}));
    desk.status(
        "run-a",
        json!({"phase": "inside_result", "tool": secret, "ok": false, "code": secret}),
    );
    for (class, tool) in [
        ("shell", secret),
        ("shell", "bash"),
        ("mcp", "send\nmail"),
        (secret, "read"),
    ] {
        desk.call("run-a", 1, (class, tool), secret, None);
        desk.call("run-a", 2, (class, tool), secret, Some(secret));
    }
    desk.go("run-a", RunState::Verifying);
    let mut value = receipt(
        "run-a",
        "failed",
        Some("check_failed"),
        &[("tests", "failed")],
    );
    value["checks"][0]["detail"] = json!(secret);
    let request = FinishRun {
        key: key("end"),
        lease_epoch: 0,
        receipt: decode(&value).unwrap(),
    };
    runs::finish(desk.ledger(), &request).unwrap();

    let page = desk.unread();
    let told = serde_json::to_string(&page).unwrap();
    for word in ["κωδικός", "ήλιος", "77", "mail"] {
        assert!(!told.contains(word), "{word}: {told}");
    }
    // Neither is something from which a short word could be guessed.
    let longest = told
        .split(|letter: char| !letter.is_ascii_hexdigit())
        .map(str::len)
        .max();
    assert!(longest < Some(32), "{told}");
    let names: Vec<&str> = page.runs[0]
        .steps
        .iter()
        .map(|step| step.tool.as_str())
        .collect();
    assert_eq!(names, ["bash", "bash", "other", "other", "read", "read"]);
}

#[test]
fn a_page_goes_on_where_the_findings_of_the_one_before_it_were_kept() {
    let desk = Desk::new();
    assert_eq!((desk.unread().after, desk.unread().through), (0, 0));
    for run in ["run-a", "run-b", "run-c"] {
        desk.begin(run, TALK, run, None);
    }
    // They end in another order than they began.
    for run in ["run-c", "run-a"] {
        desk.end(run, "succeeded", None);
    }
    let first = observe::unread(desk.ledger(), 1).unwrap();
    assert_eq!(ids(&first), ["run-c"]);
    // A stop before the findings are kept loses nothing.
    assert_eq!(observe::unread(desk.ledger(), 1).unwrap(), first);
    desk.keep(&first, vec![finding(EventKind::TaskFail)]);
    // The clock is set back by a day. The place is no time, so nothing is missed.
    desk.clock().set(common::START_MS - 86_400_000);
    desk.end("run-b", "succeeded", None);
    let rest = desk.unread();
    assert_eq!(ids(&rest), ["run-a", "run-b"]);
    assert_eq!(rest.after, first.through);
    desk.keep(&rest, vec![]);
    let nothing = desk.unread();
    assert_eq!((nothing.runs.len(), nothing.through), (0, rest.through));
    assert_eq!(findings(&desk), 1);
}

#[test]
fn of_two_observers_only_one_keeps_its_findings() {
    let desk = Desk::new();
    desk.done("run-a", TALK, "α");
    let page = desk.unread();
    desk.keep(&page, vec![finding(EventKind::TaskFail)]);
    let again = Findings {
        after: page.after,
        through: page.through,
        events: vec![finding(EventKind::TaskFail)],
    };
    let error = observe::keep(desk.ledger(), &again).unwrap_err();
    assert_eq!(error.code(), "ERR_STALE_BASE");
    assert_eq!(findings(&desk), 1);
}

#[test]
fn findings_that_do_not_fit_are_refused_as_a_whole() {
    let desk = Desk::new();
    desk.done("run-a", TALK, "α");
    let page = desk.unread();
    let with = |through: i64, events: Vec<NewTelemetry>| Findings {
        after: page.after,
        through,
        events,
    };
    let mut wrong = finding(EventKind::TaskFail);
    wrong.session_hash = TALK.into();
    let many = vec![finding(EventKind::Retry); 1_001];
    let good = finding(EventKind::TaskFail);
    for (what, found) in [
        ("no run has ended there", with(page.through + 1, vec![])),
        ("nothing was read", with(page.after, vec![])),
        ("too many", with(page.through, many)),
        (
            "a session by its name",
            with(page.through, vec![good, wrong]),
        ),
    ] {
        let error = observe::keep(desk.ledger(), &found).unwrap_err();
        assert_eq!(error.code(), "ERR_CONTRACT_RULE", "{what}");
        assert_eq!(findings(&desk), 0, "{what}");
        assert_eq!(desk.unread(), page, "{what}");
    }
}

/// Whatever a run says about itself: when anything that it came from was not work of a person, the answer names it.
#[test]
fn a_run_names_everything_that_it_came_from() {
    let desk = Desk::new();
    for (talk, surface) in [
        ("eval", Surface::Eval),
        ("cron", Surface::Cron),
        ("other", Surface::Tui),
        ("trial", Surface::Tui),
    ] {
        desk.session(talk, surface);
    }
    let user = Some(OriginId::User);
    desk.done("plain", TALK, "α");
    // A child of a child of a trial that says it is work of a person.
    desk.begin_as("trial-1", "trial", "β", None, Some(OriginId::EvolveTrial));
    desk.begin_as("trial-2", "other", "γ", Some("trial-1"), user);
    desk.begin_as("trial-3", TALK, "δ", Some("trial-2"), user);
    desk.begin_as("in-eval", "eval", "ε", None, user);
    desk.begin_as("in-cron", "cron", "ζ", None, None);
    // What somebody says after a trial in the same conversation was said to the trial, and so it is in a fork of it.
    desk.begin_as("after", "trial", "η", None, user);
    sessions::fork(desk.ledger(), "trial", 0, Some("fork".into())).unwrap();
    desk.begin_as("in-fork", "fork", "θ", None, user);
    for run in [
        "trial-3", "trial-2", "trial-1", "in-eval", "in-cron", "after", "in-fork",
    ] {
        desk.end(run, "failed", Some("check_failed"));
    }
    let page = desk.unread();
    let came_from = |run: &str| {
        let run = page.runs.iter().find(|seen| seen.run_id == run).unwrap();
        run.came_from.join(" ")
    };
    assert_eq!(came_from("plain"), "user");
    for run in ["trial-1", "trial-2", "trial-3", "after", "in-fork"] {
        assert_eq!(came_from(run), "evolve_trial user", "{run}");
    }
    assert_eq!(came_from("in-eval"), "eval_run user");
    assert_eq!(came_from("in-cron"), "cron_run");
    let fork = page
        .runs
        .iter()
        .find(|run| run.run_id == "in-fork")
        .unwrap();
    assert_eq!(fork.conversation_id, "trial");
}

#[test]
fn an_origin_that_nobody_wrote_down_is_unknown() {
    let desk = Desk::new();
    desk.done("run-a", TALK, "α");
    desk.ledger()
        .write(|tx| {
            tx.execute("DELETE FROM run_origins", [])?;
            Ok(())
        })
        .unwrap();
    assert_eq!(desk.only().came_from, ["unknown"]);
}

/// A task has one end. A run that took over has it, and helpers have none of their own (decision D32).
#[test]
fn who_took_over_and_who_helped_is_told_apart() {
    let desk = Desk::new();
    desk.begin("first", TALK, "α", None);
    desk.begin("helper", TALK, "δες", Some("first"));
    desk.end("helper", "failed", Some("check_failed"));
    desk.begin("helper-2", TALK, "δες", Some("helper"));
    desk.end("helper-2", "succeeded", None);
    desk.end("first", "failed", Some("provider_overloaded"));
    desk.begin("second", TALK, "α", Some("first"));
    desk.end("second", "failed", Some("provider_overloaded"));
    desk.begin("third", TALK, "α", Some("second"));
    desk.end("third", "succeeded", None);
    let page = desk.unread();
    let told: Vec<(&str, &str, Option<&str>, bool)> = page
        .runs
        .iter()
        .map(|run| {
            let next = run.went_on_as.as_deref();
            (
                run.run_id.as_str(),
                run.task_id.as_str(),
                next,
                run.is_helper,
            )
        })
        .collect();
    assert_eq!(
        told,
        [
            ("helper", "helper", Some("helper-2"), true),
            ("helper-2", "helper", None, true),
            ("first", "first", Some("second"), false),
            ("second", "first", Some("third"), false),
            ("third", "first", None, false),
        ]
    );
}

/// Two failures with the same words of a person are one task that was tried twice. The ledger compares the words, and says only which
/// run was the first: within a page, after a stop, and through a third one.
#[test]
fn the_same_request_is_known_again_without_its_words() {
    let desk = Desk::new();
    desk.session("talk-two", Surface::Tui);
    for talk in ["talk-three", "talk-four", "talk-five"] {
        desk.session(talk, Surface::Tui);
    }
    desk.done("run-a", TALK, "Τρέξε τα τεστ");
    desk.done("run-b", "talk-two", " Τρέξε τα τεστ\n");
    desk.done("run-c", "talk-three", "Τρέξε τα άλλα τεστ");
    let page = desk.unread();
    let same = |page: &Unread| -> Vec<Option<String>> {
        page.runs
            .iter()
            .map(|run| run.same_request_as.clone())
            .collect()
    };
    assert_eq!(same(&page), [None, Some("run-a".into()), None]);
    desk.keep(&page, vec![]);
    desk.done("run-d", "talk-four", "Τρέξε τα τεστ");
    desk.done("run-e", "talk-five", "Τρέξε τα άλλα τεστ");
    assert_eq!(
        same(&desk.unread()),
        [Some("run-a".into()), Some("run-c".into())]
    );
}

/// `Συνέχισε` means something else in each conversation.
#[test]
fn a_follow_up_is_a_request_of_its_own() {
    let desk = Desk::new();
    desk.session("talk-two", Surface::Tui);
    desk.session("talk-three", Surface::Tui);
    for (run, talk) in [("run-a", TALK), ("run-b", "talk-two")] {
        desk.done(run, talk, run);
        desk.done(&format!("{run}-then"), talk, "Συνέχισε");
    }
    let page = desk.unread();
    assert!(page.runs.iter().all(|run| run.same_request_as.is_none()));
    desk.keep(&page, vec![]);
    // Somebody begins with it. That is no follow-up, and no follow-up is like it.
    desk.done("run-c", "talk-three", "Συνέχισε");
    // The run that takes over from a follow-up is a part of the same task.
    desk.begin("run-d", TALK, "Συνέχισε", None);
    desk.end("run-d", "failed", Some("repeated_failure"));
    desk.begin("run-e", TALK, "Συνέχισε", Some("run-d"));
    desk.end("run-e", "succeeded", None);
    let page = desk.unread();
    assert!(page.runs.iter().all(|run| run.same_request_as.is_none()));
    assert_eq!(page.runs.last().unwrap().task_id, "run-d");
}

#[test]
fn the_same_steps_are_known_again_and_looking_around_is_no_step() {
    let desk = Desk::new();
    let work = |run: &str, steps: &[(&str, &str, &str)]| {
        desk.begin(run, TALK, run, None);
        for (turn, (class, tool, what)) in (1..).zip(steps) {
            desk.call(run, turn, (class, tool), what, None);
        }
        desk.end(run, "succeeded", None);
    };
    let report = [
        ("read", "read", "a.csv"),
        ("shell", "bash", "make report"),
        ("write", "write", "η πρώτη περίληψη"),
        ("shell", "bash", "make upload"),
    ];
    work("run-a", &report);
    work("run-short", &report[..3]);
    let mut other_words = report;
    other_words[0].2 = "b.csv";
    other_words[2].2 = "η δεύτερη περίληψη";
    work("run-b", &other_words);
    let mut other_order = report;
    other_order.swap(1, 3);
    work("run-c", &other_order);
    let same = |page: &Unread| -> Vec<String> {
        let first = |run: &ObservedRun| run.same_work_as.clone().unwrap_or_default();
        page.runs.iter().map(first).collect()
    };
    let page = desk.unread();
    assert_eq!(same(&page), ["run-a", "", "run-a", "run-c"]);
    desk.keep(&page, vec![]);
    work("run-d", &report);
    work("run-e", &other_order);
    assert_eq!(same(&desk.unread()), ["run-a", "run-c"]);
}

/// A run that a person stopped has ended too, and one that has not ended is not told.
#[test]
fn a_cancelled_run_has_ended_and_an_open_one_is_not_told() {
    let desk = Desk::new();
    desk.begin("open", TALK, "α", None);
    desk.begin("stopped", TALK, "β", None);
    let cancel = CancelRun {
        key: key("stop"),
        run_id: "stopped".into(),
        reason: "user_cancelled".into(),
        note: Some("το μετάνιωσα".into()),
    };
    runs::cancel(desk.ledger(), &cancel).unwrap();
    let run = desk.only();
    assert_eq!(
        (run.run_id.as_str(), run.state.as_str()),
        ("stopped", "cancelled")
    );
    assert_eq!(run.state_reason.as_deref(), Some("user_cancelled"));
    assert_eq!((run.prompt_tokens, run.model_id), (None, None));
}

/// One event that somebody damaged says nothing. The run is still told.
#[test]
fn a_damaged_event_is_left_out() {
    let desk = Desk::new();
    desk.begin("run-a", TALK, "α", None);
    desk.call("run-a", 1, ("shell", "bash"), "ls", None);
    for payload in [
        json!({"phase": 7, "turn": "x"}),
        json!({"phase": "retry"}),
        json!({}),
    ] {
        desk.status("run-a", payload);
    }
    desk.event(
        "run-a",
        RunEventType::ToolResult,
        json!({"tool": 5, "ok": "yes"}),
    );
    desk.end("run-a", "succeeded", None);
    desk.ledger()
        .write(|tx| {
            tx.execute("UPDATE stream_events SET payload_json = '{\"payload\": 3}' WHERE event_type = 'tool_start'", [])?;
            Ok(())
        })
        .unwrap();
    let run = desk.only();
    assert_eq!(run.retries[0].code, "other");
    let told: Vec<(&str, Option<&str>, i64)> = run
        .steps
        .iter()
        .map(|step| (step.tool.as_str(), step.code.as_deref(), step.total_ms))
        .collect();
    assert_eq!(told, [("bash", None, 0), ("other", Some("other"), 0)]);
}
