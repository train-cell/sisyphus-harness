//! What waits in the outbox for people and programs outside, over the socket: no stored secret of the owner is in it (plan Appendix B,
//! "Redaction"), and a message that was sent is known for as long as it can come again.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{ok, refused, start_calm};
use common::{Client, Home, start};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// Made here, so that no secret stands in a file. It has every sign that JSON writes in another way.
fn secret() -> String {
    ["sk-test-", &"q7Zp".repeat(6), "\"\\/ '{", &"Ω9x".repeat(4)].concat()
}

fn keep(home: &Home, name: &str, value: &str) {
    let wish = json!({"name": name, "value": value});
    ok(&mut home.owner(), "trust.secret_set", wish);
}

fn message(target: &str, key: &str, payload: &Value) -> Value {
    json!({"target": target, "key": key, "payload": payload, "next_retry_utc": "2026-12-24T07:00:00Z"})
}

fn send(client: &mut Client, target: &str, key: &str, payload: &Value) -> Value {
    ok(
        client,
        "ledger.outbox_enqueue",
        message(target, key, payload),
    )
}

/// Every file of the home as text, with the write-ahead log.
fn written(home: &Home) -> String {
    let state = home.path().join("state");
    std::fs::read_dir(state)
        .unwrap()
        .filter_map(|file| std::fs::read(file.unwrap().path()).ok())
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .collect()
}

#[test]
fn a_message_for_the_outside_is_kept_without_the_secrets_of_the_owner() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let own = secret();
    keep(&home, "provider.demo", &own);
    let words = format!("🎉 Το κλειδί στο .env είναι {own}, the key");
    for target in [
        "gateway/mock",
        "owner/question",
        "inbound/mock",
        "webhook/ci",
        "whatsapp-owner",
    ] {
        let payload = json!({"parts": ["Γεια", words], "n": 7, "nested": {own.clone(): [words]}});
        let kept = send(&mut system, target, &format!("key:{target}"), &payload);
        let clean = "🎉 Το κλειδί στο .env είναι ***, the key";
        // The shape is the same, and everything that is no secret.
        assert_eq!(
            kept["outbox"]["payload"],
            json!({"parts": ["Γεια", clean], "n": 7, "nested": {"***": [clean]}}),
            "{target}"
        );
        let waiting = ok(
            &mut system,
            "ledger.outbox_pending",
            json!({"target": target, "limit": 5}),
        );
        assert_eq!(waiting[0]["payload"], kept["outbox"]["payload"]);
    }
    let all = written(&home);
    let as_json = serde_json::to_string(&own).unwrap();
    assert!(!all.contains(&own) && !all.contains(as_json.trim_matches('"')));
    assert!(all.contains("Το κλειδί στο .env"), "the files were read");
}

#[test]
fn the_same_message_again_is_the_same_row_also_when_a_secret_came_meanwhile() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let (first, later) = (secret(), ["ghp_", &"Ab3".repeat(9)].concat());
    keep(&home, "first.key", &first);
    let payload = json!({"text": format!("α {first} β {later} γ")});
    let made = send(&mut system, "gateway/mock", "hx-1", &payload);
    assert_eq!(made["created"], json!(true));
    let again = send(&mut system, "gateway/mock", "hx-1", &payload);
    assert_eq!(
        (&again["created"], &again["outbox"]),
        (&json!(false), &made["outbox"])
    );
    keep(&home, "later.key", &later);
    let after = send(&mut system, "gateway/mock", "hx-1", &payload);
    assert_eq!(
        (&after["created"], &after["outbox"]["outbox_id"]),
        (&json!(false), &made["outbox"]["outbox_id"])
    );
    // Other words under the same key are still no repeat, and neither is another target.
    for (target, text) in [
        ("gateway/mock", "α *** β γ"),
        ("gateway/other", "α *** β *** γ"),
    ] {
        let other = message(target, "hx-1", &json!({"text": text}));
        assert_eq!(
            refused(&mut system, "ledger.outbox_enqueue", other),
            "ERR_COMMAND_CONFLICT"
        );
    }
}

/// The words that a person sends to a session while its agent works go to its model and nowhere outside.
#[test]
fn a_message_to_a_session_keeps_the_words_of_the_person() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let own = secret();
    keep(&home, "provider.demo", &own);
    let payload = json!({"text": format!("Βάλε {own}")});
    let kept = send(&mut home.system(), "session/s-1", "session/s-1/1", &payload);
    assert_eq!(kept["outbox"]["payload"], payload);
}

/// An answer is cut into parts for a channel. A secret that lies over a cut is whole in no part, so the whole text goes through here first.
#[test]
fn a_whole_text_comes_back_without_the_secrets_of_the_owner_and_only_for_the_system() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let ask = |text: &str| json!({ "text": text });
    let plain = "Καμία αλλαγή: \"a\\b\"\nno change 🎉";
    assert_eq!(ok(&mut system, "trust.redact", ask(plain)), ask(plain));
    let own = secret();
    keep(&home, "provider.demo", &own);
    assert_eq!(ok(&mut system, "trust.redact", ask(plain)), ask(plain));
    assert_eq!(
        ok(&mut system, "trust.redact", ask(&format!("α {own}. β"))),
        ask("α ***. β")
    );
    assert_eq!(
        refused(&mut system, "trust.redact", json!({"text": 7})),
        "ERR_SCHEMA_TYPE"
    );
    assert_eq!(
        refused(&mut home.owner(), "trust.redact", ask(plain)),
        "ERR_DENIED"
    );
}

/// The calendar writes its messages with a time of long ago, so that none waits for a clock that was wrong. That says nothing about their age.
#[test]
fn a_message_that_was_sent_just_now_is_known_after_a_cleanup_whatever_time_it_was_written_with() {
    let home = Home::new();
    let mut first = start(&home);
    let mut system = home.system();
    let note = json!({"target": "whatsapp-owner", "key": "cron-unreadable-1", "payload": {"text": "Δεν διαβάζεται"},
        "next_retry_utc": "1996-12-31T07:00:00Z"});
    let made = ok(&mut system, "ledger.outbox_enqueue", note.clone());
    ok(
        &mut system,
        "ledger.outbox_ack",
        json!({"outbox_id": made["outbox"]["outbox_id"]}),
    );
    first.stop();
    // The cleanup runs at every start.
    let _second = start(&home);
    let again = ok(&mut home.system(), "ledger.outbox_enqueue", note);
    assert_eq!(
        again["created"],
        json!(false),
        "it would be sent a second time"
    );
}

/// How long a call takes, and the longest that another connection waits meanwhile for a small write.
fn beside(home: &Home, call: impl FnOnce()) -> (Duration, Duration) {
    let is_over = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let small = scope.spawn(|| {
            let (mut system, mut longest, mut number) = (home.system(), Duration::ZERO, 0);
            while !is_over.load(Ordering::SeqCst) {
                let begun = Instant::now();
                number += 1;
                send(
                    &mut system,
                    "session/s-1",
                    &format!("small-{begun:?}-{number}"),
                    &json!({"t": "α"}),
                );
                longest = longest.max(begun.elapsed());
            }
            longest
        });
        let begun = Instant::now();
        call();
        let took = begun.elapsed();
        is_over.store(true, Ordering::SeqCst);
        (took, small.join().unwrap())
    })
}

/// Other writes go on during the call. A busy computer can hold up a write for a moment, and then the next look is a better one. Work inside
/// of the transaction holds up a write as long as the call takes, each time.
fn somebody_writes_beside(home: &Home, mut call: impl FnMut(usize)) {
    let mut seen = Vec::new();
    for number in 0..LOOKS {
        let (took, waited) = beside(home, || call(number));
        if waited < took / 3 {
            return;
        }
        seen.push(format!("{waited:?} of {took:?}"));
    }
    panic!("a small write waited each time: {seen:?}");
}

const LOOKS: usize = 4;

/// To look for the secrets in a long message takes a while. Nobody else can write while a transaction is open, so it is none of its work.
#[test]
fn nobody_waits_while_the_secrets_are_taken_out_of_a_long_message() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    system.wait_up_to(Duration::from_secs(120));
    for number in 0..10 {
        let own = format!("k{number}-{}", "abcdefgh".repeat(4));
        keep(&home, &format!("more.{number}"), &own);
    }
    let later = ["ghp_", &"Ab3".repeat(9)].concat();
    let long = json!({"text": format!("{}{later}", "k1-abc! λόγια ".repeat(60_000))});
    let mut post = |number: usize| {
        let sent = send(
            &mut system,
            "gateway/mock",
            &format!("long-{number}"),
            &long,
        );
        sent["created"].as_bool().unwrap()
    };
    let mut sent = 0;
    somebody_writes_beside(&home, |number| {
        assert!(post(number));
        sent += 1;
    });
    for number in sent..LOOKS {
        assert!(post(number));
    }
    // The first text is looked through once more when a secret came after it.
    keep(&home, "later.key", &later);
    somebody_writes_beside(&home, |number| assert!(!post(number)));
}

/// Whoever reads what waits gets each message whole in one line. One that no line can hold would stop all that wait behind it.
#[test]
fn a_message_that_could_not_be_read_again_is_not_taken() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let line = 4 * 1024 * 1024;
    let with = |size: usize| json!({"text": "x".repeat(size)});
    for target in ["gateway/mock", "session/s-1"] {
        let much = message(target, &format!("much:{target}"), &with(line - 400));
        assert_eq!(
            refused(&mut system, "ledger.outbox_enqueue", much),
            "ERR_SCHEMA_LENGTH"
        );
        let most = with(line - 10 * 1024);
        let sent = message(target, &format!("most:{target}"), &most);
        assert_eq!(
            ok(&mut system, "ledger.outbox_enqueue", sent)["created"],
            json!(true)
        );
        let page = json!({"target": target, "limit": 1});
        let waiting = ok(&mut system, "ledger.outbox_pending", page);
        assert_eq!(waiting[0]["payload"], most);
    }
}
