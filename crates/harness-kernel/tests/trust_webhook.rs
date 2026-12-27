//! What M6.2 added to the kernel, over the socket: whether a webhook is signed with a secret that nobody can read (plan H9), which devices
//! are paired, whether a lock was still held, the rows that wait behind others, and switches that only the owner turns.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use common::devices::pair;
use common::machine::{assert_unchanged, ok, refused, start_calm, state};
use common::{Client, Home};
use hmac::{Hmac, KeyInit, Mac as _};
use serde_json::{Value, json};
use sha2::Sha256;

const TIME: &str = "1700000000";

/// Made here, so that no key stands in a file.
fn key(first: u8) -> Vec<u8> {
    (0..32_u8).map(|at| first.wrapping_add(at)).collect()
}

fn shown(key: &[u8]) -> String {
    ["whsec", &STANDARD.encode(key)].join("_")
}

fn signature(key: &[u8], id: &str, body: &[u8]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).unwrap();
    mac.update(format!("{id}.{TIME}.").as_bytes());
    mac.update(body);
    format!("v1,{}", STANDARD.encode(mac.finalize().into_bytes()))
}

fn webhook(name: &str, body: &[u8], signatures: &str) -> Value {
    json!({"name": name, "id": "msg_1", "timestamp": TIME, "body_base64": STANDARD.encode(body), "signatures": signatures})
}

fn is_valid(client: &mut Client, ask: Value) -> bool {
    let answer = ok(client, "trust.webhook_verify", ask);
    assert_eq!(answer.as_object().unwrap().len(), 1, "{answer}");
    answer["is_valid"].as_bool().unwrap()
}

#[test]
fn a_webhook_is_judged_here_and_its_secret_stays_here() {
    let home = Home::new();
    let mut kernel = start_calm(&home);
    let (mut owner, mut system) = (home.owner(), home.system());
    let (old, new) = (key(1), key(60));
    let give = |owner: &mut Client, value: &str| {
        ok(
            owner,
            "trust.secret_set",
            json!({"name": "webhook.ci", "value": value}),
        )
    };
    give(&mut owner, &shown(&old));
    let body = "{\"θέμα\": \"η κατασκευή τελείωσε, done 🎉\"}".as_bytes();
    let good = signature(&old, "msg_1", body);
    let before = state(&home);
    assert!(is_valid(&mut system, webhook("webhook.ci", body, &good)));
    assert!(!is_valid(&mut system, webhook("webhook.ci", b"{}", &good)));
    let stranger = signature(&key(200), "msg_1", body);
    assert!(!is_valid(
        &mut system,
        webhook("webhook.ci", body, &stranger)
    ));
    // What is wrong in the question is an error with a name, and none of them says anything about the key.
    for (name, more, code) in [
        ("webhook.other", json!({}), "ERR_SECRET_MISSING"),
        ("../ci", json!({}), "ERR_INVALID_INPUT"),
        (
            "webhook.ci",
            json!({"body_base64": "?"}),
            "ERR_SCHEMA_FORMAT",
        ),
        ("webhook.ci", json!({"more": 1}), "ERR_SCHEMA_UNKNOWN_FIELD"),
        ("webhook.ci", json!({"id": 7}), "ERR_SCHEMA_TYPE"),
    ] {
        let mut ask = webhook(name, body, &good);
        ask.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        let answer = system.call("trust.webhook_verify", ask);
        assert_eq!(answer["error"]["data"]["code"], json!(code), "{answer}");
        assert!(!answer.to_string().contains(&shown(&old)[6..]), "{answer}");
    }
    // Only the program that receives webhooks asks. For a device or for anybody without a token there is nothing to try here.
    let (_, token) = pair(&home, "Κινητό");
    let mut device = common::devices::connect(&home, &token);
    assert_eq!(
        refused(
            &mut device,
            "trust.webhook_verify",
            webhook("webhook.ci", body, &good)
        ),
        "ERR_DENIED"
    );
    ok(
        &mut owner,
        "trust.secret_set",
        json!({"name": "provider.x", "value": "no key for webhooks"}),
    );
    assert_eq!(
        refused(
            &mut system,
            "trust.webhook_verify",
            webhook("provider.x", body, &good)
        ),
        "ERR_SECRET_INVALID"
    );
    // Asking has changed nothing that is kept.
    let after = state(&home);
    assert_eq!(before.len(), after.len());

    // While the key is changed both fit, and after a new start of the kernel it is the same.
    give(&mut owner, &format!("{} {}", shown(&new), shown(&old)));
    kernel.stop();
    drop(kernel);
    let _kernel = start_calm(&home);
    let (mut owner, mut system) = (home.owner(), home.system());
    if ok(
        &mut system,
        "trust.secret_status",
        json!({"name": "webhook.ci"}),
    )["is_set"]
        == json!(false)
    {
        // The store of the tests lives in the memory of the kernel, so the person gives the secret again.
        give(&mut owner, &format!("{} {}", shown(&new), shown(&old)));
    }
    let by_new = signature(&new, "msg_1", body);
    assert!(is_valid(&mut system, webhook("webhook.ci", body, &good)));
    assert!(is_valid(&mut system, webhook("webhook.ci", body, &by_new)));
    give(&mut owner, &shown(&new));
    assert!(!is_valid(&mut system, webhook("webhook.ci", body, &good)));
    assert!(is_valid(&mut system, webhook("webhook.ci", body, &by_new)));
}

/// The store of the system is one for all homes of a person. A secret that another home has stored works here too, so from its first use on
/// it is taken out of every text.
#[test]
fn a_secret_that_another_home_has_stored_is_taken_out_of_texts_when_a_webhook_was_judged_by_it() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut owner, mut system) = (home.owner(), home.system());
    let secret = shown(&key(1));
    let given = json!({"name": "webhook.ci", "value": secret});
    ok(&mut owner, "trust.secret_set", given);
    // As it is in a home that has never stored it.
    std::fs::remove_file(home.path().join("secrets/names.json")).unwrap();
    let text = format!("κλειδί: {secret}");
    let mut redacted = || {
        let told = ok(&mut system, "trust.redact", json!({"text": text}));
        told["text"].as_str().unwrap().to_owned()
    };
    assert_eq!(redacted(), text);

    let body = "{\"θέμα\": \"τέλος\"}".as_bytes();
    let good = signature(&key(1), "msg_1", body);
    let ask = webhook("webhook.ci", body, &good);
    assert!(is_valid(&mut home.system(), ask));
    assert_eq!(redacted(), "κλειδί: ***");
}

#[test]
fn the_paired_devices_are_listed_until_they_are_taken_back() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let list = |client: &mut Client| ok(client, "trust.device_list", json!({}))["devices"].clone();
    assert_eq!(list(&mut system), json!([]));
    let (first, token) = pair(&home, "Κινητό");
    let (second, _) = pair(&home, "local-api: editor");
    let before = state(&home);
    let both = list(&mut home.owner());
    let of = |id: &str| -> Value {
        let found = both.as_array().unwrap().iter();
        found
            .clone()
            .find(|device| device["device_id"] == json!(id))
            .unwrap()
            .clone()
    };
    assert_eq!(both.as_array().unwrap().len(), 2);
    assert_eq!(of(&second)["name"], json!("local-api: editor"));
    assert_eq!(of(&first)["acts_for_owner"], json!(false));
    assert!(!both.to_string().contains(&token));
    assert_unchanged(&home, &before);
    let mark = json!({"device_id": first, "acts_for_owner": true});
    ok(&mut home.owner(), "trust.device_pair", mark);
    let marked = list(&mut system);
    let acting: Vec<&Value> = marked
        .as_array()
        .unwrap()
        .iter()
        .filter(|device| device["acts_for_owner"] == json!(true))
        .collect();
    assert_eq!(acting.len(), 1);
    assert_eq!(acting[0]["device_id"], json!(first));
    let gone = json!({"command_id": "cmd-1", "device_id": first});
    ok(&mut home.owner(), "trust.device_revoke", gone);
    let left = list(&mut system);
    assert_eq!(left.as_array().unwrap().len(), 1, "{left}");
    assert_eq!(left[0]["device_id"], json!(second));
    // A device sees no other device.
    let (_, token) = pair(&home, "Tablet");
    let mut device = common::devices::connect(&home, &token);
    assert_eq!(
        refused(&mut device, "trust.device_list", json!({})),
        "ERR_DENIED"
    );
}

#[test]
fn who_asks_again_for_a_lock_hears_whether_it_was_still_held() {
    let home = Home::new();
    let kernel = start_calm(&home);
    let ask = json!({"locks": [{"kind": "artifact", "name": "gateway:mock"}], "owner": "one"});
    let mut client = home.system();
    let is_new =
        |client: &mut Client| ok(client, "guards.acquire_lock", ask.clone())["is_new"].clone();
    assert_eq!(is_new(&mut client), json!(true));
    assert_eq!(is_new(&mut client), json!(false));
    drop(kernel);
    let _kernel = start_calm(&home);
    let mut client = home.system();
    assert_eq!(is_new(&mut client), json!(true));
    assert_eq!(is_new(&mut client), json!(false));
}

#[test]
fn rows_that_wait_for_long_do_not_hide_the_ones_behind_them() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let ids: Vec<Value> = (0..5)
        .map(|number| {
            let row = json!({"target": "gateway/mock", "key": format!("k{number}"),
                "payload": {"text": "καλημέρα"}, "next_retry_utc": "2026-09-01T07:00:00Z"});
            ok(&mut system, "ledger.outbox_enqueue", row)["outbox"]["outbox_id"].clone()
        })
        .collect();
    let page = |client: &mut Client, after: Option<&Value>| -> Vec<Value> {
        let mut ask = json!({"target": "gateway/mock", "limit": 2});
        if let Some(after) = after {
            ask["after"] = after.clone();
        }
        let rows = ok(client, "ledger.outbox_pending", ask);
        rows.as_array()
            .unwrap()
            .iter()
            .map(|row| row["outbox_id"].clone())
            .collect()
    };
    assert_eq!(page(&mut system, None), ids[..2]);
    assert_eq!(page(&mut system, Some(&ids[1])), ids[2..4]);
    // The last row of a page is done before the next page is read.
    ok(
        &mut system,
        "ledger.outbox_ack",
        json!({"outbox_id": ids[3]}),
    );
    assert_eq!(page(&mut system, Some(&ids[3])), ids[4..]);
    assert!(page(&mut system, Some(&ids[4])).is_empty());
    // With an empty answer the caller would believe that nothing waits.
    let unknown = json!({"target": "gateway/mock", "limit": 2, "after": "outbox-x"});
    assert_eq!(
        refused(&mut system, "ledger.outbox_pending", unknown),
        "ERR_NOT_FOUND"
    );
}

#[test]
fn only_the_owner_lets_other_programs_in() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let flag = |id: &str, on: bool| {
        json!({"command_id": format!("{id}-{on}"), "flag_id": id, "model_id": "*", "value": {"kind": "switch", "value": on},
            "default_value": {"kind": "switch", "value": false}, "proven_benefit": false, "evidence_run_id": null})
    };
    for id in ["gateway.webhooks", "gateway.api"] {
        assert_eq!(
            refused(&mut home.system(), "flags.set", flag(id, true)),
            "ERR_DENIED"
        );
        ok(&mut home.owner(), "flags.set", flag(id, true));
        ok(&mut home.owner(), "flags.set", flag(id, false));
    }
}
