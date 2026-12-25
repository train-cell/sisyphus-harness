//! Live events of a run (Appendix C): each subscriber gets the committed events of its own run once, in order,
//! with no gap, through a reconnect and a restart of the kernel. A subscriber that is too far behind, or whose
//! cursor has expired, gets a typed `run.reset` with a snapshot and the cursor of the same commit. A subscribed
//! connection gets `kernel.keepalive` every 30 seconds, and a stale token is refused and closed.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use std::sync::Arc;
use std::time::{Duration, Instant};

use common::{Client, Home, start};
use harness_ledger::Ledger;
use harness_ledger::clock::SystemClock;
use harness_ledger::ids::RandomIds;
use harness_ledger::runs::{self, EventDraft, RunEventRequest};
use harness_protocol::contracts_generated::run_generated::RunEventType;
use serde_json::{Value, json};

const EVENTS: i64 = 1000;

/// A task contract for one run, from the example file that the run tests use.
fn contract(run: &str) -> Value {
    let mut value: Value = serde_json::from_str(include_str!(
        "../../../schemas/examples/run/good/task-contract-question-without-git.json"
    ))
    .expect("the example is JSON");
    let mut body = value["value"].take();
    body["run_id"] = json!(run);
    body["project"]["project_id"] = json!("proj-alpha");
    body
}

fn owner(home: &Home) -> Client {
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    owner
}

fn ledger_of(home: &Home) -> Ledger {
    Ledger::open(
        &home.path().join("state").join("ledger.sqlite"),
        Arc::new(SystemClock),
        Arc::new(RandomIds),
    )
    .expect("the ledger opens beside the kernel")
}

/// A session and runs submitted through the socket, each with its lease taken (epoch 1), ready for events.
fn world(home: &Home, runs_wanted: &[&str]) -> Ledger {
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    let created = system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    assert!(created.get("result").is_some(), "session: {created}");
    let mut owner = owner(home);
    for run in runs_wanted {
        let made = owner.call(
            "run.submit",
            json!({"command_id": format!("cmd-{run}"), "contract": contract(run)}),
        );
        assert!(made.get("result").is_some(), "submit {run}: {made}");
    }
    let ledger = ledger_of(home);
    for run in runs_wanted {
        let lease = runs::take_lease(&ledger, run).expect("the lease is taken");
        assert_eq!(lease.lease_epoch, 1);
    }
    ledger
}

fn append(ledger: &Ledger, run: &str, text: &str) {
    runs::append_event(
        ledger,
        &RunEventRequest {
            key: None,
            run_id: run.into(),
            lease_epoch: 1,
            draft: EventDraft {
                event_type: RunEventType::TokenDelta,
                payload: json!({"text": text}),
                handle: None,
                correlation_id: None,
            },
            next_state: None,
            state_reason: None,
            effects: Vec::new(),
        },
    )
    .expect("the event is committed");
}

/// `count` events of token text in one commit. Each commit waits for the drive, so events that only have to be there are not
/// written one by one.
fn append_many(ledger: &Ledger, run: &str, count: usize) {
    let text = "ω".repeat(count * harness_ledger::stream::FRAME_CODE_POINTS);
    let written = harness_ledger::stream::append_text(ledger, run, 1, &text);
    assert_eq!(written.expect("the text is committed").value, count);
}

/// One subscriber of a run: it keeps the sequence numbers it has seen, and reconnects from its cursor when the
/// connection ends.
struct Subscriber {
    run: &'static str,
    cursor: i64,
    seen: Vec<i64>,
    resets: Vec<i64>,
    client: Option<Client>,
}

impl Subscriber {
    fn new(run: &'static str) -> Self {
        Self {
            run,
            cursor: 0,
            seen: Vec::new(),
            resets: Vec::new(),
            client: None,
        }
    }

    fn connect(&mut self, home: &Home) {
        let mut client = owner(home);
        let answer = client.call(
            "run.events",
            json!({"run_id": self.run, "after_seq": self.cursor, "follow": true}),
        );
        assert!(
            answer.get("result").is_some(),
            "follow {}: {answer}",
            self.run
        );
        if let Some(events) = answer["result"]["events"].as_array() {
            for event in events {
                self.take(event["run_seq"].as_i64().expect("a sequence number"));
            }
        }
        self.client = Some(client);
    }

    fn take(&mut self, seq: i64) {
        assert!(
            seq > self.cursor,
            "no duplicate and no going back: {seq} after {}",
            self.cursor
        );
        self.seen.push(seq);
        self.cursor = seq;
    }

    /// Reads notifications until the cursor reaches `target`, reconnecting when the connection ends.
    fn read_until(&mut self, home: &Home, target: i64, budget: Duration) {
        let deadline = Instant::now() + budget;
        while self.cursor < target {
            assert!(
                Instant::now() < deadline,
                "{} stalled at {} of {target}",
                self.run,
                self.cursor
            );
            if self.client.is_none() {
                self.connect(home);
                continue;
            }
            let Some(text) = self.client.as_mut().and_then(Client::read_raw) else {
                self.client = None;
                continue;
            };
            let message: Value = serde_json::from_str(&text).expect("JSON");
            match message["method"].as_str() {
                Some("run.event") => {
                    assert_eq!(
                        message["params"]["run_id"],
                        json!(self.run),
                        "nothing of the other run: {message}"
                    );
                    self.take(
                        message["params"]["run_seq"]
                            .as_i64()
                            .expect("a sequence number"),
                    );
                }
                Some("run.reset") => {
                    let cursor = message["params"]["cursor"]
                        .as_i64()
                        .expect("a reset cursor");
                    assert_eq!(
                        message["params"]["snapshot"]["last_seq"],
                        json!(cursor),
                        "snapshot and cursor agree"
                    );
                    self.resets.push(cursor);
                    self.cursor = cursor;
                }
                _ => {}
            }
        }
    }
}

#[test]
fn five_subscribers_see_every_event_of_their_run_once_through_a_reconnect_and_a_restart() {
    const BATCH: i64 = 50;
    let home = Home::new();
    let mut kernel = start(&home);
    let ledger = world(&home, &["run-a", "run-b"]);
    let mut subscribers = vec![
        Subscriber::new("run-a"),
        Subscriber::new("run-a"),
        Subscriber::new("run-a"),
        Subscriber::new("run-b"),
        Subscriber::new("run-b"),
    ];
    for subscriber in &mut subscribers {
        subscriber.connect(&home);
    }
    let began = Instant::now();
    let mut head = 0;
    while head < EVENTS {
        for index in head..head + BATCH {
            append(&ledger, "run-a", &format!("a{index}"));
            append(&ledger, "run-b", &format!("b{index}"));
        }
        head += BATCH;
        for (position, subscriber) in subscribers.iter_mut().enumerate() {
            // The fifth subscriber is a slow reader: it reads only every fourth batch, so it lags but stays
            // inside the bound and must not lose anything.
            if position == 4 && (head / BATCH) % 4 != 0 {
                continue;
            }
            if head == 500 && position == 1 {
                // A reconnect in the middle of the run: the connection ends, and the next read asks again.
                subscriber.client = None;
            }
            subscriber.read_until(&home, head, Duration::from_secs(60));
        }
        if head == 700 {
            // A restart of the kernel in the middle of the run: every connection ends, and each subscriber asks
            // again from its own cursor.
            kernel.stop();
            kernel = start(&home);
        }
    }
    assert!(
        began.elapsed() < Duration::from_secs(300),
        "the writer was not held back by the subscribers"
    );
    for subscriber in &mut subscribers {
        subscriber.read_until(&home, EVENTS, Duration::from_secs(60));
    }
    for subscriber in &subscribers {
        assert!(
            subscriber.resets.is_empty(),
            "{}: no subscriber lagged past the bound",
            subscriber.run
        );
        let expected: Vec<i64> = (1..=EVENTS).collect();
        assert_eq!(
            subscriber.seen, expected,
            "{}: every event once, in order",
            subscriber.run
        );
    }
}

#[test]
fn a_subscriber_too_far_behind_gets_a_reset_with_a_snapshot_and_then_the_rest() {
    let home = Home::new();
    let _kernel = start(&home);
    let ledger = world(&home, &["run-lag"]);
    append_many(&ledger, "run-lag", 1500);
    let mut client = owner(&home);
    let answer = client.call(
        "run.events",
        json!({"run_id": "run-lag", "after_seq": 0, "follow": true}),
    );
    assert!(answer.get("result").is_some(), "{answer}");
    let mut reset: Option<Value> = None;
    for _ in 0..50 {
        let message = client.read_message();
        if message["method"] == json!("run.reset") {
            reset = Some(message);
            break;
        }
    }
    let reset = reset.expect("a reset comes before any event of a subscriber this far behind");
    assert_eq!(reset["params"]["cursor"], json!(1500), "{reset}");
    assert_eq!(
        reset["params"]["snapshot"]["last_seq"],
        json!(1500),
        "{reset}"
    );
    append(&ledger, "run-lag", "after");
    let next = client.read_message();
    assert_eq!(next["method"], json!("run.event"), "{next}");
    assert_eq!(
        next["params"]["run_seq"],
        json!(1501),
        "the rest follows the reset without a gap"
    );
}

#[test]
fn a_cursor_whose_events_were_expired_gets_a_reset_in_the_answer() {
    let home = Home::new();
    let _kernel = start(&home);
    let ledger = world(&home, &["run-exp"]);
    append_many(&ledger, "run-exp", 300);
    drop(ledger);
    let connection =
        rusqlite::Connection::open(home.path().join("state").join("ledger.sqlite")).unwrap();
    connection
        .execute(
            "DELETE FROM stream_events WHERE run_id = 'run-exp' AND run_seq <= 200",
            [],
        )
        .unwrap();
    drop(connection);
    let mut client = owner(&home);
    let answer = client.call("run.events", json!({"run_id": "run-exp", "after_seq": 50}));
    assert_eq!(answer["result"]["reset"]["cursor"], json!(300), "{answer}");
    assert_eq!(
        answer["result"]["reset"]["snapshot"]["last_seq"],
        json!(300),
        "{answer}"
    );
    assert_eq!(
        answer["result"]["events"],
        json!([]),
        "the reset carries no old events: {answer}"
    );
}

#[test]
fn a_subscribed_connection_gets_a_keepalive_every_thirty_seconds() {
    let home = Home::new();
    let _kernel = start(&home);
    let _ledger = world(&home, &["run-keep"]);
    let mut client = owner(&home);
    client.wait_up_to(Duration::from_secs(60));
    let answer = client.call(
        "run.events",
        json!({"run_id": "run-keep", "after_seq": 0, "follow": true}),
    );
    assert!(answer.get("result").is_some(), "{answer}");
    let started = Instant::now();
    let keepalive = loop {
        let message = client.read_message();
        if message["method"] == json!("kernel.keepalive") {
            break started.elapsed();
        }
        assert!(
            started.elapsed() < Duration::from_secs(60),
            "no keep-alive in a minute"
        );
    };
    assert!(
        keepalive >= Duration::from_secs(29),
        "the keep-alive comes every 30 seconds, not sooner: {keepalive:?}"
    );
}

#[test]
fn a_stale_token_on_a_subscribed_connection_is_refused_and_the_connection_closes() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    let created = system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    assert!(created.get("result").is_some(), "{created}");
    let mut owner = owner(&home);
    let made = owner.call(
        "run.submit",
        json!({"command_id": "cmd-stale", "contract": contract("run-stale")}),
    );
    let token = made["result"]["run_token"]
        .as_str()
        .expect("a run token")
        .to_owned();
    let mut worker = Client::connect(&home.socket());
    worker.handshake(Some(&token));
    let answer = worker.call(
        "run.events",
        json!({"run_id": "run-stale", "after_seq": 0, "follow": true}),
    );
    assert!(
        answer.get("result").is_some(),
        "the worker follows its run: {answer}"
    );
    let ledger = ledger_of(&home);
    runs::take_lease(&ledger, "run-stale").expect("a new worker takes the lease");
    let refused = loop {
        match worker.read_raw() {
            Some(text) => {
                let message: Value = serde_json::from_str(&text).expect("JSON");
                if message.get("error").is_some() {
                    break message;
                }
            }
            None => panic!("the connection closed without saying why"),
        }
    };
    assert_eq!(
        refused["error"]["data"]["code"],
        json!("ERR_STALE_LEASE"),
        "{refused}"
    );
    assert!(
        worker.read_raw().is_none(),
        "the connection is closed after the refusal"
    );
}
