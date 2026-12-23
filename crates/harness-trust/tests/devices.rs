//! A device comes in with an invitation, is known by its token, and is gone when it is removed.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_protocol::contracts_generated::eval_generated::{
    ApprovalDecision, ApprovalDecisionKind, ApprovalKind, ApprovalScope,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, SemVer};
use harness_trust::approvals::{
    Action, ApprovalKey, Approvals, Devices, Effect, MemoryApprovals, MemoryDevices,
};
use harness_trust::secrets::MemoryStore;
use harness_trust::{Code, Result};
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

const NOW: i64 = 1_767_323_045_000;
const MINUTE: i64 = 60_000;

/// An ordinary invitation needs no key.
fn no_key() -> Result<Arc<Approvals>> {
    panic!("nobody needs the key here")
}

fn devices() -> (Arc<MemoryDevices>, Devices) {
    let store = Arc::new(MemoryDevices::default());
    (store.clone(), Devices::new(store))
}

#[test]
fn a_device_is_paired_known_and_removed() {
    let (store, devices) = devices();
    let invitation = devices.invite(false, NOW).unwrap();
    assert_eq!(invitation.expires_at.0, "2026-01-02T03:09:05Z");
    assert!(
        !format!("{invitation:?}").contains(|letter: char| letter == '"' && false)
            && format!("{invitation:?}").contains("***")
    );
    let code = invitation.code.show_once();
    let (device, token) = devices.pair(&code, " Το κινητό μου ", no_key, NOW).unwrap();
    assert_eq!(device.name, "Το κινητό μου");
    assert_eq!(format!("{token:?}"), "***");
    let token = token.show_once();
    assert_eq!(devices.verify(&token).unwrap(), device);
    // The store has the hash and neither the token nor the invitation.
    let printed = format!("{store:?} {devices:?}");
    assert!(
        printed.contains(&device.token_sha256.0)
            && !printed.contains(&*token)
            && !printed.contains(&*code)
    );
    assert_eq!(device.token_sha256.0, harness_trust_sha256(&token));

    let approvals = Approvals::new(
        Arc::new(MemoryApprovals::default()),
        Arc::new(MemoryDevices::default()),
        ApprovalKey::of(&MemoryStore::default()).unwrap(),
    );
    assert_eq!(
        devices.revoke(&device.device_id, &approvals, NOW).unwrap(),
        0
    );
    assert_eq!(devices.verify(&token).unwrap_err().code(), Code::NotFound);
    assert_eq!(
        devices
            .revoke(&device.device_id, &approvals, NOW)
            .unwrap_err()
            .code(),
        Code::NotFound
    );
}

/// The ledger compares with the SHA-256 of the text of the token, in small hexadecimal letters.
fn harness_trust_sha256(text: &str) -> String {
    use sha2::Digest;
    use std::fmt::Write;
    sha2::Sha256::digest(text.as_bytes())
        .iter()
        .fold(String::new(), |mut out, byte| {
            write!(out, "{byte:02x}").unwrap();
            out
        })
}

#[test]
fn an_invitation_works_once_and_not_for_long() {
    let (_, devices) = devices();
    assert_eq!(
        devices.pair("x", "a", no_key, NOW).unwrap_err().code(),
        Code::NotFound
    );
    let code = devices.invite(false, NOW).unwrap().code.show_once();
    // A bad name does not use it up.
    for name in ["", "  ", "two\nlines", &"x".repeat(101)] {
        assert_eq!(
            devices.pair(&code, name, no_key, NOW).unwrap_err().code(),
            Code::InvalidInput
        );
    }
    devices.pair(&code, "a", no_key, NOW + 4 * MINUTE).unwrap();
    assert_eq!(
        devices
            .pair(&code, "b", no_key, NOW + 4 * MINUTE)
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let late = devices.invite(false, NOW).unwrap().code.show_once();
    assert_eq!(
        devices
            .pair(&late, "c", no_key, NOW + 5 * MINUTE)
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        devices.pair(&late, "c", no_key, NOW).unwrap_err().code(),
        Code::NotFound
    );
    // A new one ends the old one.
    let (old, new) = (
        devices.invite(false, NOW).unwrap().code.show_once(),
        devices.invite(false, NOW).unwrap().code.show_once(),
    );
    assert_eq!(
        devices.pair(&old, "d", no_key, NOW).unwrap_err().code(),
        Code::NotFound
    );
    devices.pair(&new, "d", no_key, NOW).unwrap();
}

#[test]
fn guessing_ends_the_invitation() {
    let (_, devices) = devices();
    let code = devices.invite(false, NOW).unwrap().code.show_once();
    for _ in 0..5 {
        assert_eq!(
            devices.pair("0", "a", no_key, NOW).unwrap_err().code(),
            Code::NotFound
        );
    }
    assert_eq!(
        devices.pair(&code, "a", no_key, NOW).unwrap_err().code(),
        Code::NotFound
    );
    // Four wrong ones do not.
    let code = devices.invite(false, NOW).unwrap().code.show_once();
    for _ in 0..4 {
        assert!(devices.pair("0", "a", no_key, NOW).is_err());
    }
    devices.pair(&code, "a", no_key, NOW).unwrap();
}

#[test]
fn of_two_devices_with_one_invitation_one_comes_in() {
    for _ in 0..50 {
        let (_, devices) = devices();
        let code = devices.invite(false, NOW).unwrap().code.show_once();
        let count = AtomicUsize::new(0);
        std::thread::scope(|threads| {
            for _ in 0..4 {
                threads.spawn(|| {
                    count.fetch_add(
                        usize::from(devices.pair(&code, "a", no_key, NOW).is_ok()),
                        Ordering::SeqCst,
                    )
                });
            }
        });
        assert_eq!(count.load(Ordering::SeqCst), 1);
    }
}

#[test]
fn a_removed_device_takes_its_yes_with_it() {
    let (_, devices) = devices();
    let store = Arc::new(MemoryApprovals::default());
    let approvals = Approvals::new(
        store.clone(),
        Arc::new(MemoryDevices::default()),
        ApprovalKey::of(&MemoryStore::default()).unwrap(),
    );
    let code = devices.invite(false, NOW).unwrap().code.show_once();
    let (device, _) = devices.pair(&code, "phone", no_key, NOW).unwrap();
    let action = Action {
        session_id: Id("s1".to_owned()),
        project_id: Id("p1".to_owned()),
        run_id: None,
        kind: ApprovalKind::ToolExec,
        ring: None,
        summary: "Τρέχει make".to_owned(),
        payload: json!({"command": {"shell": "make"}})
            .as_object()
            .unwrap()
            .clone(),
        principal: device.device_id.clone(),
        grant_id: Some(device.device_id.clone()),
        target: "make".to_owned(),
        scopes: vec![ApprovalScope(".".to_owned())],
        policy_version: SemVer("1.0.0".to_owned()),
        base_revision: None,
        eval_receipt_sha256: None,
        critic_receipt_sha256: None,
        issuer: serde_json::from_value(json!({"kind": "worker", "id": "w1"})).unwrap(),
    };
    let record = approvals
        .create(&action, NOW, Duration::from_secs(600))
        .unwrap()
        .record;
    let decision = ApprovalDecision {
        approval_id: record.approval_id.clone(),
        decision: ApprovalDecisionKind::Approved,
        short_code: None,
        decided_by: device.decider().principal,
        decided_by_surface: serde_json::from_value(json!("mobile")).unwrap(),
        decision_revision: 0,
        decided_utc: record.created_at.clone(),
    };
    approvals.decide(&device.decider(), &decision, NOW).unwrap();
    assert_eq!(
        devices.revoke(&device.device_id, &approvals, NOW).unwrap(),
        1
    );
    let effect = Effect {
        command_id: Id("c1".to_owned()),
        kind: "outbox".to_owned(),
        value: json!({}),
    };
    assert_eq!(
        approvals
            .consume(&record.approval_id, &action, effect, NOW)
            .unwrap_err()
            .code(),
        Code::Denied
    );
    assert!(store.effects().is_empty());
}
