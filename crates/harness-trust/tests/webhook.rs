//! A webhook is from whoever has its secret, and nobody learns the secret by asking (plan H9, Appendix B "Secrets").
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use harness_trust::Code;
use harness_trust::secrets::{
    MemoryStore, Secret, SecretName, SecretStore, SignedWebhook, verify_webhook,
};

/// The example of the standard itself, so that this and the programs of others mean the same (standard-webhooks, `libraries`, test vector).
const THEIR_KEY: &str = "MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const THEIR_ID: &str = "msg_p5jXN8AQM9LWM0D4loKWxJek";
const THEIR_TIME: &str = "1614265330";
const THEIR_BODY: &[u8] = br#"{"test": 2432232314}"#;
const THEIR_SIGNATURE: &str = "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=";

const TIME: &str = "1700000000";

fn name() -> SecretName {
    SecretName::new("ci").unwrap()
}

/// Bytes that are made here, so that no key stands in a file.
fn key(first: u8, length: usize) -> Vec<u8> {
    (0..length)
        .map(|at| first.wrapping_add(u8::try_from(at % 251).unwrap()))
        .collect()
}

fn shown(key: &[u8]) -> String {
    ["whsec", &STANDARD.encode(key)].join("_")
}

fn store_with(secret: &str) -> MemoryStore {
    let store = MemoryStore::default();
    store
        .set(&name(), Secret::new(secret.as_bytes().to_vec()).unwrap())
        .unwrap();
    store
}

/// HMAC-SHA256 written out from its definition, so that the test does not repeat the call that it checks.
fn signature(key: &[u8], id: &str, time: &str, body: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut block = [0_u8; 64];
    block[..key.len()].copy_from_slice(key);
    let pad = |with: u8| block.map(|byte| byte ^ with);
    let mut inner = Sha256::new();
    inner.update(pad(0x36));
    inner.update([id.as_bytes(), b".", time.as_bytes(), b".", body].concat());
    let mut outer = Sha256::new();
    outer.update(pad(0x5c));
    outer.update(inner.finalize());
    format!("v1,{}", STANDARD.encode(outer.finalize()))
}

fn fits(store: &MemoryStore, id: &str, timestamp: &str, body: &[u8], signatures: &str) -> bool {
    let webhook = SignedWebhook {
        id,
        timestamp,
        body,
        signatures,
    };
    verify_webhook(store, &name(), &webhook).unwrap()
}

#[test]
fn the_example_of_the_standard_fits() {
    let store = store_with(&["whsec", THEIR_KEY].join("_"));
    assert!(fits(
        &store,
        THEIR_ID,
        THEIR_TIME,
        THEIR_BODY,
        THEIR_SIGNATURE
    ));
}

#[test]
fn only_exactly_what_was_signed_fits() {
    let own = key(7, 32);
    let store = store_with(&shown(&own));
    for body in [
        "{\"θέμα\": \"η κατασκευή τελείωσε\"}".as_bytes(),
        b"{\"build\": \"done\"}",
        "{\"text\": \"έτοιμο, done 🎉\"}".as_bytes(),
        b"",
        &[0, 255, 10, 13],
    ] {
        let good = signature(&own, "msg_1", TIME, body);
        assert!(fits(&store, "msg_1", TIME, body, &good));
        let mut longer = body.to_vec();
        longer.push(b' ');
        assert!(!fits(&store, "msg_1", TIME, &longer, &good));
        assert!(!fits(&store, "msg_2", TIME, body, &good));
        assert!(!fits(&store, "msg_1", "1700000001", body, &good));
        let other = signature(&key(8, 32), "msg_1", TIME, body);
        assert!(!fits(&store, "msg_1", TIME, body, &other));
        for cut in [&good[3..], &good[..good.len() - 5], "v1,", "", "v2,", " "] {
            assert!(!fits(&store, "msg_1", TIME, body, cut), "{cut}");
        }
        assert!(!fits(
            &store,
            "msg_1",
            TIME,
            body,
            &good.replace("v1,", "v1a,")
        ));
    }
}

#[test]
fn a_change_of_keys_takes_the_old_and_the_new_one_and_several_signatures() {
    let (old, new) = (key(1, 24), key(90, 64));
    let store = store_with(&format!("{} {}", shown(&new), shown(&old)));
    let body = "{\"a\": \"Ω\"}".as_bytes();
    let by = |key: &[u8]| signature(key, "msg_1", TIME, body);
    let stranger = by(&key(50, 32));
    assert!(fits(&store, "msg_1", TIME, body, &by(&old)));
    assert!(fits(&store, "msg_1", TIME, body, &by(&new)));
    for list in [
        format!("{stranger} {}", by(&old)),
        format!("{} {stranger}", by(&new)),
        format!("v1a,xyz {} v1,?", by(&old)),
    ] {
        assert!(fits(&store, "msg_1", TIME, body, &list), "{list}");
    }
    assert!(!fits(&store, "msg_1", TIME, body, &stranger));
    // The old key is taken away, and what it has signed is worth nothing from then on.
    let store = store_with(&shown(&new));
    assert!(!fits(&store, "msg_1", TIME, body, &by(&old)));
}

#[test]
fn a_list_without_an_end_is_not_worked_through() {
    let own = key(7, 32);
    let store = store_with(&shown(&own));
    let stranger = signature(&key(9, 32), "msg_1", TIME, b"{}");
    let good = signature(&own, "msg_1", TIME, b"{}");
    let last = |before: usize| format!("{}{good}", format!("{stranger} ").repeat(before));
    assert!(fits(&store, "msg_1", TIME, b"{}", &last(15)));
    assert!(!fits(&store, "msg_1", TIME, b"{}", &last(16)));
}

#[test]
fn a_dot_cannot_move_the_end_of_the_id() {
    let own = key(7, 32);
    let store = store_with(&shown(&own));
    // One signature, and two ways to cut the text that it covers.
    let good = signature(&own, "msg", TIME, b"1800000000.{}");
    assert!(fits(&store, "msg", TIME, b"1800000000.{}", &good));
    assert!(!fits(&store, "msg.1700000000", "1800000000", b"{}", &good));
    let own_id = |id: &str, time: &str| {
        let sent = signature(&own, id, time, b"{}");
        fits(&store, id, time, b"{}", &sent)
    };
    assert!(own_id(&"a".repeat(200), "1"));
    for (id, time) in [
        ("", TIME),
        ("a b", TIME),
        ("μήνυμα", TIME),
        (&*"a".repeat(201), TIME),
        ("a", ""),
        ("a", "-1"),
        ("a", "1e9"),
        ("a", "1700000000000"),
    ] {
        assert!(!own_id(id, time), "{id} {time}");
    }
}

#[test]
fn a_secret_that_is_no_key_is_told_without_its_value() {
    let short = shown(&key(7, 23));
    let long = shown(&key(7, 65));
    let bare = STANDARD.encode(key(7, 32));
    let five = vec![shown(&key(7, 32)); 5].join(" ");
    let two_spaces = format!("{0}  {0}", shown(&key(7, 32)));
    for wrong in [&short, &long, &bare, &five, &two_spaces, "whsec_????????"] {
        let store = store_with(wrong);
        let webhook = SignedWebhook {
            id: "a",
            timestamp: TIME,
            body: b"{}",
            signatures: "v1,",
        };
        let error = verify_webhook(&store, &name(), &webhook).unwrap_err();
        assert_eq!(error.code(), Code::SecretInvalid);
        assert!(!error.to_string().contains(&wrong[6..]), "{error}");
        assert!(error.message().contains("the secret ci"), "{error}");
    }
    let missing = SignedWebhook {
        id: "a",
        timestamp: TIME,
        body: b"{}",
        signatures: "v1,",
    };
    let error = verify_webhook(&MemoryStore::default(), &name(), &missing).unwrap_err();
    assert_eq!(error.code(), Code::SecretMissing);
    // Both ways to write base64 are the same key.
    let own = key(7, 32);
    let store = store_with(&["whsec", &STANDARD_NO_PAD.encode(&own)].join("_"));
    assert!(fits(
        &store,
        "a",
        TIME,
        b"{}",
        &signature(&own, "a", TIME, b"{}")
    ));
}
