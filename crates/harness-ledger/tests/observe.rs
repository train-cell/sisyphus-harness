//! What the observer of the self-upgrade engine sees of the runs (plan §10.1 step 1, H10): codes, names of tools and numbers, and
//! never a word.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::desk::{Desk, TALK, ids};
use common::{hash_of, receipt, runs::key};
use harness_ledger::budget::{self, Reservation};
use harness_ledger::observe::{self, Findings, ObservedRun, Unread};
use harness_ledger::routes;
use harness_ledger::runs::{self, CancelRun, FinishRun};
use harness_ledger::sessions::{self};
use harness_ledger::telemetry::{self, EventKind, NewTelemetry};
use harness_protocol::contracts_generated::run_generated::{RunEventType, RunState, Surface};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use harness_protocol::decode::decode;
use serde_json::json;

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
    // The same number is written again when it has doubled, and a name that is none is not passed on.
    for (filter, asked) in [("log", 2), ("log", 4), ("diff", 2), ("Ο κωδικός 77", 2)] {
        desk.status("run-a", json!({"phase": "filter_asked", "filter": filter, "asked": asked, "outputs": 1, "evidence": "evidence://x", "lines": 900, "shown": 40}));
    }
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
            "asked_filters": [{"code": "diff", "times": 2}, {"code": "log", "times": 4}, {"code": "other", "times": 2}],
            "steps": [
                step("bash", None, 1, true, 250, 250),
                step("bash", Some("ERR_TOOL_TIMEOUT"), 1, false, 250, 250),
                step("grep", None, 1, true, 7, 7),
                step("read", Some("ERR_FILE_MISSING"), 2, true, 500, 250),
            ],
            // The worker did not say it, and that is not the same as nothing.
            "used": null,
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
    let used = |model: &str, part: &str, offered: &str| json!({"model_id": model, "flags": [], "parts": [{"part_id": part, "tokens": 7}], "offered": [offered]});
    let said = serde_json::from_value(used("small", "skill.a", "skill.b")).unwrap();
    runs::finish_with(desk.ledger(), &request, Some(&said)).unwrap();
    assert!(desk.only().used.is_some());

    let without_words = |told: &str| {
        for word in ["κωδικός", "ήλιος", "77", "mail"] {
            assert!(!told.contains(word), "{word}: {told}");
        }
        // Neither is something from which a short word could be guessed.
        let longest = told
            .split(|letter: char| !letter.is_ascii_hexdigit())
            .map(str::len)
            .max();
        assert!(longest < Some(32), "{told}");
    };
    // No event of a worker says what the run used, so here somebody has put words into the file. They still do not come out.
    let file = rusqlite::Connection::open(desk.file()).unwrap();
    for (model, part, offered) in [
        ("small", secret, "skill.b"),
        ("small", "ήλιος", "skill.b"),
        ("small", "skill.a", secret),
        (secret, "skill.a", "skill.b"),
    ] {
        let changed = file
            .execute(
                "UPDATE stream_events SET payload_json = json_set(payload_json, '$.payload.used', json(?1))
                 WHERE json_extract(payload_json, '$.payload.phase') = 'used'",
                [used(model, part, offered).to_string()],
            )
            .unwrap();
        assert_eq!(changed, 1);
        without_words(&serde_json::to_string(&desk.unread()).unwrap());
    }

    let page = desk.unread();
    let names: Vec<&str> = page.runs[0]
        .steps
        .iter()
        .map(|step| step.tool.as_str())
        .collect();
    assert_eq!(names, ["bash", "bash", "other", "other", "read", "read"]);
}

/// The model writes the name of a tool, and it can write there what it has read. What only looks like a name of a tool is passed on, because a
/// missing ability is known by it. A place, a number, a key and a digest do not look like one.
#[test]
fn a_name_that_a_model_made_up_has_to_look_like_a_name() {
    let desk = Desk::new();
    desk.begin("run-a", TALK, "α", None);
    let key_like = format!("sk-{}", "a1B2".repeat(8));
    let hostile = [
        "/Users/example/taxes.pdf",
        "example.com:8443/login",
        "call_6900000000",
        "GR1601101250000000012300695",
        &hash_of("α")[..40],
        &key_like,
        "20261223",
        "--",
    ];
    let names = [
        "send_fax",
        "mcp__mail__send-all",
        "webSearch",
        "utf8_decode",
    ];
    for (turn, name) in (1..).zip(hostile.iter().chain(&names)) {
        let refused = json!({
            "turn": turn, "call": 0, "call_id": "c", "tool": name, "ok": false, "code": "ERR_TOOL_UNKNOWN",
            "call_key": hash_of(name), "failure_key": hash_of(name)
        });
        desk.event("run-a", RunEventType::ToolResult, refused);
    }
    // This one is there: somebody has added it, and it has begun.
    desk.call("run-a", 50, ("mcp", "search_20261223"), "α", None);
    // The code of a script that failed is what the script has thrown.
    for code in ["ERR_6900000000", "HUNTER", "ERR_"] {
        desk.call("run-a", 51, ("code", "code"), "α", Some(code));
    }
    desk.call("run-a", 51, ("code", "code"), "α", Some("ERR_RING0"));
    desk.end("run-a", "failed", Some("repeated_failure"));
    let told: Vec<(String, Option<String>, i64)> = desk
        .only()
        .steps
        .into_iter()
        .map(|step| (step.tool, step.code, step.times))
        .collect();
    let unknown = |tool: &str, times| (tool.into(), Some("ERR_TOOL_UNKNOWN".into()), times);
    assert_eq!(
        told,
        [
            ("code".into(), Some("ERR_RING0".into()), 1),
            ("code".into(), Some("other".into()), 3),
            unknown("mcp__mail__send-all", 1),
            unknown("other", 8),
            ("search_20261223".into(), None, 1),
            unknown("send_fax", 1),
            unknown("utf8_decode", 1),
            unknown("webSearch", 1),
        ]
    );
}

/// A model that works in Greek names the tool that it misses in Greek. That is as much a name as `send_fax`, and a missing ability is known by it.
#[test]
fn a_greek_name_of_a_missing_tool_is_a_name_too() {
    let desk = Desk::new();
    desk.begin("run-a", TALK, "α", None);
    let hostile = [
        "ο αριθμός μου",
        "αριθμός_6900000000",
        "έγγραφα/φόροι.pdf",
        // A word is in one alphabet: the first has a Greek alpha, and the second a Cyrillic a.
        "re\u{3b1}d",
        "send_f\u{430}x",
        &"χ".repeat(25),
        &["λέξη"; 14].join("_"),
        "__",
    ];
    // The third is the first one, with its accents as letters of their own. The last two are as long as a word and a name may be: what
    // counts is letters, and a Greek one has two bytes.
    let (longest_word, twenty) = ("χ".repeat(24), "λ".repeat(20));
    let longest = [&*twenty, &twenty, &twenty, "φ"].join("_");
    assert_eq!(longest.chars().count(), 64);
    let names = [
        "στείλε_φαξ",
        "Μέτρησε-Γραμμές2",
        "στει\u{301}λε_φαξ",
        "ἀριθμὸς_pdf",
        &longest_word,
        &longest,
    ];
    for (turn, name) in (1..).zip(hostile.iter().chain(&names)) {
        let refused = json!({
            "turn": turn, "call": 0, "call_id": "c", "tool": name, "ok": false, "code": "ERR_TOOL_UNKNOWN",
            "call_key": hash_of(name), "failure_key": hash_of(name)
        });
        desk.event("run-a", RunEventType::ToolResult, refused);
    }
    // A code is written by a program, and always in capital letters without accents.
    desk.call("run-a", 50, ("code", "code"), "α", Some("ERR_ΚΩΔΙΚΟΣ"));
    desk.end("run-a", "failed", Some("repeated_failure"));
    let told: Vec<(String, Option<String>, i64)> = desk
        .only()
        .steps
        .into_iter()
        .map(|step| (step.tool, step.code, step.times))
        .collect();
    let unknown = |tool: &str, times| (tool.into(), Some("ERR_TOOL_UNKNOWN".into()), times);
    assert_eq!(
        told,
        [
            ("code".into(), Some("other".into()), 1),
            unknown("other", 8),
            unknown("Μέτρησε-Γραμμές2", 1),
            unknown(&longest, 1),
            unknown("στείλε_φαξ", 2),
            unknown(&longest_word, 1),
            unknown("ἀριθμὸς_pdf", 1),
        ]
    );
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

/// The ledger is held while a page is read, so very long runs do not come fifty at a time. Each page still has one.
#[test]
fn long_runs_come_on_pages_of_their_own() {
    let desk = Desk::new();
    for run in ["run-a", "run-b", "run-c", "run-d"] {
        desk.done(run, TALK, run);
    }
    desk.ledger()
        .write(|tx| {
            tx.execute(
                "UPDATE stream_events SET run_seq = 30000 WHERE run_id IN ('run-a', 'run-b') AND event_type = 'done'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    for expected in [vec!["run-a"], vec!["run-b"], vec!["run-c", "run-d"], vec![]] {
        let page = desk.unread();
        assert_eq!(ids(&page), expected);
        if !expected.is_empty() {
            desk.keep(&page, vec![]);
        }
    }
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
        ("third", Surface::Tui),
        ("trial", Surface::Tui),
    ] {
        desk.session(talk, surface);
    }
    let user = Some(OriginId::User);
    desk.done("plain", TALK, "α");
    // A child of a child of a trial that says it is work of a person.
    desk.begin_as("trial-1", "trial", "β", None, Some(OriginId::EvolveTrial));
    desk.begin_as("trial-2", "other", "γ", Some("trial-1"), user);
    desk.begin_as("trial-3", "third", "δ", Some("trial-2"), user);
    // They have nothing above them, and stand in a conversation that belongs to a trial only through the run before them.
    desk.begin_as("beside-2", "other", "ι", None, user);
    desk.begin_as("beside-3", "third", "κ", None, user);
    desk.begin_as("in-eval", "eval", "ε", None, user);
    desk.begin_as("in-cron", "cron", "ζ", None, None);
    // What somebody says after a trial in the same conversation was said to the trial, and so it is in a fork of it.
    desk.begin_as("after", "trial", "η", None, user);
    sessions::fork(desk.ledger(), "trial", 0, Some("fork".into())).unwrap();
    desk.begin_as("in-fork", "fork", "θ", None, user);
    for run in [
        "trial-3", "trial-2", "trial-1", "beside-2", "beside-3", "in-eval", "in-cron", "after",
        "in-fork",
    ] {
        desk.end(run, "failed", Some("check_failed"));
    }
    let page = desk.unread();
    let came_from = |run: &str| {
        let run = page.runs.iter().find(|seen| seen.run_id == run).unwrap();
        run.came_from.join(" ")
    };
    assert_eq!(came_from("plain"), "user");
    for run in [
        "trial-1", "trial-2", "trial-3", "beside-2", "beside-3", "after", "in-fork",
    ] {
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

/// The observer leaves out what a trial did. So no run of a person may point to one either, as the first of its kind.
#[test]
fn a_trial_is_never_the_first_of_its_kind() {
    let desk = Desk::new();
    let work = |run: &str, talk: &str, origin: OriginId| {
        desk.session(talk, Surface::Tui);
        desk.begin_as(run, talk, "Φτιάξε την αναφορά", None, Some(origin));
        for (turn, what) in (1..).zip(["make a", "make b", "make c"]) {
            desk.call(run, turn, ("shell", "bash"), what, None);
        }
        desk.end(run, "succeeded", None);
    };
    let same = |page: &Unread| -> Vec<(Option<String>, Option<String>)> {
        let first = |run: &ObservedRun| (run.same_request_as.clone(), run.same_work_as.clone());
        page.runs.iter().map(first).collect()
    };
    let mine = |request: Option<&str>| (request.map(str::to_owned), Some("mine-1".to_owned()));
    work("try-1", "talk-1", OriginId::EvolveTrial);
    work("mine-1", "talk-2", OriginId::User);
    work("try-2", "talk-3", OriginId::Test);
    work("mine-2", "talk-4", OriginId::CronRun);
    let page = desk.unread();
    assert_eq!(
        same(&page),
        [(None, None), mine(None), (None, None), mine(Some("mine-1"))]
    );
    desk.keep(&page, vec![]);
    work("try-3", "talk-5", OriginId::GrowthTrial);
    work("mine-3", "talk-6", OriginId::User);
    assert_eq!(same(&desk.unread()), [(None, None), mine(Some("mine-1"))]);
}

/// A call can fail without having run: the task was stopped, the person said something else, or another call of the same answer was no
/// use. The runtime writes such a result without a `failure_key`, and it says nothing about the tool.
#[test]
fn a_call_that_never_ran_is_no_step() {
    let desk = Desk::new();
    desk.begin("run-a", TALK, "α", None);
    let read = ("read", "read");
    desk.call("run-a", 1, read, "a.txt", Some("ERR_FILE_MISSING"));
    for (tool, code) in [
        ("read", "ERR_RUN_STOPPED"),
        ("send", "ERR_TOOL_UNKNOWN"),
        ("bash", "ERR_WORKER_LOST"),
    ] {
        desk.event(
            "run-a",
            RunEventType::ToolResult,
            json!({"turn": 2, "call": 0, "call_id": "c", "tool": tool, "ok": false, "code": code, "call_key": hash_of(tool)}),
        );
    }
    desk.end("run-a", "failed", Some("repeated_failure"));
    let told: Vec<(String, Option<String>, bool)> = desk
        .only()
        .steps
        .into_iter()
        .map(|step| (step.tool, step.code, step.is_last))
        .collect();
    assert_eq!(
        told,
        [("read".into(), Some("ERR_FILE_MISSING".into()), true)]
    );
}

/// A model can invent another name with every call. The answer still has to fit a line, or the observer would stand still for ever.
#[test]
fn a_run_with_thousands_of_names_is_told_in_a_few() {
    let desk = Desk::new();
    desk.begin("run-a", TALK, "α", None);
    let failed = |tool: String, code: String| json!({"phase": "inside_result", "turn": 1, "parent": "c", "inside": 1, "tool": tool, "ok": false, "code": code, "ms": 1});
    desk.status("run-a", failed("read".into(), "ERR_FILE_MISSING".into()));
    for number in 0..2_000 {
        let name = format!("{number:0>60}");
        desk.status("run-a", failed(format!("t{name}"), format!("E{name}")));
        desk.status(
            "run-a",
            json!({"phase": "retry", "reason": format!("r{name}")}),
        );
        desk.status(
            "run-a",
            json!({"phase": "answer", "refused": format!("E{name}")}),
        );
    }
    desk.end("run-a", "failed", Some("repeated_failure"));
    let page = desk.unread();
    let [run] = page.runs.as_slice() else {
        panic!()
    };
    let told = serde_json::to_string(run).unwrap().len();
    // Fifty of them are a page, and a line holds 4 MiB.
    assert!(told * 50 < 4 << 20, "{told}");
    // Nothing is lost from the numbers.
    assert_eq!(run.steps.iter().map(|step| step.times).sum::<i64>(), 2_001);
    assert_eq!(run.retries.iter().map(|one| one.times).sum::<i64>(), 2_000);
    let refused = run.refused_answers.iter().map(|one| one.times);
    assert_eq!(refused.sum::<i64>(), 2_000);
    let read = run.steps.iter().find(|step| step.tool == "read").unwrap();
    assert!(read.is_last);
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

/// A person who runs the same command twice has asked nobody for the same thing twice, and a task after it follows no words.
#[test]
fn a_command_of_the_person_is_no_request() {
    let desk = Desk::new();
    for talk in ["talk-two", "talk-three", "talk-four", "talk-five"] {
        desk.session(talk, Surface::Tui);
    }
    desk.commanded("cmd-a", "talk-two", "npm test");
    desk.commanded("cmd-b", "talk-two", "npm test");
    desk.done("run-a", "talk-two", "Φτιάξε την αναφορά");
    desk.done("run-b", "talk-three", "Φτιάξε την αναφορά");
    // A person can write the same words to a model, and with the shell alone. Those are requests.
    desk.done("run-c", "talk-four", "! npm test");
    desk.done("run-d", TALK, "! npm test");
    desk.with_the_shell_alone("run-e", "talk-five", "npm test", "-");
    let page = desk.unread();
    let same: Vec<_> = page
        .runs
        .iter()
        .map(|run| (run.run_id.as_str(), run.same_request_as.as_deref()))
        .collect();
    assert_eq!(
        same,
        [
            ("cmd-a", None),
            ("cmd-b", None),
            ("run-a", None),
            ("run-b", Some("run-a")),
            ("run-c", None),
            ("run-d", Some("run-c")),
            ("run-e", Some("run-c")),
        ]
    );
}

/// Nobody has asked for `Rewind of run …` with words. What is said after it is still no follow-up of it, when nothing was said before.
#[test]
fn a_rewind_is_no_request_and_no_words_come_from_it() {
    let desk = Desk::new();
    for talk in ["talk-two", "talk-three", "talk-four"] {
        desk.session(talk, Surface::Tui);
    }
    // A copy of a conversation with the files of an earlier turn begins with a rewind.
    desk.rewound("back-a", "talk-two", "run-x");
    desk.rewound("back-b", "talk-three", "run-x");
    desk.done("run-a", "talk-two", "Φτιάξε την αναφορά");
    desk.done("run-b", "talk-four", "Φτιάξε την αναφορά");
    // A person can write the same words. That is a request.
    desk.done("run-c", TALK, "Rewind of run run-x");
    let page = desk.unread();
    let same: Vec<_> = page
        .runs
        .iter()
        .map(|run| (run.run_id.as_str(), run.same_request_as.as_deref()))
        .collect();
    assert_eq!(
        same,
        [
            ("back-a", None),
            ("back-b", None),
            ("run-a", None),
            ("run-b", Some("run-a")),
            ("run-c", None),
        ]
    );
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
        json!({"tool": 5, "ok": "yes", "failure_key": 5}),
    );
    // Half a line, as a broken disk leaves it.
    desk.status("run-a", json!({"phase": "request"}));
    desk.event("run-a", RunEventType::Error, json!({"message": "x"}));
    desk.end("run-a", "succeeded", None);
    desk.ledger()
        .write(|tx| {
            tx.execute("UPDATE stream_events SET payload_json = '{\"payload\": 3}' WHERE event_type = 'tool_start'", [])?;
            tx.execute(
                "UPDATE stream_events SET payload_json = '{\"payload' WHERE payload_json LIKE '%request%' OR payload_json LIKE '%message%'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    let run = desk.only();
    assert_eq!(run.turns, 0);
    assert_eq!(run.retries[0].code, "other");
    let told: Vec<(&str, Option<&str>, i64)> = run
        .steps
        .iter()
        .map(|step| (step.tool.as_str(), step.code.as_deref(), step.total_ms))
        .collect();
    assert_eq!(told, [("bash", None, 0), ("other", Some("other"), 0)]);
}

/// Nobody can read any more what was asked for and what it cost. The page goes on all the same.
#[test]
fn a_run_with_a_damaged_contract_or_receipt_blocks_nobody() {
    let desk = Desk::new();
    desk.done("run-a", TALK, "α");
    desk.done("run-b", TALK, "β");
    desk.ledger()
        .write(|tx| {
            tx.execute("UPDATE runs SET contract_json = '{\"goal', receipt_json = '{\"usage' WHERE run_id = 'run-a'", [])?;
            Ok(())
        })
        .unwrap();
    let page = desk.unread();
    assert_eq!(ids(&page), ["run-a", "run-b"]);
    let [run, _] = page.runs.as_slice() else {
        panic!()
    };
    // The conversation still says how it was meant.
    assert_eq!(
        (run.mode.as_str(), run.state.as_str()),
        ("ask", "succeeded")
    );
    assert_eq!((run.prompt_tokens, run.wall_ms), (None, None));
    assert!(run.checks.is_empty() && run.same_request_as.is_none());
    desk.keep(&page, vec![]);
}
