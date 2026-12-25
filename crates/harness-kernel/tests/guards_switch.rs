//! The kill switch over the socket (plan §10.6): only the owner allows more, everybody may stop, and stopping needs no ledger.
//! Automatic promotion is shown and cannot be turned on.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::kills::{promote, stage_versions};
use common::machine::{ok, refused, start_calm};
use serde_json::{Value, json};

fn set(command: &str, evolution: Option<bool>, growth: Option<bool>) -> Value {
    let mut change = json!({"command_id": command});
    if let Some(evolution) = evolution {
        change["evolution_enabled"] = json!(evolution);
    }
    if let Some(growth) = growth {
        change["growth_enabled"] = json!(growth);
    }
    change
}

fn both(answer: &Value) -> (bool, bool) {
    let flag = |name: &str| answer[name].as_bool().unwrap();
    (flag("evolution_enabled"), flag("growth_enabled"))
}

#[test]
fn only_the_owner_allows_more_and_the_system_may_stop() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut owner, mut system) = (home.owner(), home.system());
    let now = ok(&mut system, "guards.killswitch_status", json!({}));
    assert_eq!(
        (both(&now), &now["fault"]),
        ((false, false), &json!("missing"))
    );
    let on = |id: &str| set(id, Some(true), None);
    assert_eq!(
        refused(&mut system, "guards.set_killswitch", on("cmd-1")),
        "ERR_DENIED"
    );
    // One switch off does not hide that the other one goes on.
    assert_eq!(
        refused(
            &mut system,
            "guards.set_killswitch",
            set("cmd-1", Some(false), Some(true))
        ),
        "ERR_DENIED"
    );
    assert!(!home.path().join("config/killswitch.json").exists());
    assert_eq!(
        both(&ok(&mut owner, "guards.set_killswitch", on("cmd-1"))),
        (true, false)
    );
    assert_eq!(
        both(&ok(
            &mut system,
            "guards.set_killswitch",
            set("cmd-2", Some(false), None)
        )),
        (false, false)
    );
    // The first command comes again, late. It answers what it answered, and turns nothing on.
    assert_eq!(
        both(&ok(&mut owner, "guards.set_killswitch", on("cmd-1"))),
        (true, false)
    );
    assert_eq!(
        both(&ok(&mut owner, "guards.killswitch_status", json!({}))),
        (false, false)
    );
    for wrong in [
        json!({}),
        json!({"evolution_enabled": "yes"}),
        json!({"evolution_enabled": 1}),
        json!({"evolution": true}),
    ] {
        let answer = owner.call("guards.set_killswitch", wrong.clone());
        assert_eq!(answer["error"]["code"], json!(-32602), "{wrong}: {answer}");
    }
}

/// A damaged file means off, and an owner can put a good one in its place.
#[test]
fn a_damaged_switch_is_off_until_the_owner_writes_it_again() {
    let home = Home::new();
    home.switches(true, true);
    let _kernel = start_calm(&home);
    let mut owner = home.owner();
    let status = |owner: &mut common::Client| ok(owner, "guards.killswitch_status", json!({}));
    assert_eq!(both(&status(&mut owner)), (true, true));
    for text in [
        "",
        "{",
        "[true,true]",
        r#"{"evolution_enabled":true}"#,
        r#"{"evolution_enabled":"true","growth_enabled":true}"#,
    ] {
        home.config("killswitch.json", text);
        let now = status(&mut owner);
        assert_eq!(both(&now), (false, false), "{text}");
        assert!(now["fault"].is_string(), "{text}: {now}");
    }
    assert_eq!(
        both(&ok(
            &mut owner,
            "guards.set_killswitch",
            set("cmd-1", None, Some(true))
        )),
        (false, true)
    );
}

#[test]
fn stopping_works_while_another_program_holds_the_ledger() {
    let home = Home::new();
    home.switches(true, true);
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let other = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    other.execute_batch("BEGIN IMMEDIATE").unwrap();
    let off = ok(
        &mut system,
        "guards.set_killswitch",
        set("cmd-1", Some(false), Some(false)),
    );
    assert_eq!(both(&off), (false, false));
    other.execute_batch("ROLLBACK").unwrap();
    assert_eq!(
        both(&ok(&mut system, "guards.killswitch_status", json!({}))),
        (false, false)
    );
}

/// Plan Appendix B: a rollback and the removal of an organ stay possible while nothing new may be made.
#[test]
fn what_was_changed_can_be_undone_while_the_switch_is_off() {
    let home = Home::new();
    let mut kernel = start_calm(&home);
    let folders: [(&str, &[u8]); 2] = [("tool-one", b"v1"), ("tool-two", b"v2")];
    let versions = stage_versions(&mut home.system(), &home, "tool-d", &folders);
    kernel.stop();
    for version in &versions {
        promote(&home, "tool-d", version);
    }
    home.config("killswitch.json", "{");
    let _kernel = start_calm(&home);
    let mut owner = home.owner();
    let now = ok(&mut owner, "guards.killswitch_status", json!({}));
    assert_eq!(both(&now), (false, false));
    let back = json!({"artifact_id": "tool-d", "sha256": versions[0]});
    let receipt = ok(&mut owner, "store.rollback", back);
    assert_eq!(receipt["outcome"], json!("rolled_back"), "{receipt}");
    ok(
        &mut owner,
        "store.archive_organ",
        json!({"artifact_id": "tool-d"}),
    );
}

/// It has a method of its own, and nobody turns it on in a program that is not a part of a sealed checkout. How it is with a seal stands
/// in `rollout.rs`.
#[test]
fn automatic_promotion_is_shown_and_nobody_turns_it_on_without_the_seal() {
    let home = Home::new();
    home.config("autopromote.json", r#"{"enabled":true}"#);
    let _kernel = start_calm(&home);
    let mut owner = home.owner();
    let now = ok(&mut owner, "guards.killswitch_status", json!({}));
    assert_eq!(now["autopromote"]["switched_on"], json!(true));
    // This program is not a part of a sealed checkout.
    assert_eq!(now["autopromote"]["may_promote"], json!(false), "{now}");
    let answer = owner.call("guards.set_killswitch", json!({"autopromote": true}));
    assert_eq!(answer["error"]["code"], json!(-32602), "{answer}");
    let ask = |enabled: bool| json!({"enabled": enabled});
    let answer = owner.call("guards.set_autopromote", ask(true));
    assert_eq!(answer["error"]["data"]["code"], "ERR_RING0_UNSEALED");
    // Off is always possible.
    let now = ok(&mut owner, "guards.set_autopromote", ask(false));
    assert_eq!(now["autopromote"]["switched_on"], json!(false));
}
