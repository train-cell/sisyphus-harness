//! What a page of the observer says when a row of the store is damaged, when a number is very large, and when a project has a long history
//! (plan §10.1 step 1). One bad row costs that row its value. It never costs the page, because the same page would come again for ever.
#![allow(clippy::unwrap_used, clippy::panic)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::desk::{Desk, TALK, ids};
use common::hash_of;
use harness_ledger::observe::{ObservedRun, Unread};
use harness_protocol::contracts_generated::run_generated::Surface;
use serde_json::{Value, json};

/// The largest number that every program reads as the same one.
const SAFE: i64 = 9_007_199_254_740_991;
const REPORT: [&str; 3] = ["make a", "make b", "make c"];

/// A run in a conversation of its own that takes these steps.
fn works(desk: &Desk, run: &str, goal: &str, above: Option<&str>, steps: &[&str]) {
    let talk = format!("talk-{run}");
    desk.session(&talk, Surface::Tui);
    desk.begin(run, &talk, goal, above);
    for (turn, what) in (1..).zip(steps) {
        desk.call(run, turn, ("shell", "bash"), what, None);
    }
    desk.end(run, "succeeded", None);
}

fn first_of(page: &Unread, run: &str) -> (Option<String>, Option<String>) {
    let run = page.runs.iter().find(|seen| seen.run_id == run).unwrap();
    (run.same_request_as.clone(), run.same_work_as.clone())
}

fn told(request: Option<&str>, work: Option<&str>) -> (Option<String>, Option<String>) {
    (request.map(str::to_owned), work.map(str::to_owned))
}

/// Somebody changes the file with another program, which looks at nothing. True when the store took it.
fn damage(desk: &Desk, sql: &str) -> bool {
    let store = rusqlite::Connection::open(desk.file()).unwrap();
    store.pragma_update(None, "foreign_keys", false).unwrap();
    store.execute(sql, []).is_ok_and(|changed| changed > 0)
}

/// A helper asks and works for another run. It began no conversation of a person, and the task tells what became of it.
#[test]
fn a_helper_is_never_the_first_of_its_kind() {
    let desk = Desk::new();
    let find = "Βρες τα τεστ";
    works(&desk, "mine-1", "Φτιάξε την αναφορά", None, &REPORT);
    desk.begin("lead", TALK, "Ένα μεγάλο έργο", None);
    let other = ["go 1", "go 2", "go 3"];
    works(&desk, "helper-1", find, Some("lead"), &other);
    works(&desk, "helper-2", find, Some("lead"), &REPORT);
    works(&desk, "mine-2", find, None, &other);
    let page = desk.unread();
    assert_eq!(first_of(&page, "helper-1"), told(None, None));
    assert_eq!(first_of(&page, "helper-2"), told(None, None));
    assert_eq!(first_of(&page, "mine-2"), told(None, Some("mine-2")));
    desk.keep(&page, vec![]);
    works(&desk, "mine-3", find, None, &REPORT);
    let page = desk.unread();
    assert_eq!(
        first_of(&page, "mine-3"),
        told(Some("mine-2"), Some("mine-1"))
    );
}

/// The parts of one large task are no requests, so they do not push the request of a person out of what is compared.
#[test]
fn two_hundred_helpers_hide_no_request() {
    let desk = Desk::new();
    works(&desk, "mine-1", "Φτιάξε την αναφορά", None, &REPORT);
    desk.begin("lead", TALK, "Ένα μεγάλο έργο", None);
    for number in 0..200 {
        let name = format!("part-{number}");
        works(&desk, &name, &name, Some("lead"), &REPORT);
    }
    desk.end("lead", "succeeded", None);
    while !desk.unread().runs.is_empty() {
        desk.keep(&desk.unread(), vec![]);
    }
    works(&desk, "mine-2", "Φτιάξε την αναφορά", None, &REPORT);
    assert_eq!(
        first_of(&desk.unread(), "mine-2"),
        told(Some("mine-1"), Some("mine-1"))
    );
}

/// Other work lies between the two, and it was read on other pages.
#[test]
fn an_older_request_and_an_older_way_of_working_are_still_known() {
    let desk = Desk::new();
    works(&desk, "mine-1", "Φτιάξε την αναφορά", None, &REPORT);
    for number in 0..5 {
        desk.keep(&desk.unread(), vec![]);
        let steps = [1, 2, 3].map(|step| format!("step {number} {step}"));
        let name = format!("between-{number}");
        works(
            &desk,
            &name,
            &name,
            None,
            &steps.each_ref().map(String::as_str),
        );
    }
    desk.keep(&desk.unread(), vec![]);
    works(&desk, "mine-2", "Φτιάξε την αναφορά", None, &REPORT);
    assert_eq!(
        first_of(&desk.unread(), "mine-2"),
        told(Some("mine-1"), Some("mine-1"))
    );
}

/// The ledger is held while a page is read, and a person can have worked for years. So a page reads a bounded number of events, its own
/// and those of earlier runs together. A way of working that lies behind the bound is told as if it were the first of its kind.
#[test]
fn a_page_reads_a_bounded_number_of_events_of_earlier_runs() {
    let first_when = |earlier: i64, own: i64| {
        let desk = Desk::new();
        works(&desk, "mine-1", "α", None, &REPORT);
        desk.keep(&desk.unread(), vec![]);
        works(&desk, "mine-2", "β", None, &REPORT);
        for (run, events) in [("mine-1", earlier), ("mine-2", own)] {
            let sql = format!(
                "UPDATE stream_events SET run_seq = {events} WHERE run_id = '{run}' AND event_type = 'done'"
            );
            assert!(damage(&desk, &sql));
        }
        first_of(&desk.unread(), "mine-2").1.unwrap()
    };
    assert_eq!(first_when(30_000, 100), "mine-1");
    assert_eq!(first_when(70_000, 100), "mine-2");
    // The run itself counts too.
    assert_eq!(first_when(30_000, 50_000), "mine-2");
    // A very long run is read all the same, and nothing else then.
    assert_eq!(first_when(100, 900_000), "mine-2");
}

/// One very long run is passed over, and the others of its kind are still compared.
#[test]
fn a_very_long_run_hides_no_other_one() {
    let desk = Desk::new();
    works(&desk, "mine-1", "α", None, &REPORT);
    works(&desk, "long", "β", None, &["go 1", "go 2", "go 3"]);
    desk.keep(&desk.unread(), vec![]);
    assert!(damage(
        &desk,
        "UPDATE stream_events SET run_seq = 900000 WHERE run_id = 'long' AND event_type = 'done'"
    ));
    works(&desk, "mine-2", "γ", None, &REPORT);
    assert_eq!(
        first_of(&desk.unread(), "mine-2").1.as_deref(),
        Some("mine-1")
    );
}

/// Each number fits, and their sum does not. The kernel would refuse its own answer.
#[test]
fn a_sum_that_no_program_reads_exactly_is_unknown() {
    let desk = Desk::new();
    let inside = |ms: i64| json!({"phase": "inside_result", "turn": 1, "parent": "c", "inside": 1, "tool": "grep", "ok": true, "ms": ms});
    desk.begin("run-a", TALK, "α", None);
    desk.status("run-a", inside(SAFE));
    desk.status("run-a", inside(SAFE));
    desk.end_with("run-a", "succeeded", None, [SAFE, 1, SAFE]);
    desk.begin("run-b", TALK, "β", None);
    desk.status("run-b", inside(-5));
    desk.status("run-b", inside(7));
    desk.end_with("run-b", "succeeded", None, [SAFE - 1, 1, 0]);
    let page = desk.unread();
    let [large, fits] = page.runs.as_slice() else {
        panic!()
    };
    let tokens = |run: &ObservedRun| (run.prompt_tokens, run.cached_tokens, run.completion_tokens);
    assert_eq!(tokens(large), (None, Some(1), Some(SAFE)));
    assert_eq!(tokens(fits), (Some(SAFE), Some(1), Some(0)));
    let times = |run: &ObservedRun| (run.steps[0].total_ms, run.steps[0].longest_ms);
    assert_eq!(times(large), (SAFE, SAFE));
    assert_eq!(times(fits), (7, 7));
}

/// A worker chooses these words, and a digest or a sentence with lines between its words has the letters of a code.
#[test]
fn a_reason_and_a_tool_of_a_script_have_to_look_like_names() {
    let digest = format!("a{}", &hash_of("ήλιος 77")[1..]);
    let sentence = "my_phone_is_6900000000";
    for hostile in [digest.as_str(), sentence, "Ο κωδικός μου"] {
        let desk = Desk::new();
        desk.begin("run-a", TALK, "α", None);
        desk.status("run-a", json!({"phase": "retry", "reason": hostile}));
        desk.status(
            "run-a",
            json!({"phase": "retry", "reason": "provider_timeout"}),
        );
        // Also when it names a call that has begun.
        desk.call("run-a", 1, ("code", "code"), "α", None);
        for tool in [hostile, "read"] {
            desk.status("run-a", json!({"phase": "inside_result", "turn": 1, "call": 0, "tool": tool, "ok": true, "ms": 1}));
        }
        // The ledger itself refuses every other form of this one.
        desk.end("run-a", "failed", Some(&digest));
        let run = desk.only();
        let said = serde_json::to_string(&run).unwrap();
        assert!(!said.contains(hostile) && !said.contains(&digest), "{said}");
        assert_eq!(run.state_reason.as_deref(), Some("other"));
        let retries: Vec<&str> = run.retries.iter().map(|one| one.code.as_str()).collect();
        assert_eq!(retries, ["other", "provider_timeout"]);
        let tools: Vec<&str> = run.steps.iter().map(|step| step.tool.as_str()).collect();
        assert_eq!(tools, ["code", "other", "read"]);
    }
}

/// What the kernel checks before it gives the answer away: every number is one that every program reads as the same one.
fn assert_can_be_sent(value: &Value, at: &str) {
    match value {
        Value::Array(all) => all.iter().for_each(|one| assert_can_be_sent(one, at)),
        Value::Object(all) => all
            .iter()
            .for_each(|(name, one)| assert_can_be_sent(one, &format!("{at}/{name}"))),
        Value::Number(number) => {
            let fits = number.as_i64().map_or(at.ends_with("cost_usd"), |whole| {
                (0..=SAFE).contains(&whole)
            });
            assert!(fits, "{at} is {number}");
        }
        _ => {}
    }
}

/// Each edit leaves a file that opens, and most of them leave JSON that reads. The run before and the run after are told as always, the page
/// can be kept, and the next one comes.
#[test]
fn a_damaged_row_costs_only_its_own_value() {
    let set = |column: &str, path: &str, value: &str| {
        format!(
            "UPDATE runs SET {column}_json = json_set({column}_json, '$.{path}', {value}) WHERE run_id = 'bad'"
        )
    };
    let row = |change: &str| format!("UPDATE runs SET {change} WHERE run_id = 'bad'");
    let event = |change: &str, kind: &str| {
        format!("UPDATE stream_events SET {change} WHERE run_id = 'bad' AND event_type = '{kind}'")
    };
    let mut edits = vec![
        row("parent_run_id = run_id"),
        row("parent_run_id = run_id, takes_over = 1"),
        row("parent_run_id = 'nobody'"),
        row("session_id = 'nowhere'"),
        row("state_reason = 5"),
        row("state_reason = x'ff00ff'"),
        row("project_id = x'ff00ff'"),
        row("updated_at = x'ff00ff', receipt_json = NULL"),
        row("updated_at = 'x', receipt_json = NULL"),
        event("payload_json = x'ff00ff'", "status"),
        event("payload_json = x'ff00ff'", "tool_result"),
        event("payload_json = '5'", "tool_start"),
        event("ts_utc = x'ff00ff'", "tool_start"),
        event("ts_utc = 'x'", "tool_result"),
        event(
            "payload_json = json_set(payload_json, '$.payload.terminal_state', json('[1]'))",
            "error",
        ),
        "UPDATE sessions SET parent_session_id = 'nowhere' WHERE session_id = 'talk-bad'".into(),
        "UPDATE sessions SET parent_session_id = x'ff00ff' WHERE session_id = 'talk-bad'".into(),
        "UPDATE route_decisions SET language = x'ff00ff', task_class = x'ff00ff', model_id = x'ff00ff' WHERE run_id = 'bad'".into(),
        "UPDATE budget_entries SET cost_usd = 'x' WHERE run_id = 'bad'".into(),
        "UPDATE budget_entries SET cost_usd = -5, tokens = 9223372036854775807 WHERE run_id = 'bad'".into(),
        "UPDATE budget_entries SET tokens = 'x', model_id = x'ff00ff' WHERE run_id = 'bad'".into(),
        "INSERT INTO stream_events (session_id, run_id, run_seq, ts_utc, event_type, payload_json)
         SELECT session_id, run_id, run_seq + 1, ts_utc, event_type, payload_json FROM stream_events
         WHERE run_id = 'bad' AND event_type = 'error'"
            .into(),
    ];
    for column in ["contract", "receipt"] {
        for value in ["'[]'", "'null'", "'5'", "'{\"a'", "x'ff00ff'"] {
            edits.push(row(&format!("{column}_json = {value}")));
        }
    }
    for value in [
        "5",
        "'x'",
        "1.5",
        "-5",
        "9007199254740992",
        "json('[1]')",
        "NULL",
    ] {
        for path in [
            "goal",
            "mode",
            "acceptance_checks",
            "acceptance_checks[0]",
            "acceptance_checks[0].kind",
            "acceptance_checks[0].required",
        ] {
            edits.push(set("contract", path, value));
        }
        for path in [
            "started_utc",
            "finished_utc",
            "usage",
            "usage.input_uncached_tokens",
            "usage.input_cached_tokens",
            "usage.output_tokens",
            "checks",
            "checks[0]",
            "checks[0].check_id",
            "checks[0].outcome",
        ] {
            edits.push(set("receipt", path, value));
        }
    }
    edits.push(set("receipt", "checks[0]", "json('{}')"));
    let mut wrong = Vec::new();
    for edit in &edits {
        let desk = Desk::new();
        for run in ["good", "bad", "after"] {
            desk.session(&format!("talk-{run}"), Surface::Tui);
            desk.begin(run, &format!("talk-{run}"), "Διόρθωσε το test", None);
            desk.decide(run);
            desk.call(run, 1, ("shell", "bash"), "ls", None);
            desk.end(run, "failed", Some("repeated_failure"));
        }
        let mut before = desk.unread();
        assert!(damage(&desk, edit), "the store refuses {edit}");
        let page = match harness_ledger::observe::unread(desk.ledger(), 50) {
            Ok(page) => page,
            Err(error) => {
                wrong.push(format!("{}: {edit}", error.code()));
                continue;
            }
        };
        assert_eq!(ids(&page), ["good", "bad", "after"], "{edit}");
        assert_can_be_sent(&serde_json::to_value(&page).unwrap(), "");
        assert_eq!(page.runs[0], before.runs[0], "{edit}");
        if edit.contains("SET cost_usd") {
            assert_eq!(page.runs[1].cost_usd, None, "nobody knows it: {edit}");
        }
        // Whom the last one is like can have changed. What it did itself has not.
        let last = before.runs.pop().unwrap();
        let like = page.runs[2].same_request_as.clone();
        assert_eq!(
            page.runs[2],
            ObservedRun {
                same_request_as: like,
                ..last
            },
            "{edit}"
        );
        desk.keep(&page, vec![]);
        desk.done("next", TALK, "δ");
        assert_eq!(ids(&desk.unread()), ["next"], "{edit}");
    }
    assert!(
        wrong.is_empty(),
        "{} of {}: {wrong:#?}",
        wrong.len(),
        edits.len()
    );
}

/// Two runs that stand above each other. Without an end the reading connection of the kernel would be held for ever.
#[test]
fn runs_above_each_other_come_to_an_end() {
    let desk = Desk::new();
    for run in ["run-a", "run-b"] {
        desk.done(run, TALK, run);
    }
    for (run, above) in [("run-a", "run-b"), ("run-b", "run-a")] {
        let sql = format!(
            "UPDATE runs SET parent_run_id = '{above}', takes_over = 1 WHERE run_id = '{run}'"
        );
        assert!(damage(&desk, &sql));
    }
    let page = desk.unread();
    assert_eq!(ids(&page), ["run-a", "run-b"]);
    desk.keep(&page, vec![]);
}
