//! What a collector can answer to the spans of a run, and what the kernel makes of it: one outcome, a code of its reason, one try, and no
//! word of what the collector said (plan §15, decision D72). Each collector here is a server of the test on this computer.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::provider::{Provider, answer};
use common::traces::{
    EXPORT, PATH, RUN, home_of, home_to, owner, preview, send, span, spans_in, with_a_turn, write,
    yes_to,
};
use common::work::{ok, submitted, system};
use common::{Home, spawn_with_env, start, wait_for_socket};
use serde_json::{Value, json};
use std::io::Write;
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

/// A word of the collector that nobody may see again.
const SAID: &str = "collector-said-this";

/// What the kernel answers when the collector does this. It is asked twice with the same command, and the collector sees one request.
fn outcome_with(collector: &Provider) -> Value {
    let home = home_of(collector);
    let mut kernel = start(&home);
    with_a_turn(&home);
    let mut owner = owner(&home);
    let seen = preview(&mut owner);
    let answered = ok(owner.call(EXPORT, yes_to(&seen, "export-1")));
    assert_eq!(ok(owner.call(EXPORT, yes_to(&seen, "export-1"))), answered);
    assert_eq!(collector.got().len(), 1, "one try");
    assert!(!answered.to_string().contains(SAID), "{answered}");
    kernel.stop();
    let log = std::fs::read_to_string(home.path().join("logs/kernel.log")).unwrap();
    assert!(!log.contains(SAID), "{log}");
    answered
}

fn assert_outcome(
    answered: &Value,
    outcome: &str,
    status: Option<u16>,
    reason: Option<&str>,
    taken: u64,
) {
    assert_eq!(
        (
            &answered["outcome"],
            &answered["http_status"],
            &answered["reason"],
            &answered["taken"]
        ),
        (
            &json!(outcome),
            &json!(status),
            &json!(reason),
            &json!(taken)
        ),
        "{answered}"
    );
}

/// stands in: a collector of the owner, a program of somebody else, that always answers the same over HTTP.
fn saying(status: &str, headers: &str, body: &str) -> Provider {
    Provider::saying(answer(status, headers, body))
}

/// stands in: the same, with every answer in a form that a test writes byte by byte.
fn playing(play: impl Fn(&mut TcpStream) + Send + Sync + 'static) -> Provider {
    Provider::new(move |_, mut stream| play(&mut stream))
}

#[test]
fn a_yes_can_be_empty_or_say_that_some_spans_were_not_taken() {
    let empty = playing(|stream| {
        stream
            .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n")
            .unwrap();
    });
    assert_outcome(&outcome_with(&empty), "taken", Some(200), None, 1);
    let accepted = saying("202 Accepted", "", "{}");
    assert_outcome(&outcome_with(&accepted), "taken", Some(202), None, 1);
    for number in ["\"1\"", "1"] {
        let part = format!(
            "{{\"partialSuccess\":{{\"rejectedSpans\":{number},\"errorMessage\":\"{SAID}\"}}}}"
        );
        let answered = outcome_with(&saying("200 OK", "", &part));
        assert_outcome(&answered, "taken", Some(200), None, 0);
        assert_eq!(answered["rejected"], json!(1));
    }
    let warning = format!("{{\"partialSuccess\":{{\"errorMessage\":\"{SAID}\"}}}}");
    let answered = outcome_with(&saying("200 OK", "", &warning));
    assert_outcome(&answered, "taken", Some(200), None, 1);
    // More than were sent is a mistake of the collector, and the number stays one that can be.
    let many = "{\"partialSuccess\":{\"rejectedSpans\":\"99\"}}";
    let answered = outcome_with(&saying("200 OK", "", many));
    assert_eq!(
        (&answered["taken"], &answered["rejected"]),
        (&json!(0), &json!(1))
    );
}

#[test]
fn a_no_of_the_collector_is_a_no_and_is_not_asked_again() {
    for status in [
        "400 Bad Request",
        "401 Unauthorized",
        "404 Not Found",
        "408 Request Timeout",
        "500 Oops",
        "503 Later",
    ] {
        let number = status[..3].parse().unwrap();
        let answered = outcome_with(&saying(status, "retry-after: 1\r\n", SAID));
        assert_outcome(&answered, "refused", Some(number), Some("status"), 0);
    }
    let answered = outcome_with(&saying("429 Slow Down", "retry-after: 0\r\n", SAID));
    assert_outcome(&answered, "refused", Some(429), Some("status"), 0);
}

#[test]
fn somebody_in_between_who_gives_up_leaves_it_open_what_was_taken() {
    for (status, number) in [("502 Bad Gateway", 502), ("504 Late", 504)] {
        let answered = outcome_with(&saying(status, "retry-after: 1\r\n", SAID));
        assert_outcome(&answered, "unknown", Some(number), Some("gateway"), 0);
    }
}

#[test]
fn a_redirect_is_followed_to_no_host() {
    let other = saying("200 OK", "", "{}");
    for status in [
        "301 Moved",
        "302 Found",
        "303 See Other",
        "307 Temporary",
        "308 Permanent",
    ] {
        let number = status[..3].parse().unwrap();
        let there = format!("location: {}{PATH}\r\n", other.address());
        let answered = outcome_with(&saying(status, &there, ""));
        assert_outcome(&answered, "refused", Some(number), Some("redirect"), 0);
        let same = outcome_with(&saying(status, "location: /elsewhere\r\n", ""));
        assert_outcome(&same, "refused", Some(number), Some("redirect"), 0);
    }
    assert_eq!(other.got().len(), 0);
}

#[test]
fn an_answer_that_is_no_otlp_or_too_long_leaves_it_open_what_was_taken() {
    let page = format!("<html>please sign in {SAID}</html>");
    assert_outcome(
        &outcome_with(&saying("200 OK", "", &page)),
        "unknown",
        Some(200),
        Some("not_otlp"),
        0,
    );
    assert_outcome(
        &outcome_with(&saying("200 OK", "", "[]")),
        "unknown",
        Some(200),
        Some("not_otlp"),
        0,
    );
    let strange = "{\"partialSuccess\":{\"rejectedSpans\":\"many\"}}";
    assert_outcome(
        &outcome_with(&saying("200 OK", "", strange)),
        "unknown",
        Some(200),
        Some("not_otlp"),
        0,
    );
    let long = format!("{{\"a\":\"{}\"}}", SAID.repeat(8_000));
    assert_outcome(
        &outcome_with(&saying("200 OK", "", &long)),
        "unknown",
        Some(200),
        Some("too_long"),
        0,
    );
    // Without an end, and faster than anybody reads.
    let endless = playing(|stream| {
        stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").unwrap();
        while stream.write_all(&[b' '; 4096]).is_ok() {}
    });
    let begun = Instant::now();
    assert_outcome(
        &outcome_with(&endless),
        "unknown",
        Some(200),
        Some("too_long"),
        0,
    );
    assert!(begun.elapsed() < Duration::from_secs(60), "it read on");
}

#[test]
fn a_collector_that_dies_in_the_middle_leaves_it_open_what_was_taken() {
    let silent = playing(|stream| {
        stream.shutdown(std::net::Shutdown::Both).unwrap();
    });
    assert_outcome(
        &outcome_with(&silent),
        "unknown",
        None,
        Some("broke_off"),
        0,
    );
    let half_a_head = playing(|stream| {
        stream.write_all(b"HTTP/1.1 200 O").unwrap();
    });
    assert_outcome(
        &outcome_with(&half_a_head),
        "unknown",
        None,
        Some("broke_off"),
        0,
    );
    let half_a_body = playing(|stream| {
        stream
            .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 40\r\n\r\n{\"partial")
            .unwrap();
    });
    assert_outcome(
        &outcome_with(&half_a_body),
        "unknown",
        Some(200),
        Some("broke_off"),
        0,
    );
    let no_http = playing(|stream| {
        stream.write_all(b"SSH-2.0-something\r\n\r\n").unwrap();
    });
    assert_outcome(
        &outcome_with(&no_http),
        "unknown",
        None,
        Some("broke_off"),
        0,
    );
}

#[test]
fn a_collector_that_answers_in_pieces_is_heard_when_it_is_quick_and_left_when_it_is_not() {
    let pieces = playing(|stream| {
        for piece in [
            "HTTP/1.1 20",
            "0 OK\r\ntransfer-enc",
            "oding: chunked\r\n\r\n1\r\n{\r\n",
            "1\r\n}\r\n0\r\n\r\n",
        ] {
            stream.write_all(piece.as_bytes()).unwrap();
            stream.flush().unwrap();
            std::thread::sleep(Duration::from_millis(50));
        }
    });
    assert_outcome(&outcome_with(&pieces), "taken", Some(200), None, 1);
    // A piece now and then, for ever: each one is quick, and the whole is not.
    let drip = playing(|stream| {
        stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").unwrap();
        while stream.write_all(b" ").is_ok() {
            std::thread::sleep(Duration::from_millis(500));
        }
    });
    let begun = Instant::now();
    assert_outcome(
        &outcome_with(&drip),
        "unknown",
        Some(200),
        Some("timed_out"),
        0,
    );
    assert!(
        begun.elapsed() < Duration::from_secs(75),
        "{:?}",
        begun.elapsed()
    );
}

#[test]
fn a_collector_that_hangs_is_left_after_a_while() {
    // It takes the request and says nothing.
    let hangs = playing(|_| std::thread::sleep(Duration::from_secs(300)));
    let begun = Instant::now();
    assert_outcome(&outcome_with(&hangs), "unknown", None, Some("timed_out"), 0);
    assert!(
        begun.elapsed() < Duration::from_secs(75),
        "{:?}",
        begun.elapsed()
    );
}

#[test]
fn where_nobody_listens_nothing_was_sent() {
    let port = {
        let taken = TcpListener::bind("127.0.0.1:0").unwrap();
        taken.local_addr().unwrap().port()
    };
    let home = home_to(&format!("http://127.0.0.1:{port}{PATH}"));
    let _kernel = start(&home);
    with_a_turn(&home);
    let answered = ok(send(&mut owner(&home), "export-1"));
    assert_outcome(&answered, "refused", None, Some("no_connection"), 0);
}

#[test]
fn a_server_without_a_certificate_that_the_system_trusts_gets_nothing() {
    // It speaks no TLS at all, so whoever sends to it anyway sends in the clear.
    let plain = saying("200 OK", "", "{}");
    let home = home_to(&format!("https://127.0.0.1:{}{PATH}", plain.port));
    let _kernel = start(&home);
    with_a_turn(&home);
    let answered = ok(send(&mut owner(&home), "export-1"));
    assert_ne!(answered["outcome"], json!("taken"));
    assert_eq!(answered["taken"], json!(0));
    assert_eq!(plain.got().len(), 0);
}

#[test]
fn no_proxy_of_the_environment_and_no_other_header_goes_along() {
    let proxy = saying("200 OK", "", "{}");
    let collector = saying("200 OK", "set-cookie: a=b\r\n", "{}");
    let home = home_of(&collector);
    let address = proxy.address();
    let _kernel = spawn_with_env(
        &home,
        &[
            ("http_proxy", &address),
            ("HTTP_PROXY", &address),
            ("ALL_PROXY", &address),
            ("OTEL_EXPORTER_OTLP_ENDPOINT", &address),
            ("OTEL_EXPORTER_OTLP_HEADERS", "authorization=word"),
        ],
    );
    wait_for_socket(&home.socket());
    with_a_turn(&home);
    let mut owner = owner(&home);
    assert_eq!(ok(send(&mut owner, "export-1"))["outcome"], json!("taken"));
    assert_eq!(ok(send(&mut owner, "export-2"))["outcome"], json!("taken"));
    assert_eq!(proxy.got().len(), 0);
    let [first, second] = collector.got().try_into().unwrap();
    for got in [&first, &second] {
        let mut names: Vec<&str> = got.headers.iter().map(|(name, _)| name.as_str()).collect();
        names.sort_unstable();
        assert_eq!(
            names,
            [
                "accept",
                "content-length",
                "content-type",
                "host",
                "user-agent"
            ]
        );
        assert_eq!(got.header("content-type"), Some("application/json"));
        assert_eq!(got.header("accept"), Some("application/json"));
        assert_eq!(
            got.header("user-agent"),
            Some(harness_protocol::brand::COMMAND)
        );
    }
}

/// A run with more spans than one request holds.
fn with_many(home: &Home, count: usize) {
    submitted(&mut system(home), RUN);
    write(
        home,
        (0..count).map(|at| {
            span(&format!("turn-{at:04}"), |span| {
                span["start_ns"] = json!(at)
            })
        }),
    );
}

#[test]
fn five_hundred_spans_go_in_one_request_and_more_in_the_next() {
    let collector = saying("200 OK", "", "{}");
    let home = home_of(&collector);
    let _kernel = start(&home);
    with_many(&home, 501);
    let mut owner = owner(&home);
    let seen = preview(&mut owner);
    let answered = ok(owner.call(EXPORT, yes_to(&seen, "export-1")));
    assert_outcome(&answered, "taken", Some(200), None, 501);
    let bodies: Vec<Value> = collector
        .got()
        .iter()
        .map(|got| serde_json::from_slice(&got.body).unwrap())
        .collect();
    let sizes: Vec<usize> = bodies
        .iter()
        .map(|body| spans_in(std::slice::from_ref(body)).len())
        .collect();
    assert_eq!(sizes, [500, 1]);
    let ids: std::collections::HashSet<String> = spans_in(&bodies)
        .iter()
        .map(|span| span["spanId"].to_string())
        .collect();
    assert_eq!(ids.len(), 501, "each span once");
}

#[test]
fn the_first_request_that_fails_ends_it_and_the_answer_says_what_went_before() {
    let count = AtomicUsize::new(0);
    let collector = playing(move |stream| {
        let text = match count.fetch_add(1, Ordering::SeqCst) {
            0 => answer(
                "200 OK",
                "",
                "{\"partialSuccess\":{\"rejectedSpans\":\"3\"}}",
            ),
            _ => answer("503 Later", "", SAID),
        };
        stream.write_all(text.as_bytes()).unwrap();
    });
    let home = home_of(&collector);
    let _kernel = start(&home);
    with_many(&home, 1_001);
    let mut owner = owner(&home);
    let answered = ok(send(&mut owner, "export-1"));
    assert_outcome(&answered, "refused", Some(503), Some("status"), 497);
    assert_eq!(
        (&answered["spans"], &answered["rejected"]),
        (&json!(1_001), &json!(3))
    );
    assert_eq!(collector.got().len(), 2, "the third was never tried");
}

#[test]
fn it_stops_when_the_owner_has_gone() {
    let collector = playing(|_| std::thread::sleep(Duration::from_secs(300)));
    let home = home_of(&collector);
    let _kernel = start(&home);
    with_a_turn(&home);
    let mut asking = owner(&home);
    let seen = preview(&mut asking);
    let envelope = json!({"jsonrpc": "2.0", "id": "last", "method": EXPORT, "params": yes_to(&seen, "export-1")});
    asking.send_raw(&envelope.to_string());
    let begun = Instant::now();
    while collector.got().is_empty() {
        assert!(begun.elapsed() < Duration::from_secs(60), "it never came");
        std::thread::sleep(Duration::from_millis(20));
    }
    drop(asking);
    let log = home.path().join("logs/kernel.log");
    while !std::fs::read_to_string(&log)
        .unwrap_or_default()
        .contains("reason=stopped")
    {
        assert!(
            begun.elapsed() < Duration::from_secs(15),
            "it went on for nobody"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    let mut again = owner(&home);
    let answered = ok(again.call(EXPORT, yes_to(&seen, "export-1")));
    assert_outcome(&answered, "unknown", None, Some("stopped"), 0);
    assert_eq!(collector.got().len(), 1);
}

#[test]
fn the_same_yes_twice_at_once_goes_once() {
    // It answers when both have asked.
    let (asked, go_on) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let (seen_by, waits_for) = (Arc::clone(&asked), Arc::clone(&go_on));
    let collector = playing(move |stream| {
        seen_by.fetch_add(1, Ordering::SeqCst);
        while waits_for.load(Ordering::SeqCst) == 0 {
            std::thread::sleep(Duration::from_millis(20));
        }
        // intentionally ignored: a kernel that has gone needs no answer
        let _ = stream.write_all(answer("200 OK", "", "{}").as_bytes());
    });
    let home = home_of(&collector);
    let _kernel = start(&home);
    with_a_turn(&home);
    let mut first = owner(&home);
    let seen = preview(&mut first);
    let twin = yes_to(&seen, "export-1");
    let sending = std::thread::spawn(move || first.call(EXPORT, twin));
    let begun = Instant::now();
    while asked.load(Ordering::SeqCst) == 0 {
        assert!(begun.elapsed() < Duration::from_secs(60), "it never came");
        std::thread::sleep(Duration::from_millis(20));
    }
    let mut second = owner(&home);
    let refused = second.call(EXPORT, yes_to(&seen, "export-1"));
    assert!(refused.get("error").is_some(), "{refused}");
    go_on.store(1, Ordering::SeqCst);
    let answered = ok(sending.join().unwrap());
    assert_outcome(&answered, "taken", Some(200), None, 1);
    assert_eq!(ok(second.call(EXPORT, yes_to(&seen, "export-1"))), answered);
    assert_eq!(collector.got().len(), 1);
}
