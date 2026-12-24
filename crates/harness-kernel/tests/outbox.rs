//! What waits in the outbox for people and programs outside, over the socket: no stored secret of the owner is in it (plan Appendix B,
//! "Redaction"), and a message that was sent is known for as long as it can come again.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{ok, refused, start_calm};
use common::{Client, Home, start};
use serde_json::{Value, json};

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
