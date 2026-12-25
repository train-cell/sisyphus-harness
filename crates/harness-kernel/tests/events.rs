//! `run.events` with cursors and `follow`, the reconnect rule, twenty clients at once, and the ends of a run
//! (`run.cancel`, `run.receipt`, `run.resume`). Runs are written through the ledger file that the kernel
//! also opens (WAL), so that a test controls the order of the writes.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::work::until_lost;
use common::{Client, Home, start};
use harness_ledger::runs::{EventDraft, RunEventRequest};
use harness_ledger::{Ledger, RandomIds, SystemClock};
use harness_protocol::contracts_generated::run_generated::RunState;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

const EXAMPLE_CONTRACT: &str =
    include_str!("../../../schemas/examples/run/good/task-contract-question-without-git.json");

fn contract(run_id: &str) -> Value {
    let mut value: Value = serde_json::from_str(EXAMPLE_CONTRACT).expect("the example is JSON");
    let mut body = value["value"].take();
    body["run_id"] = json!(run_id);
    body["project"]["project_id"] = json!("proj-alpha");
    body["deadline_utc"] = json!(
        (OffsetDateTime::now_utc() + time::Duration::hours(1))
            .format(&Rfc3339)
            .expect("the time formats")
    );
    body
}

fn owner(home: &Home) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token("owner.token")));
    client
}

/// The session `sess-7` and one run for each ID, created through the system token.
fn world(home: &Home, runs: &[&str]) -> Client {
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    let created = system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    assert!(created.get("result").is_some(), "session: {created}");
    let mut client = owner(home);
    for (index, run) in runs.iter().enumerate() {
        let answer = client.call(
            "run.submit",
            json!({"command_id": format!("cmd-{run}-{index}"), "contract": contract(run)}),
        );
        assert!(answer.get("result").is_some(), "submit {run}: {answer}");
    }
    client
}

fn ledger(home: &Home) -> Ledger {
    Ledger::open(
        &home.path().join("state").join("ledger.sqlite"),
        Arc::new(SystemClock),
        Arc::new(RandomIds),
    )
    .expect("the ledger opens beside the kernel")
}

/// Appends one status event to a run and returns its sequence number.
fn append(ledger: &Ledger, run_id: &str, text: &str, next_state: Option<RunState>) -> i64 {
    let request = RunEventRequest {
        key: None,
        run_id: run_id.to_owned(),
        lease_epoch: 0,
        draft: EventDraft {
            event_type: serde_json::from_value(json!("status")).expect("a known event type"),
            payload: json!({"text": text}),
            handle: None,
            correlation_id: None,
        },
        next_state,
        state_reason: None,
        effects: Vec::new(),
    };
    harness_ledger::runs::append_event(ledger, &request)
        .expect("the event is appended")
        .value
        .run_seq
}

fn seqs_of(events: &Value) -> Vec<i64> {
    events
        .as_array()
        .expect("events are a list")
        .iter()
        .map(|event| event["run_seq"].as_i64().expect("a sequence number"))
        .collect()
}

/// The next `run.event` notification of a subscriber, skipping answers.
fn next_notification(client: &mut Client) -> Value {
    loop {
        let message = client.read_message();
        if message.get("method").and_then(Value::as_str) == Some("run.event") {
            return message["params"].clone();
        }
    }
}

#[test]
fn events_after_a_cursor_are_the_later_ones_in_order_and_the_page_is_limited() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = world(&home, &["run-cursor"]);
    let writer = ledger(&home);
    for index in 0..5 {
        append(&writer, "run-cursor", &format!("step {index}"), None);
    }
    let all = client.call(
        "run.events",
        json!({"run_id": "run-cursor", "after_seq": 0}),
    );
    let seqs = seqs_of(&all["result"]["events"]);
    assert!(seqs.len() >= 5, "the appended events are answered: {all}");
    assert!(
        seqs.windows(2).all(|pair| pair[1] == pair[0] + 1),
        "no gap in the run: {seqs:?}"
    );
    let cut = seqs[2];
    let later = client.call(
        "run.events",
        json!({"run_id": "run-cursor", "after_seq": cut}),
    );
    assert_eq!(
        seqs_of(&later["result"]["events"]),
        seqs[3..].to_vec(),
        "after the cursor only"
    );
    let page = client.call(
        "run.events",
        json!({"run_id": "run-cursor", "after_seq": 0, "limit": 2}),
    );
    assert_eq!(
        seqs_of(&page["result"]["events"]),
        seqs[..2].to_vec(),
        "the limit is kept"
    );
    assert_eq!(page["result"]["last_seq"], json!(seqs[1]));
    let zero = client.call("run.events", json!({"run_id": "run-cursor", "limit": 0}));
    assert_eq!(
        zero["error"]["code"],
        json!(-32602),
        "a limit of zero is refused: {zero}"
    );
    let negative = client.call(
        "run.events",
        json!({"run_id": "run-cursor", "after_seq": -1}),
    );
    assert_eq!(
        negative["error"]["code"],
        json!(-32602),
        "a negative cursor is refused: {negative}"
    );
}

#[test]
fn a_follower_gets_each_later_event_once_and_in_order() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = world(&home, &["run-follow"]);
    let start_at = client.call(
        "run.events",
        json!({"run_id": "run-follow", "follow": true}),
    );
    let mut expected = seqs_of(&start_at["result"]["events"]);
    let writer = ledger(&home);
    for index in 0..4 {
        expected.push(append(
            &writer,
            "run-follow",
            &format!("live {index}"),
            None,
        ));
    }
    let mut seen = seqs_of(&start_at["result"]["events"]);
    while seen.len() < expected.len() {
        let event = next_notification(&mut client);
        assert_eq!(event["run_id"], json!("run-follow"));
        seen.push(event["run_seq"].as_i64().expect("a sequence number"));
    }
    assert_eq!(seen, expected, "each event once, in order");
}

#[test]
fn a_reconnecting_subscriber_sees_no_gap_and_no_duplicate_while_another_run_writes() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut first = world(&home, &["run-a", "run-b"]);
    let writer = ledger(&home);
    let mut a_seqs: Vec<i64> = Vec::new();
    let initial = first.call("run.events", json!({"run_id": "run-a", "follow": true}));
    a_seqs.extend(seqs_of(&initial["result"]["events"]));
    for index in 0..3 {
        a_seqs.push(append(&writer, "run-a", &format!("a {index}"), None));
    }
    // The first subscriber reads what it has been sent, then drops the connection.
    let before_drop = a_seqs.len();
    let mut seen = a_seqs.clone();
    while seen.len() < before_drop {
        seen.push(
            next_notification(&mut first)["run_seq"]
                .as_i64()
                .expect("a sequence"),
        );
    }
    let cursor = *seen.last().expect("some events were seen");
    drop(first);
    // Another run writes while the subscriber is away; run A writes too.
    for index in 0..3 {
        append(&writer, "run-b", &format!("b {index}"), None);
        a_seqs.push(append(&writer, "run-a", &format!("a later {index}"), None));
    }
    // The second subscriber asks from its cursor.
    let mut second = owner(&home);
    let resumed = second.call(
        "run.events",
        json!({"run_id": "run-a", "after_seq": cursor, "follow": true}),
    );
    let mut got = seqs_of(&resumed["result"]["events"]);
    let mut last = got.last().copied().unwrap_or(cursor);
    while got.len() + seen.len() < a_seqs.len() {
        let event = next_notification(&mut second);
        assert_eq!(
            event["run_id"],
            json!("run-a"),
            "run B's events never reach run A's subscriber"
        );
        last = event["run_seq"].as_i64().expect("a sequence");
        got.push(last);
    }
    let _ = last;
    let mut combined = seen.clone();
    combined.extend(got);
    assert_eq!(
        combined, a_seqs,
        "no gap and no duplicate across the reconnect"
    );
}

#[test]
fn twenty_clients_at_once_each_get_every_answer() {
    let home = Home::new();
    let _kernel = start(&home);
    let socket = home.socket();
    let token = home.token("owner.token");
    let handles: Vec<_> = (0..20)
        .map(|_| {
            let socket = socket.clone();
            let token = token.clone();
            std::thread::spawn(move || {
                let mut client = Client::connect(&socket);
                client.handshake(Some(&token));
                (0..10)
                    .filter(|_| {
                        client.call("kernel.ping", json!({}))["result"]["pong"] == json!(true)
                    })
                    .count()
            })
        })
        .collect();
    let answered: usize = handles
        .into_iter()
        .map(|h| h.join().expect("the thread ends"))
        .sum();
    assert_eq!(answered, 200, "every call of every client is answered");
}

#[test]
fn a_run_is_cancelled_once_and_its_receipt_appears_after_the_end() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = world(&home, &["run-cancel"]);
    let before = client.call("run.receipt", json!({"run_id": "run-cancel"}));
    assert!(
        before["result"]["receipt"].is_null(),
        "no receipt while the run goes: {before}"
    );
    let request =
        json!({"command_id": "cmd-stop", "run_id": "run-cancel", "reason": "user_cancelled"});
    let first = client.call("run.cancel", request.clone());
    let second = client.call("run.cancel", request);
    assert_eq!(
        first["result"], second["result"],
        "a repeat answers the same run"
    );
    assert_eq!(
        first["result"]["run"]["state"],
        json!("cancelled"),
        "answer {first}"
    );
    let receipt = client.call("run.receipt", json!({"run_id": "run-cancel"}));
    assert_eq!(
        receipt["result"]["receipt"]["terminal_state"],
        json!("cancelled"),
        "receipt {receipt}"
    );
    let other = client.call(
        "run.cancel",
        json!({"command_id": "cmd-stop", "run_id": "run-cancel", "reason": "repeated_failure"}),
    );
    assert_eq!(
        other["error"]["code"],
        json!(-32002),
        "other content for the same command conflicts: {other}"
    );
}

#[test]
fn a_waiting_run_resumes_to_queued_once_per_command() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = world(&home, &["run-wait"]);
    let writer = ledger(&home);
    append(&writer, "run-wait", "queued", Some(RunState::Queued));
    append(&writer, "run-wait", "running", Some(RunState::Running));
    append(
        &writer,
        "run-wait",
        "need an answer",
        Some(RunState::WaitingInput),
    );
    // Whoever submitted the run still has time to connect as its worker.
    let first = until_lost(|| {
        client.call(
            "run.resume",
            json!({"command_id": "cmd-go", "run_id": "run-wait"}),
        )
    });
    let second = client.call(
        "run.resume",
        json!({"command_id": "cmd-go", "run_id": "run-wait"}),
    );
    assert_eq!(
        first["result"]["run"]["state"],
        json!("queued"),
        "answer {first}"
    );
    assert_eq!(first["result"], second["result"]);
    let again = client.call(
        "run.resume",
        json!({"command_id": "cmd-again", "run_id": "run-wait"}),
    );
    assert_eq!(
        again["error"]["code"],
        json!(-32002),
        "a queued run cannot resume again: {again}"
    );
}

#[test]
fn a_worker_may_follow_its_run_but_not_end_it() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = world(&home, &["run-own"]);
    let made = client.call(
        "run.submit",
        json!({"command_id": "cmd-own-2", "contract": contract("run-own-2")}),
    );
    let token = made["result"]["run_token"]
        .as_str()
        .expect("a run token")
        .to_owned();
    let mut worker = Client::connect(&home.socket());
    worker.handshake(Some(&token));
    let refused = worker.call(
        "run.cancel",
        json!({"command_id": "cmd-w", "run_id": "run-own-2", "reason": "x"}),
    );
    assert_eq!(
        refused["error"]["code"],
        json!(-32001),
        "a worker cannot end a run: {refused}"
    );
    let events = worker.call("run.events", json!({"run_id": "run-own-2"}));
    assert!(
        events.get("result").is_some(),
        "a worker reads its own run: {events}"
    );
    let _ = Duration::from_millis(1);
}

#[test]
fn a_cancel_note_is_free_text_kept_in_the_event_and_the_kernel_sets_the_reason() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = world(&home, &["run-note", "run-sys", "run-long"]);
    let note = "Ακύρωση από τον χρήστη, επειδή άλλαξε η ανάγκη";
    let cancelled = client.call(
        "run.cancel",
        json!({"command_id": "cmd-note", "run_id": "run-note", "reason": note}),
    );
    assert_eq!(
        cancelled["result"]["run"]["state"],
        json!("cancelled"),
        "{cancelled}"
    );
    let receipt = client.call("run.receipt", json!({"run_id": "run-note"}));
    assert_eq!(
        receipt["result"]["receipt"]["state_reason"],
        json!("user_cancelled"),
        "the kernel sets the typed reason from the owner: {receipt}"
    );
    let events = client.call("run.events", json!({"run_id": "run-note", "after_seq": 0}));
    let kept = events["result"]["events"]
        .as_array()
        .expect("events")
        .iter()
        .any(|event| event["payload"]["cancel_note"] == json!(note));
    assert!(kept, "the note is kept in the event: {events}");

    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    let by_system = system.call(
        "run.cancel",
        json!({"command_id": "cmd-sys", "run_id": "run-sys", "reason": "ο χρόνος έληξε"}),
    );
    assert_eq!(
        by_system["result"]["run"]["state"],
        json!("cancelled"),
        "{by_system}"
    );
    let system_receipt = system.call("run.receipt", json!({"run_id": "run-sys"}));
    assert_eq!(
        system_receipt["result"]["receipt"]["state_reason"],
        json!("system_cancelled")
    );

    for text in [String::new(), "α".repeat(501)] {
        let refused = client.call(
            "run.cancel",
            json!({"command_id": "cmd-long", "run_id": "run-long", "reason": text}),
        );
        assert_eq!(
            refused["error"]["data"]["code"],
            json!("ERR_SCHEMA_LENGTH"),
            "{refused}"
        );
        assert!(
            refused["error"]["message"]
                .as_str()
                .is_some_and(|m| m.contains("/reason")),
            "{refused}"
        );
    }
    let state = client.call("run.get", json!({"run_id": "run-long"}));
    assert_eq!(
        state["result"]["state"],
        json!("accepted"),
        "a refused cancel changed nothing"
    );
}

/// A cancelled run's receipt, as `run.receipt` returns it through the socket, passes the rule that a receipt which
/// did not succeed has a state reason (the carried rule of `harness_kernel::rules::CARRIED`).
#[test]
fn a_cancelled_runs_receipt_through_the_socket_passes_its_rule() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = world(&home, &["run-rule"]);
    let cancelled = client.call(
        "run.cancel",
        json!({"command_id": "cmd-rule", "run_id": "run-rule", "reason": "μη αναγκαία"}),
    );
    assert_eq!(
        cancelled["result"]["run"]["state"],
        json!("cancelled"),
        "{cancelled}"
    );
    let read = client.call("run.receipt", json!({"run_id": "run-rule"}));
    let receipt = &read["result"]["receipt"];
    assert!(
        harness_kernel::rules::check("ResultReceipt", receipt).is_ok(),
        "the receipt the socket returns passes the rule: {read}"
    );
}

/// The kinds of the `run.event` notifications that a follower reads, until its run ends.
fn read_until_terminal(follower: &mut Client) -> Vec<String> {
    let mut kinds = Vec::new();
    loop {
        let event = next_notification(follower);
        let kind = event["event_type"]
            .as_str()
            .expect("an event type")
            .to_owned();
        let ends = matches!(kind.as_str(), "done" | "error");
        kinds.push(kind);
        if ends {
            return kinds;
        }
    }
}

#[test]
fn a_follower_of_a_cancelled_run_stops_at_its_terminal_event_and_gets_nothing_after_it() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = world(&home, &["run-ends"]);
    let mut follower = Client::connect(&home.socket());
    follower.handshake(Some(&home.token("owner.token")));
    let started = follower.call("run.events", json!({"run_id": "run-ends", "follow": true}));
    assert!(started.get("result").is_some(), "follow starts: {started}");
    let cancelled = client.call(
        "run.cancel",
        json!({"command_id": "cmd-end", "run_id": "run-ends", "reason": "stop now"}),
    );
    assert!(cancelled.get("result").is_some(), "cancel: {cancelled}");
    let kinds = read_until_terminal(&mut follower);
    assert_eq!(
        kinds.last().map(String::as_str),
        Some("error"),
        "the terminal event ends it: {kinds:?}"
    );
    assert_eq!(
        kinds
            .iter()
            .filter(|kind| *kind == "error" || *kind == "done")
            .count(),
        1,
        "one terminal event: {kinds:?}"
    );
    // The kernel sends nothing more for the run; the connection itself still answers.
    // Past one keepalive interval: a subscription would send `kernel.keepalive` here.
    follower.wait_up_to(Duration::from_secs(35));
    assert!(
        follower.read_raw().is_none(),
        "no event after the terminal one"
    );
    let ping = follower.call("kernel.ping", json!({}));
    assert_eq!(
        ping["result"]["pong"],
        json!(true),
        "the connection still answers: {ping}"
    );
}

#[test]
fn a_follow_of_a_run_that_has_ended_is_answered_with_its_terminal_event_and_follows_nothing() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut client = world(&home, &["run-over"]);
    let cancelled = client.call(
        "run.cancel",
        json!({"command_id": "cmd-over", "run_id": "run-over", "reason": "stop now"}),
    );
    assert!(cancelled.get("result").is_some(), "cancel: {cancelled}");
    let mut late = Client::connect(&home.socket());
    late.handshake(Some(&home.token("owner.token")));
    let answer = late.call(
        "run.events",
        json!({"run_id": "run-over", "after_seq": 0, "follow": true}),
    );
    let events = answer["result"]["events"]
        .as_array()
        .expect("the events of the run");
    assert_eq!(
        events.last().map(|event| event["event_type"].clone()),
        Some(json!("error")),
        "the terminal event is the last one of the answer: {answer}"
    );
    // Past one keepalive interval: a subscription would send `kernel.keepalive` here.
    late.wait_up_to(Duration::from_secs(35));
    assert!(
        late.read_raw().is_none(),
        "a run that has ended is followed by nothing"
    );
}
