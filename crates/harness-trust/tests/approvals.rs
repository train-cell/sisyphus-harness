//! An approval is for one exact action, for one person, for a short time, and it works once.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_protocol::contracts_generated::eval_generated::{
    ApprovalDecision, ApprovalDecisionKind, ApprovalKind, ApprovalRecord, ApprovalScope,
    ApprovalStatus,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, Principal, SemVer, Sha256};
use harness_trust::approvals::{
    Action, ApprovalKey, ApprovalStore, Approvals, CHANGE, Decider, Effect, JOB, MemoryApprovals,
    MemoryDevices, Review, Rows, Sealed,
};
use harness_trust::permission::{Answerer, Ring};
use harness_trust::secrets::{
    Cost, MemoryStore, Secret, SecretName, SecretStatus, SecretStore, VaultStore,
};
use harness_trust::{Code, Result};
use proptest::prelude::*;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// 2026-01-02T03:04:05Z in milliseconds. Time comes in as a number, so no test waits.
const NOW: i64 = 1_767_323_045_000;
const MINUTE: i64 = 60_000;
const LIFE: Duration = Duration::from_secs(600);

/// stands in: the ledger of the kernel, which this crate does not know. The same rules are shown with the real one in
/// `crates/harness-kernel/tests/trust_approvals.rs` and `trust_review.rs`.
struct Place {
    secrets: MemoryStore,
    store: Arc<MemoryApprovals>,
    approvals: Approvals,
}

fn place() -> Place {
    let store = Arc::new(MemoryApprovals::default());
    let secrets = MemoryStore::default();
    let approvals = Approvals::new(
        store.clone(),
        Arc::new(MemoryDevices::default()),
        ApprovalKey::of(&secrets).unwrap(),
    );
    Place {
        secrets,
        store,
        approvals,
    }
}

fn id(text: &str) -> Id {
    Id(text.to_owned())
}

fn principal(kind: &str, own: &str) -> Principal {
    serde_json::from_value(json!({"kind": kind, "id": own})).unwrap()
}

fn action() -> Action {
    Action {
        session_id: id("s1"),
        project_id: id("p1"),
        run_id: Some(id("r1")),
        kind: ApprovalKind::ExternalAction,
        ring: Some(Ring::Ring3),
        summary: "Στέλνει τον κλάδο main στο example.com".to_owned(),
        payload: json!({"command": {"shell": "git push origin main"}, "folder": "."})
            .as_object()
            .unwrap()
            .clone(),
        principal: id("owner"),
        grant_id: None,
        target: "https://example.com/repo.git".to_owned(),
        scopes: vec![ApprovalScope("main".to_owned())],
        policy_version: SemVer("1.0.0-r0123456789abcdef".to_owned()),
        base_revision: Some("a".repeat(40)),
        eval_receipt_sha256: Some(Sha256("b".repeat(64))),
        critic_receipt_sha256: Some(Sha256("c".repeat(64))),
        issuer: principal("worker", "w1"),
    }
}

fn owner() -> Decider {
    Decider {
        principal: principal("owner", "owner"),
        grant_id: None,
    }
}

fn decision(record: &ApprovalRecord, yes: bool) -> ApprovalDecision {
    ApprovalDecision {
        approval_id: record.approval_id.clone(),
        decision: if yes {
            ApprovalDecisionKind::Approved
        } else {
            ApprovalDecisionKind::Denied
        },
        short_code: None,
        decided_by: principal("owner", "owner"),
        decided_by_surface: serde_json::from_value(json!("tui")).unwrap(),
        decision_revision: record.decision_revision,
        decided_utc: record.created_at.clone(),
    }
}

fn effect() -> Effect {
    Effect {
        command_id: id("c1"),
        kind: "outbox".to_owned(),
        value: json!({"send": "it"}),
    }
}

impl Place {
    fn key(&self) -> ApprovalKey {
        ApprovalKey::of(&self.secrets).unwrap()
    }

    fn pending(&self) -> Sealed {
        self.approvals.create(&action(), NOW, LIFE).unwrap().record
    }

    fn approved(&self) -> Sealed {
        let record = self.pending();
        self.approvals
            .decide(&owner(), &decision(&record, true), NOW + MINUTE)
            .unwrap()
    }

    fn consume(&self, record: &Sealed, now: &Action, at: i64) -> Result<Sealed> {
        self.approvals
            .consume(&record.approval_id, now, effect(), at)
    }
}

#[test]
fn an_approval_is_asked_for_given_and_used_once() {
    let place = place();
    let created = place.approvals.create(&action(), NOW, LIFE).unwrap();
    let record = &created.record;
    harness_protocol::validate(
        "ApprovalRecord",
        &serde_json::to_value(&record.record).unwrap(),
    )
    .unwrap();
    assert_eq!(
        (record.status, record.decision_revision),
        (ApprovalStatus::Pending, 0)
    );
    assert_eq!(
        (
            record.created_at.0.as_str(),
            record.expires_at_utc.0.as_str()
        ),
        ("2026-01-02T03:04:05Z", "2026-01-02T03:14:05Z")
    );
    assert_eq!(
        record.payload_sha256.0,
        harness_protocol::canonical::canonical_sha256(&Value::Object(action().payload))
    );
    // Before the yes it is good for nothing.
    assert_eq!(
        place.consume(record, &action(), NOW).unwrap_err().code(),
        Code::ApprovalRequired
    );

    let approved = place
        .approvals
        .decide(&owner(), &decision(record, true), NOW + MINUTE)
        .unwrap();
    assert_eq!(
        (approved.status, approved.decision_revision),
        (ApprovalStatus::Approved, 1)
    );
    assert_ne!(approved.receipt_mac, record.receipt_mac);
    assert_eq!(
        serde_json::to_value(approved.resolved_by_surface).unwrap(),
        json!("tui")
    );
    assert!(place.store.effects().is_empty());
    let used = place
        .consume(&approved, &action(), NOW + 2 * MINUTE)
        .unwrap();
    assert_eq!(
        used.consumed_at_utc.as_ref().unwrap().0,
        "2026-01-02T03:06:05Z"
    );
    harness_protocol::validate(
        "ApprovalRecord",
        &serde_json::to_value(&used.record).unwrap(),
    )
    .unwrap();
    assert_eq!(place.store.effects(), [effect()]);
    for _ in 0..2 {
        assert_eq!(
            place
                .consume(&approved, &action(), NOW + 2 * MINUTE)
                .unwrap_err()
                .code(),
            Code::CommandConflict
        );
    }
    assert_eq!(place.store.effects().len(), 1);
    // The same action needs a new approval, and that is another one.
    let again = place.pending();
    assert!(
        again.nonce != record.nonce
            && again.approval_id != record.approval_id
            && again.receipt_mac != record.receipt_mac
    );
}

#[test]
fn an_answer_is_final() {
    let place = place();
    // A yes too: nobody can turn it around or give it again.
    let approved = place.approved();
    for yes in [true, false] {
        let mut again = decision(&approved, yes);
        again.decision_revision = 1;
        let error = place.approvals.decide(&owner(), &again, NOW).unwrap_err();
        assert_eq!(error.code(), Code::CommandConflict);
    }
    place.consume(&approved, &action(), NOW).unwrap();
    let record = place.pending();
    let denied = place
        .approvals
        .decide(&owner(), &decision(&record, false), NOW)
        .unwrap();
    assert_eq!(denied.status, ApprovalStatus::Denied);
    assert_eq!(
        place.consume(&denied, &action(), NOW).unwrap_err().code(),
        Code::Denied
    );
    for revision in [0, 1] {
        let mut yes = decision(&record, true);
        yes.decision_revision = revision;
        assert_eq!(
            place
                .approvals
                .decide(&owner(), &yes, NOW)
                .unwrap_err()
                .code(),
            Code::CommandConflict
        );
    }
}

#[test]
fn time_ends_an_approval_before_and_after_the_yes() {
    let place = place();
    let end = NOW + 10 * MINUTE;
    let record = place.pending();
    assert_eq!(
        place
            .approvals
            .decide(&owner(), &decision(&record, true), end)
            .unwrap_err()
            .code(),
        Code::ApprovalExpired
    );
    // It is written down as expired, so an earlier clock does not bring it back.
    assert_eq!(
        place
            .store
            .load(&record.approval_id)
            .unwrap()
            .unwrap()
            .status,
        ApprovalStatus::Expired
    );
    assert_eq!(
        place
            .approvals
            .decide(&owner(), &decision(&record, true), NOW)
            .unwrap_err()
            .code(),
        Code::ApprovalExpired
    );
    let approved = place.approved();
    assert_eq!(
        place.consume(&approved, &action(), end).unwrap_err().code(),
        Code::ApprovalExpired
    );
    assert_eq!(
        place.consume(&approved, &action(), NOW).unwrap_err().code(),
        Code::ApprovalExpired
    );
    let last = place.approved();
    let used = place.consume(&last, &action(), end - 1).unwrap();
    assert_eq!(
        used.consumed_at_utc.as_ref().unwrap().0,
        "2026-01-02T03:14:04.999Z"
    );
    harness_protocol::validate(
        "ApprovalRecord",
        &serde_json::to_value(&used.record).unwrap(),
    )
    .unwrap();
    // A question that is over is not shown, also before anybody swept.
    let (one, two) = (place.pending(), place.pending());
    assert!(place.approvals.pending(end).unwrap().questions.is_empty());
    // A sweep writes it down for all.
    assert_eq!(place.approvals.pending(NOW).unwrap().questions.len(), 2);
    assert_eq!(place.approvals.expire_due(end).unwrap(), 2);
    assert!(place.approvals.pending(NOW).unwrap().questions.is_empty());
    for record in [one, two] {
        assert_eq!(
            place
                .store
                .load(&record.approval_id)
                .unwrap()
                .unwrap()
                .status,
            ApprovalStatus::Expired
        );
    }
    for life in [Duration::ZERO, Duration::from_secs(8 * 24 * 3600)] {
        assert_eq!(
            place
                .approvals
                .create(&action(), NOW, life)
                .unwrap_err()
                .code(),
            Code::InvalidInput
        );
    }
}

#[test]
fn only_the_person_it_is_for_can_decide() {
    let place = place();
    let try_as =
        |kind: &str, own: &str, grant: Option<&str>, change: &dyn Fn(&mut ApprovalDecision)| {
            let record = place.pending();
            let decider = Decider {
                principal: principal(kind, own),
                grant_id: grant.map(id),
            };
            let mut decision = decision(&record, true);
            decision.decided_by = principal(kind, own);
            change(&mut decision);
            place
                .approvals
                .decide(&decider, &decision, NOW)
                .map_err(|error| error.code())
                .map(|record| record.status)
        };
    let as_it_is = |_: &mut ApprovalDecision| {};
    assert_eq!(
        try_as("owner", "owner", None, &as_it_is),
        Ok(ApprovalStatus::Approved)
    );
    assert_eq!(try_as("owner", "other", None, &as_it_is), Err(Code::Denied));
    // A program is nobody who can say yes, whatever its name is.
    for kind in ["worker", "cron", "system"] {
        assert_eq!(
            try_as(kind, "owner", None, &as_it_is),
            Err(Code::Denied),
            "{kind}"
        );
    }
    // A device has a grant of its own, and this approval is not for it.
    assert_eq!(
        try_as("device", "owner", Some("g1"), &as_it_is),
        Err(Code::Denied)
    );
    // What the message says about its sender does not count when the connection says something else.
    assert_eq!(
        try_as("owner", "owner", None, &|decision| decision.decided_by =
            principal("owner", "other")),
        Err(Code::Denied)
    );
    for surface in ["cron", "eval"] {
        let on = |decision: &mut ApprovalDecision| {
            decision.decided_by_surface = serde_json::from_value(json!(surface)).unwrap()
        };
        assert_eq!(
            try_as("owner", "owner", None, &on),
            Err(Code::Denied),
            "{surface}"
        );
    }
    assert_eq!(
        try_as("owner", "owner", None, &|decision| decision
            .decision_revision =
            1),
        Err(Code::CommandConflict)
    );
    assert_eq!(
        try_as("owner", "owner", None, &|decision| decision.approval_id =
            id("nobody")),
        Err(Code::NotFound)
    );
}

#[test]
fn a_device_decides_only_what_its_grant_is_for() {
    let place = place();
    let mut own = action();
    own.principal = id("phone");
    own.grant_id = Some(id("g1"));
    let decide = |grant: Option<&str>| {
        let record = place.approvals.create(&own, NOW, LIFE).unwrap().record;
        let mut decision = decision(&record, true);
        decision.decided_by = principal("device", "phone");
        let decider = Decider {
            principal: principal("device", "phone"),
            grant_id: grant.map(id),
        };
        place.approvals.decide(&decider, &decision, NOW)
    };
    let approved = decide(Some("g1")).unwrap();
    assert_eq!(decide(Some("g2")).unwrap_err().code(), Code::Denied);
    assert_eq!(decide(None).unwrap_err().code(), Code::Denied);
    // When the device is taken away, its yes and its open questions go with it. Others stay.
    let other = place.approved();
    assert_eq!(place.approvals.drop_grant(&id("g1")).unwrap(), 3);
    assert_eq!(
        place.consume(&approved, &own, NOW).unwrap_err().code(),
        Code::Denied
    );
    place.consume(&other, &action(), NOW).unwrap();
}

/// The grant has to fit the kind of the person, also when the record names the same one.
#[test]
fn a_grant_belongs_to_a_device_and_not_to_an_owner() {
    let place = place();
    for (kind, grant) in [("owner", Some("g1")), ("device", None), ("channel", None)] {
        let mut own = action();
        own.principal = id("somebody");
        own.grant_id = grant.map(id);
        let created = place.approvals.create(&own, NOW, LIFE).unwrap();
        let mut yes = decision(&created.record, true);
        yes.decided_by = principal(kind, "somebody");
        yes.short_code = Some(created.short_code);
        let decider = Decider {
            principal: principal(kind, "somebody"),
            grant_id: grant.map(id),
        };
        let error = place.approvals.decide(&decider, &yes, NOW).unwrap_err();
        assert_eq!(error.code(), Code::Denied, "{kind}");
    }
}

/// Every field of an action, changed one at a time after the yes.
#[test]
fn any_drift_needs_a_new_approval() {
    type Change = (&'static str, fn(&mut Action), Code);
    let changes: [Change; 17] = [
        (
            "session_id",
            |now| now.session_id = Id("s2".to_owned()),
            Code::ApprovalDrift,
        ),
        (
            "project_id",
            |now| now.project_id = Id("p2".to_owned()),
            Code::ApprovalDrift,
        ),
        ("run_id", |now| now.run_id = None, Code::ApprovalDrift),
        (
            "kind",
            |now| now.kind = ApprovalKind::ToolExec,
            Code::ApprovalDrift,
        ),
        ("summary", |now| now.summary.push('.'), Code::ApprovalDrift),
        (
            "payload",
            |now| drop(now.payload.insert("folder".to_owned(), json!("src"))),
            Code::ApprovalDrift,
        ),
        (
            "payload",
            |now| drop(now.payload.insert("more".to_owned(), Value::Null)),
            Code::ApprovalDrift,
        ),
        (
            "principal",
            |now| now.principal = Id("other".to_owned()),
            Code::ApprovalDrift,
        ),
        (
            "grant_id",
            |now| now.grant_id = Some(Id("g1".to_owned())),
            Code::ApprovalDrift,
        ),
        ("target", |now| now.target.push('x'), Code::ApprovalDrift),
        (
            "scopes",
            |now| now.scopes.push(ApprovalScope("dev".to_owned())),
            Code::ApprovalDrift,
        ),
        (
            "policy_version",
            |now| now.policy_version = SemVer("1.0.0-r0123456789abcdee".to_owned()),
            Code::ApprovalDrift,
        ),
        (
            "eval_receipt_sha256",
            |now| now.eval_receipt_sha256 = Some(Sha256("d".repeat(64))),
            Code::ApprovalDrift,
        ),
        (
            "critic_receipt_sha256",
            |now| now.critic_receipt_sha256 = None,
            Code::ApprovalDrift,
        ),
        (
            "issuer",
            |now| now.issuer.id = Id("w2".to_owned()),
            Code::ApprovalDrift,
        ),
        (
            "base_revision",
            |now| now.base_revision = Some("d".repeat(40)),
            Code::StaleBase,
        ),
        (
            "base_revision",
            |now| now.base_revision = None,
            Code::StaleBase,
        ),
    ];
    let place = place();
    for (field, change, code) in changes {
        let approved = place.approved();
        let mut now = action();
        change(&mut now);
        let error = place.consume(&approved, &now, NOW + MINUTE).unwrap_err();
        assert_eq!(error.code(), code, "{field}");
        assert!(error.message().contains(field), "{field}: {error}");
    }
    assert!(place.store.effects().is_empty());
}

/// Every member of the stored record, changed one at a time by somebody who can write into the database.
#[test]
fn a_changed_record_is_worth_nothing() {
    let schema: Value =
        serde_json::from_str(harness_protocol::contracts_generated::eval_generated::SCHEMA_TEXT)
            .unwrap();
    let members: Vec<&String> = schema["$defs"]["ApprovalRecord"]["properties"]
        .as_object()
        .unwrap()
        .keys()
        .collect();
    assert!(members.len() >= 24, "{members:?}");
    let other = |member: &str, old: &Value| match member {
        "approval_id" => None, // Another name is another record: tried below.
        "kind" => Some(json!("tool_exec")),
        "payload" => Some(json!({"command": {"shell": "git push --force"}})),
        "scopes" => Some(json!(["main", "dev"])),
        "status" => Some(json!("approved")),
        "resolved_by_surface" => Some(json!("studio")),
        "issuer" => Some(json!({"kind": "owner", "id": "owner"})),
        "decision_revision" => Some(json!(old.as_i64().unwrap() + 5)),
        "policy_version" => Some(json!("9.9.9")),
        "expires_at_utc" => Some(json!("2036-01-01T00:00:00Z")),
        "created_at" => Some(json!("2025-01-01T00:00:00Z")),
        "consumed_at_utc" => Some(json!("2026-01-02T03:04:06Z")),
        "payload_sha256" | "receipt_mac" | "eval_receipt_sha256" | "critic_receipt_sha256" => {
            Some(json!("0".repeat(64)))
        }
        "nonce" => Some(json!("0".repeat(64))),
        "base_revision" => Some(json!("0".repeat(40))),
        _ => Some(json!("other")),
    };
    for member in members {
        for is_pending in [true, false] {
            let place = place();
            let record = if is_pending {
                place.pending()
            } else {
                place.approved()
            };
            let mut value = serde_json::to_value(&record.record).unwrap();
            let Some(changed) = other(member, &value[member.as_str()]) else {
                continue;
            };
            if value[member.as_str()] == changed {
                continue;
            }
            value[member.as_str()] = changed;
            let changed = Sealed {
                record: serde_json::from_value(value).unwrap(),
                bound: record.bound.clone(),
            };
            assert!(place.store.swap(&record, &changed, None).unwrap());
            // The action follows the change, so only the seal can notice it.
            let follow = Action {
                session_id: changed.session_id.clone(),
                project_id: changed.project_id.clone(),
                run_id: changed.run_id.clone(),
                kind: changed.kind,
                ring: Some(Ring::Ring3),
                summary: changed.summary.clone(),
                payload: changed.payload.clone(),
                principal: changed.principal.clone(),
                grant_id: changed.grant_id.clone(),
                target: changed.target.clone(),
                scopes: changed.scopes.clone(),
                policy_version: changed.policy_version.clone(),
                base_revision: changed.base_revision.clone(),
                eval_receipt_sha256: changed.eval_receipt_sha256.clone(),
                critic_receipt_sha256: changed.critic_receipt_sha256.clone(),
                issuer: changed.issuer.clone(),
            };
            assert_eq!(
                place.consume(&changed, &follow, NOW).unwrap_err().code(),
                Code::ApprovalTampered,
                "{member}"
            );
            assert_eq!(
                place
                    .approvals
                    .decide(&owner(), &decision(&changed, true), NOW)
                    .unwrap_err()
                    .code(),
                Code::ApprovalTampered,
                "{member}"
            );
            // A yes that looks used is over for the store, so the list leaves it out. Nothing is won with it.
            let is_over = member == "consumed_at_utc" && !is_pending;
            let listed = place.approvals.pending(NOW).unwrap();
            let tampered = if is_over {
                vec![]
            } else {
                vec![record.approval_id.clone()]
            };
            assert_eq!(
                (listed.questions, listed.tampered),
                (vec![], tampered),
                "{member}"
            );
            assert!(place.store.effects().is_empty());
        }
    }
    // A record under the number of another one, and one that was sealed with another key.
    let (one, two) = (place(), place());
    let (mut first, second) = (one.approved(), one.pending());
    first.record.approval_id = second.approval_id.clone();
    assert!(one.store.swap(&second, &first, None).unwrap());
    assert_eq!(
        one.consume(&second, &action(), NOW).unwrap_err().code(),
        Code::ApprovalTampered
    );
    let foreign = two.approved();
    one.store.insert(&foreign).unwrap();
    assert_eq!(
        one.consume(&foreign, &action(), NOW).unwrap_err().code(),
        Code::ApprovalTampered
    );
}

/// One bad row must not keep people from everything else, and least of all from removing a device.
#[test]
fn a_changed_row_does_not_stop_the_others() {
    let place = place();
    let (bad, good, given) = (place.pending(), place.pending(), place.approved());
    let mut changed = bad.clone();
    changed.record.target.push('x');
    assert!(place.store.swap(&bad, &changed, None).unwrap());
    let listed = place.approvals.pending(NOW).unwrap();
    assert_eq!(listed.tampered, std::slice::from_ref(&bad.approval_id));
    assert_eq!(listed.questions.len(), 1);
    assert_eq!(listed.questions[0].record, good);
    let code = &listed.questions[0].short_code;
    assert_eq!(place.approvals.find(&id("owner"), code, NOW).unwrap(), good);
    place.consume(&given, &action(), NOW).unwrap();
    assert_eq!(place.approvals.expire_due(NOW + 10 * MINUTE).unwrap(), 1);
    // It is not made right by any of this.
    assert_eq!(
        place.store.load(&bad.approval_id).unwrap().unwrap(),
        changed
    );
}

/// The store may change a row only when it is the one that was shown to the caller.
#[test]
fn a_store_changes_only_what_the_caller_saw() {
    let place = place();
    let record = place.pending();
    let mut other = record.clone();
    other.record.receipt_mac.0 = "0".repeat(64);
    assert!(!place.store.swap(&other, &record, Some(&effect())).unwrap());
    let mut other = record.clone();
    other.record.decision_revision = 1;
    assert!(!place.store.swap(&other, &record, Some(&effect())).unwrap());
    assert!(place.store.effects().is_empty());
    assert_eq!(
        place.store.insert(&record).unwrap_err().code(),
        Code::CommandConflict
    );
}

/// Two rows with right seals that changed places: the yes for one action is not the yes for another one.
#[test]
fn a_row_in_the_place_of_another_is_noticed() {
    let place = place();
    let approved = place.approved();
    let store = Interrupted {
        inner: place.store.clone(),
        before: Mutex::new(None),
        instead: Some(approved.clone()),
    };
    let kernel = Approvals::new(
        Arc::new(store),
        Arc::new(MemoryDevices::default()),
        place.key(),
    );
    kernel
        .consume(&approved.approval_id, &action(), effect(), NOW)
        .unwrap();
    let error = kernel
        .consume(&id("another"), &action(), effect(), NOW)
        .unwrap_err();
    assert_eq!(error.code(), Code::ApprovalTampered);
}

type Hook = Box<dyn FnOnce() + Send>;

/// A store in which something else happens right before the first change.
struct Interrupted {
    inner: Arc<MemoryApprovals>,
    before: Mutex<Option<Hook>>,
    /// Given for every number.
    instead: Option<Sealed>,
}

impl std::fmt::Debug for Interrupted {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str("Interrupted")
    }
}

// stands in: a second program that is faster at one exact moment, or a store that somebody has changed
impl ApprovalStore for Interrupted {
    fn insert(&self, record: &Sealed) -> Result<()> {
        self.inner.insert(record)
    }

    fn load(&self, approval_id: &Id) -> Result<Option<Sealed>> {
        match &self.instead {
            Some(record) => Ok(Some(record.clone())),
            None => self.inner.load(approval_id),
        }
    }

    fn open(&self) -> Result<Rows> {
        self.inner.open()
    }

    fn of_run(&self, run_id: &Id) -> Result<Rows> {
        self.inner.of_run(run_id)
    }

    fn swap(&self, from: &Sealed, to: &Sealed, effect: Option<&Effect>) -> Result<bool> {
        let hook = self.before.lock().unwrap().take();
        if let Some(hook) = hook {
            hook();
        }
        self.inner.swap(from, to, effect)
    }

    fn take_try(&self, principal: &Id, now_ms: i64, window_ms: i64, limit: u32) -> Result<bool> {
        self.inner.take_try(principal, now_ms, window_ms, limit)
    }

    fn clear_tries(&self, principal: &Id) -> Result<()> {
        self.inner.clear_tries(principal)
    }
}

/// The device says yes at the very moment in which it is removed.
#[test]
fn a_yes_does_not_slip_through_while_its_device_is_removed() {
    let secrets = MemoryStore::default();
    let inner = Arc::new(MemoryApprovals::default());
    let device = Approvals::new(
        inner.clone(),
        Arc::new(MemoryDevices::default()),
        ApprovalKey::of(&secrets).unwrap(),
    );
    let mut own = action();
    own.principal = id("phone");
    own.grant_id = Some(id("g1"));
    let record = device.create(&own, NOW, LIFE).unwrap().record;
    let mut yes = decision(&record, true);
    yes.decided_by = principal("device", "phone");
    let decider = Decider {
        principal: principal("device", "phone"),
        grant_id: Some(id("g1")),
    };
    let hook: Hook = Box::new(move || drop(device.decide(&decider, &yes, NOW).unwrap()));
    let store = Interrupted {
        inner: inner.clone(),
        before: Mutex::new(Some(hook)),
        instead: None,
    };
    let kernel = Approvals::new(
        Arc::new(store),
        Arc::new(MemoryDevices::default()),
        ApprovalKey::of(&secrets).unwrap(),
    );
    assert_eq!(kernel.drop_grant(&id("g1")).unwrap(), 1);
    let error = kernel
        .consume(&record.approval_id, &own, effect(), NOW)
        .unwrap_err();
    assert_eq!(error.code(), Code::Denied);
    assert!(inner.effects().is_empty());
}

#[test]
fn the_short_code_names_an_approval_and_cannot_be_guessed() {
    let place = place();
    let created = place.approvals.create(&action(), NOW, LIFE).unwrap();
    let code = created.short_code.clone();
    assert!(
        code.len() == 9
            && code.as_bytes()[4] == b'-'
            && code
                .replace('-', "")
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'A'..=b'F').contains(&byte)),
        "{code}"
    );
    let other = place.approvals.create(&action(), NOW, LIFE).unwrap();
    assert_ne!(other.short_code, code);
    let find = |typed: &str, at: i64| {
        place
            .approvals
            .find(&id("owner"), typed, at)
            .map(|record| record.record.approval_id)
            .map_err(|error| error.code())
    };
    // As people type it: small, with spaces, and with the letters of a Greek keyboard.
    let greek: String = code
        .chars()
        .map(|letter| match letter {
            'A' => 'Α',
            'B' => 'β',
            'E' => 'Ε',
            '0' => 'O',
            other => other,
        })
        .collect();
    for typed in [
        code.clone(),
        code.to_lowercase(),
        format!(" {} ", code.replace('-', " ")),
        code.replace('-', ""),
        greek,
    ] {
        assert_eq!(
            find(&typed, NOW),
            Ok(created.record.approval_id.clone()),
            "{typed}"
        );
    }
    // The code alone allows nothing.
    assert_eq!(
        place
            .consume(&created.record, &action(), NOW)
            .unwrap_err()
            .code(),
        Code::ApprovalRequired
    );
    // Somebody else does not find it, also with the right code.
    assert_eq!(
        place
            .approvals
            .find(&id("other"), &code, NOW)
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let wrong = if code.starts_with("0000") {
        "1111-1111"
    } else {
        "0000-0000"
    };
    for typed in [wrong, "", "x", "ΩΩΩΩ-ΩΩΩΩ", wrong] {
        assert_eq!(find(typed, NOW), Err(Code::NotFound), "{typed}");
    }
    // After five wrong ones even the right one waits.
    assert_eq!(find(&code, NOW), Err(Code::TooManyTries));
    assert_eq!(find(&code, NOW + 14 * MINUTE), Err(Code::TooManyTries));
    let late = place
        .approvals
        .create(&action(), NOW + 15 * MINUTE, LIFE)
        .unwrap();
    assert_eq!(
        find(&late.short_code, NOW + 15 * MINUTE),
        Ok(late.record.approval_id.clone())
    );
    // The other person was not held up by this.
    assert_eq!(
        place
            .approvals
            .find(&id("other"), &code, NOW)
            .unwrap_err()
            .code(),
        Code::NotFound
    );
}

#[test]
fn a_channel_must_give_the_right_code() {
    let place = place();
    let mut own = action();
    own.principal = id("chat");
    own.grant_id = Some(id("g9"));
    let created = place.approvals.create(&own, NOW, LIFE).unwrap();
    let other = place.approvals.create(&own, NOW, LIFE).unwrap();
    let decider = Decider {
        principal: principal("channel", "chat"),
        grant_id: Some(id("g9")),
    };
    let decide = |code: Option<&str>| {
        let mut decision = decision(&created.record, true);
        decision.decided_by = principal("channel", "chat");
        decision.decided_by_surface = serde_json::from_value(json!("whatsapp")).unwrap();
        decision.short_code = code.map(str::to_owned);
        place
            .approvals
            .decide(&decider, &decision, NOW)
            .map(|record| record.status)
            .map_err(|error| error.code())
    };
    assert_eq!(decide(None), Err(Code::Denied));
    // The code of another question is a wrong one, and it counts.
    for _ in 0..5 {
        assert_eq!(decide(Some(&other.short_code)), Err(Code::Denied));
    }
    assert_eq!(decide(Some(&created.short_code)), Err(Code::TooManyTries));
    assert_eq!(
        place
            .store
            .load(&created.record.approval_id)
            .unwrap()
            .unwrap()
            .status,
        ApprovalStatus::Pending
    );
}

#[test]
fn of_many_answers_at_once_one_counts() {
    for _ in 0..50 {
        let place = place();
        let record = place.pending();
        let (yes, no) = (AtomicUsize::new(0), AtomicUsize::new(0));
        std::thread::scope(|threads| {
            for number in 0..6 {
                let (place, record, yes, no) = (&place, &record, &yes, &no);
                threads.spawn(move || {
                    match place
                        .approvals
                        .decide(&owner(), &decision(record, number % 2 == 0), NOW)
                    {
                        Ok(found) if found.status == ApprovalStatus::Approved => {
                            yes.fetch_add(1, Ordering::SeqCst)
                        }
                        Ok(_) => no.fetch_add(1, Ordering::SeqCst),
                        Err(error) => {
                            assert_eq!(error.code(), Code::CommandConflict);
                            0
                        }
                    }
                });
            }
        });
        assert_eq!(yes.load(Ordering::SeqCst) + no.load(Ordering::SeqCst), 1);
        let approved = place.approved();
        let used = AtomicUsize::new(0);
        std::thread::scope(|threads| {
            for _ in 0..6 {
                threads.spawn(|| match place.consume(&approved, &action(), NOW) {
                    Ok(_) => used.fetch_add(1, Ordering::SeqCst),
                    Err(error) => {
                        assert_eq!(error.code(), Code::CommandConflict);
                        0
                    }
                });
            }
        });
        assert_eq!(
            (used.load(Ordering::SeqCst), place.store.effects().len()),
            (1, 1)
        );
    }
}

#[test]
fn an_action_that_does_not_fit_the_contract_is_refused() {
    let changes: [fn(&mut Action); 7] = [
        |new| new.summary.clear(),
        |new| new.summary = "x".repeat(501),
        |new| new.scopes.clear(),
        |new| new.scopes.push(new.scopes[0].clone()),
        |new| new.target.clear(),
        |new| new.base_revision = Some("main".to_owned()),
        |new| new.principal = Id("με κενό".to_owned()),
    ];
    let place = place();
    for (number, change) in changes.into_iter().enumerate() {
        let mut new = action();
        change(&mut new);
        assert_eq!(
            place.approvals.create(&new, NOW, LIFE).unwrap_err().code(),
            Code::InvalidInput,
            "change {number}"
        );
    }
    assert!(place.approvals.pending(NOW).unwrap().questions.is_empty());
}

#[test]
fn the_key_is_made_once_and_shows_nothing() {
    let secrets = MemoryStore::default();
    let store = Arc::new(MemoryApprovals::default());
    let first = Approvals::new(
        store.clone(),
        Arc::new(MemoryDevices::default()),
        ApprovalKey::of(&secrets).unwrap(),
    );
    let created = first.create(&action(), NOW, LIFE).unwrap();
    // The program starts again: the same key, the same code.
    let second = Approvals::new(
        store,
        Arc::new(MemoryDevices::default()),
        ApprovalKey::of(&secrets).unwrap(),
    );
    assert_eq!(
        second.find(&id("owner"), &created.short_code, NOW).unwrap(),
        created.record
    );
    assert_eq!(format!("{:?}", ApprovalKey::of(&secrets).unwrap()), "***");
    assert!(!format!("{first:?}").contains("key: ["));
}

/// Whoever may store and remove secrets, or name one for a provider, must not get at the key of the approvals.
#[test]
fn no_name_of_a_secret_leads_to_the_key() {
    let folder = tempfile::tempdir().unwrap();
    let passphrase = Secret::new(b"only for this test".to_vec()).unwrap();
    let vault = || {
        VaultStore::open_with(
            &folder.path().join("secrets/vault.enc"),
            &passphrase,
            Cost::LOWEST,
        )
        .unwrap()
    };
    let rows = Arc::new(MemoryApprovals::default());
    let first = Approvals::new(
        rows.clone(),
        Arc::new(MemoryDevices::default()),
        ApprovalKey::of(&vault()).unwrap(),
    );
    let created = first.create(&action(), NOW, LIFE).unwrap();
    let guesses = [
        "approval-key",
        "own:approval-key",
        "own.approval-key",
        "own-approval-key",
        ":approval-key",
        "OWN:approval-key",
    ];
    for name in guesses
        .into_iter()
        .filter_map(|name| SecretName::new(name).ok())
    {
        let vault = vault();
        assert_eq!(
            vault.status(&name).unwrap(),
            SecretStatus::Missing,
            "{name:?}"
        );
        vault
            .set(&name, Secret::new("0".repeat(64).into_bytes()).unwrap())
            .unwrap();
        assert!(vault.delete(&name).unwrap());
    }
    // The vault was closed and opened again and again, and the key is the same.
    let second = Approvals::new(
        rows,
        Arc::new(MemoryDevices::default()),
        ApprovalKey::of(&vault()).unwrap(),
    );
    assert_eq!(
        second.find(&id("owner"), &created.short_code, NOW).unwrap(),
        created.record
    );
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 300, failure_persistence: None, ..ProptestConfig::default() })]

    /// The order of the members of a payload says nothing, and every other difference does.
    #[test]
    fn a_payload_is_compared_by_its_content(names in prop::collection::btree_set("[a-zα-ω]{1,6}", 2..6), number in any::<i32>()) {
        let place = place();
        let mut new = action();
        new.payload = names.iter().map(|name| (name.clone(), json!(number))).collect();
        let record = place.approvals.create(&new, NOW, LIFE).unwrap().record;
        let approved = place.approvals.decide(&owner(), &decision(&record, true), NOW).unwrap();
        let mut now = new.clone();
        now.payload = names.iter().rev().map(|name| (name.clone(), json!(number))).collect();
        let mut other = now.clone();
        other.payload[names.first().unwrap()] = json!(i64::from(number) + 1);
        prop_assert_eq!(place.consume(&approved, &other, NOW).unwrap_err().code(), Code::ApprovalDrift);
        place.consume(&approved, &now, NOW).unwrap();
    }
}

/// Ordinary work in the project, which a review may answer.
fn ordinary() -> Action {
    Action {
        kind: ApprovalKind::ToolExec,
        ring: None,
        ..action()
    }
}

fn review() -> Review {
    Review {
        model: "reviewer-1".to_owned(),
        reason: "Αντιγράφει ένα αρχείο μέσα στο έργο".to_owned(),
    }
}

#[test]
fn the_yes_of_a_review_is_for_one_action_works_once_and_says_who_gave_it() {
    let place = place();
    let given = place
        .approvals
        .by_review(&ordinary(), review(), NOW, LIFE)
        .unwrap();
    harness_protocol::validate(
        "ApprovalRecord",
        &serde_json::to_value(&given.record).unwrap(),
    )
    .unwrap();
    assert_eq!(given.status, ApprovalStatus::Approved);
    assert_eq!(
        given.answered_by(),
        Some(&principal("system", "auto-review"))
    );
    assert_eq!(given.review(), Some(&review()));
    assert_eq!(given.answerer(), Answerer::Review);
    // Nobody was asked, so nothing waits. The review of the run shows it with the other answers.
    assert!(place.approvals.pending(NOW).unwrap().questions.is_empty());
    let answers = place.approvals.answers(&id("r1")).unwrap();
    assert_eq!(answers.given, std::slice::from_ref(&given));
    let mut other = ordinary();
    other.payload["folder"] = json!("src");
    let drift = place.consume(&given, &other, NOW + 1).unwrap_err();
    assert_eq!(drift.code(), Code::ApprovalDrift);
    let used = place.consume(&given, &ordinary(), NOW + 1).unwrap();
    assert_eq!(used.answerer(), Answerer::Review);
    let again = place.consume(&given, &ordinary(), NOW + 2).unwrap_err();
    assert_eq!(again.code(), Code::CommandConflict);
    let late = place
        .approvals
        .by_review(&ordinary(), review(), NOW, LIFE)
        .unwrap();
    let after = NOW + i64::try_from(LIFE.as_millis()).unwrap();
    assert_eq!(
        place.consume(&late, &ordinary(), after).unwrap_err().code(),
        Code::ApprovalExpired
    );
}

#[test]
fn a_review_has_no_word_about_a_ring_or_about_what_leaves_this_computer() {
    let place = place();
    let with = |change: fn(&mut Action)| {
        let mut action = ordinary();
        change(&mut action);
        action
    };
    for wrong in [
        action(),
        with(|action| action.ring = Some(Ring::Ring2b)),
        with(|action| action.ring = Some(Ring::Ring3)),
        with(|action| action.ring = Some(Ring::Ring0)),
        with(|action| action.kind = ApprovalKind::ExternalAction),
        with(|action| action.kind = ApprovalKind::WorktreeMerge),
        with(|action| action.kind = ApprovalKind::Screenshot),
        with(|action| {
            action.principal = id("dev_1");
            action.grant_id = Some(id("dev_1"));
        }),
    ] {
        let refused = place.approvals.by_review(&wrong, review(), NOW, LIFE);
        assert_eq!(refused.unwrap_err().code(), Code::Denied, "{wrong:?}");
    }
    assert!(place.store.open().unwrap().records.is_empty());
    // The rules say now that a person decides. The yes from before does not count for that.
    let given = place
        .approvals
        .by_review(&ordinary(), review(), NOW, LIFE)
        .unwrap();
    let ring = with(|action| action.ring = Some(Ring::Ring3));
    let refused = place.consume(&given, &ring, NOW + 1).unwrap_err();
    assert_eq!(refused.code(), Code::Denied);
}

#[test]
fn nobody_makes_the_yes_of_a_review_pass_for_the_yes_of_a_person() {
    let place = place();
    let given = place
        .approvals
        .by_review(&ordinary(), review(), NOW, LIFE)
        .unwrap();
    for change in [
        |bound: &mut harness_trust::approvals::Bound| bound.review = None,
        |bound: &mut harness_trust::approvals::Bound| {
            bound.answered_by = Some(principal("owner", "owner"));
        },
        |bound: &mut harness_trust::approvals::Bound| {
            bound.review.as_mut().unwrap().reason = "x".to_owned();
        },
    ] {
        let mut changed = given.clone();
        change(changed.bound.as_mut().unwrap());
        assert_eq!(changed.answerer(), Answerer::Review);
        assert!(place.store.swap(&given, &changed, None).unwrap());
        let refused = place.consume(&given, &ordinary(), NOW + 1).unwrap_err();
        assert_eq!(refused.code(), Code::ApprovalTampered);
        assert!(place.store.swap(&changed, &given, None).unwrap());
    }
    // A person who says yes is a person.
    assert_eq!(place.approved().answerer(), Answerer::Person);
}

/// Work that a review and a person can be asked about, with this content of its file.
fn started(text: &str, content: &str) -> Action {
    let request = json!({"command": {"shell": text}, "tool_class": "shell"});
    let payload = json!({"request": request, "files": {"φτιάξε.sh": content}, "wall_ms": 1000});
    Action {
        payload: payload.as_object().unwrap().clone(),
        ..ordinary()
    }
}

#[test]
fn whoever_asks_a_person_ends_every_yes_of_a_review_to_the_command() {
    let place = place();
    let approvals = &place.approvals;
    let now = started("sh φτιάξε.sh", "one");
    let by_review = |action: &Action| approvals.by_review(action, review(), NOW, LIFE).unwrap();
    let by_person = |action: &Action| {
        let asked = approvals.create(action, NOW, LIFE).unwrap().record;
        let answer = decision(&asked, true);
        approvals.decide(&owner(), &answer, NOW).unwrap()
    };
    let moved = Action {
        base_revision: Some("d".repeat(40)),
        ..now.clone()
    };
    let mut longer = now.clone();
    longer.payload["wall_ms"] = json!(2000);
    let ended = [
        by_review(&now),
        by_review(&now),
        by_review(&started("sh φτιάξε.sh", "two")),
        by_review(&moved),
        by_review(&longer),
    ];
    let other_run = Action {
        run_id: Some(id("r2")),
        ..now.clone()
    };
    // A person who said yes to another state has said nothing about this one, and has taken nothing back.
    let kept = [
        by_person(&started("sh φτιάξε.sh", "two")),
        by_person(&moved),
        by_person(&longer),
        by_review(&started("sh άλλο.sh", "one")),
        by_person(&action()),
        by_review(&other_run),
    ];
    assert_eq!(approvals.before_asking(&now, NOW).unwrap(), None);
    let status = |record: &Sealed| {
        let stored = place.store.load(&record.approval_id).unwrap().unwrap();
        stored.status
    };
    assert!(
        ended
            .iter()
            .all(|one| status(one) == ApprovalStatus::Expired)
    );
    assert!(
        kept.iter()
            .all(|one| status(one) == ApprovalStatus::Approved)
    );
    // The yes of a person to exactly this is the answer, whoever the question would go to now.
    let given = by_person(&now);
    by_review(&now);
    let to_a_device = Action {
        principal: id("dev_1"),
        grant_id: Some(id("dev_1")),
        ..now.clone()
    };
    let answer = approvals.before_asking(&to_a_device, NOW).unwrap().unwrap();
    assert_eq!(answer.record, given);
    place.consume(&given, &now, NOW).unwrap();
    assert_eq!(approvals.before_asking(&now, NOW).unwrap(), None);
    // One whose time is over is none.
    let late = by_person(&now);
    let after = NOW + i64::try_from(LIFE.as_millis()).unwrap();
    assert_eq!(approvals.before_asking(&now, after).unwrap(), None);
    let refused = place.consume(&late, &now, after).unwrap_err();
    assert_eq!(refused.code(), Code::ApprovalExpired);
    // Something that is no command has no other yes.
    let sent = place.approved();
    assert_eq!(approvals.before_asking(&action(), NOW).unwrap(), None);
    assert_eq!(status(&sent), ApprovalStatus::Approved);
}

/// The caller keeps every review away from a run with a no, whatever the next command is (`trust.review_allow`).
#[test]
fn a_no_is_known_for_the_whole_run() {
    let place = place();
    let approvals = &place.approvals;
    let (run, other_run) = (id("r1"), id("r2"));
    let now = started("sh φτιάξε.sh", "one");
    assert_eq!(now.run_id.as_ref(), Some(&run));
    let ask = || approvals.create(&now, NOW, LIFE).unwrap().record;
    let (first, second) = (ask(), ask());
    // A question that nobody has answered is no no, and neither is a yes.
    approvals
        .decide(&owner(), &decision(&first, true), NOW)
        .unwrap();
    approvals.by_review(&now, review(), NOW, LIFE).unwrap();
    assert!(!approvals.has_no(&run).unwrap());
    let no = decision(&second, false);
    let said = approvals.decide(&owner(), &no, NOW).unwrap();
    assert!(approvals.has_no(&run).unwrap());
    assert!(!approvals.has_no(&other_run).unwrap());
    // Whoever turns it into a yes in the store has not taken it back.
    let mut changed = said.clone();
    changed.record.status = ApprovalStatus::Approved;
    assert!(place.store.swap(&said, &changed, None).unwrap());
    assert!(approvals.has_no(&run).unwrap());
}

/// Whoever has asked is gone. The answer would reach nobody, so there is none, and what a person has said before stays.
#[test]
fn the_questions_of_a_lost_worker_end_without_an_answer() {
    let place = place();
    let approvals = &place.approvals;
    let mine = started("sh φτιάξε.sh", "one");
    let mut theirs = mine.clone();
    theirs.run_id = Some(id("r2"));
    let ask = |action: &Action| approvals.create(action, NOW, LIFE).unwrap().record;
    let (open, answered, other) = (ask(&mine), ask(&mine), ask(&theirs));
    approvals
        .decide(&owner(), &decision(&answered, true), NOW)
        .unwrap();
    assert_eq!(approvals.close_questions(&id("r1")).unwrap(), 1);
    assert_eq!(approvals.close_questions(&id("r1")).unwrap(), 0);
    let waiting = approvals.pending(NOW).unwrap().questions;
    let ids: Vec<_> = waiting.iter().map(|one| &one.record.approval_id).collect();
    assert_eq!(ids, [&other.approval_id]);
    assert!(!approvals.has_no(&id("r1")).unwrap());
    assert!(approvals.is_yes(&answered.approval_id).unwrap());
    assert!(!approvals.is_yes(&open.approval_id).unwrap());
    let late = approvals.decide(&owner(), &decision(&open, true), NOW);
    assert_eq!(late.unwrap_err().code(), Code::ApprovalExpired);
}

// ---------- a change of the harness (D67) ----------

/// The question to the owner about a change of the harness.
fn change() -> Action {
    Action {
        run_id: None,
        kind: ApprovalKind::WorktreeMerge,
        ring: Some(Ring::Ring2b),
        scopes: vec![ApprovalScope(CHANGE.to_owned())],
        base_revision: Some("a".repeat(64)),
        ..action()
    }
}

/// An answer that is only written down would leave the change waiting, and one for something else would write a change that nobody was asked
/// about.
#[test]
fn the_answer_to_a_change_is_written_together_with_the_change() {
    let place = place();
    let (approvals, owner) = (&place.approvals, owner());
    let question = approvals.create(&change(), NOW, LIFE).unwrap().record;
    assert!(question.is_about_a_change());
    let alone = approvals.decide(&owner, &decision(&question, true), NOW);
    assert_eq!(alone.unwrap_err().code(), Code::Internal);
    let other = approvals.create(&action(), NOW, LIFE).unwrap().record;
    let answered = approvals.check_answer(&owner, &decision(&other, true), NOW);
    let mixed = approvals.decide_change(answered.unwrap(), Some(&action()), &effect(), NOW);
    assert_eq!(mixed.unwrap_err().code(), Code::Internal);
    assert!(place.store.effects().is_empty());
    let check = |yes| {
        approvals
            .check_answer(&owner, &decision(&question, yes), NOW)
            .unwrap()
    };
    // To look whether an answer may be given writes nothing.
    assert!(check(true).is_yes() && !check(false).is_yes());
    assert_eq!(approvals.look(&question.approval_id).unwrap(), question);
    let without = approvals.decide_change(check(true), None, &effect(), NOW);
    assert_eq!(without.unwrap_err().code(), Code::Internal);
    let done = approvals
        .decide_change(check(true), Some(&change()), &effect(), NOW)
        .unwrap();
    assert_eq!(done.status, ApprovalStatus::Approved);
    assert_eq!(done.answered_by(), Some(&owner.principal));
    // It is used up with the change.
    assert!(done.consumed_at_utc.is_some());
    assert_eq!(place.store.effects(), [effect()]);
    let again = approvals.check_answer(&owner, &decision(&question, false), NOW);
    assert_eq!(again.unwrap_err().code(), Code::CommandConflict);
}

/// A yes without its job would be a word that nothing follows, and the way of a change never registers a job, nor the other way round.
#[test]
fn the_answer_to_a_proposed_job_is_written_together_with_the_job() {
    let place = place();
    let (approvals, owner) = (&place.approvals, owner());
    let job = Action {
        scopes: vec![ApprovalScope(JOB.to_owned())],
        base_revision: None,
        ..action()
    };
    let question = approvals.create(&job, NOW, LIFE).unwrap().record;
    assert!(question.is_about_a_job() && !question.is_about_a_change());
    for yes in [true, false] {
        let alone = approvals.decide(&owner, &decision(&question, yes), NOW);
        assert_eq!(alone.unwrap_err().code(), Code::Internal, "{yes}");
    }
    let check = |of: &Sealed| {
        approvals
            .check_answer(&owner, &decision(of, true), NOW)
            .unwrap()
    };
    let as_change = approvals.decide_change(check(&question), Some(&job), &effect(), NOW);
    assert_eq!(as_change.unwrap_err().code(), Code::Internal);
    let changes = approvals.create(&change(), NOW, LIFE).unwrap().record;
    let as_job = approvals.decide_job(check(&changes), Some(&change()), &effect(), NOW);
    assert_eq!(as_job.unwrap_err().code(), Code::Internal);
    let mut other = job.clone();
    other.payload.insert("job".to_owned(), json!("another"));
    let drifted = approvals.decide_job(check(&question), Some(&other), &effect(), NOW);
    assert_eq!(drifted.unwrap_err().code(), Code::ApprovalDrift);
    assert!(place.store.effects().is_empty());
    assert_eq!(approvals.look(&question.approval_id).unwrap(), question);

    let done = approvals
        .decide_job(check(&question), Some(&job), &effect(), NOW)
        .unwrap();
    assert_eq!(done.status, ApprovalStatus::Approved);
    assert!(done.consumed_at_utc.is_some());
    assert_eq!(place.store.effects(), [effect()]);
}

#[test]
fn a_yes_to_a_change_needs_the_change_of_the_question_and_a_no_needs_none() {
    let place = place();
    let (approvals, owner) = (&place.approvals, owner());
    let question = approvals.create(&change(), NOW, LIFE).unwrap().record;
    assert!(change().is_what_was_asked(&question));
    let with = |edit: fn(&mut Action)| {
        let mut other = change();
        edit(&mut other);
        other
    };
    for (now, code) in [
        (
            with(|now| now.target = "rule.other".to_owned()),
            Code::ApprovalDrift,
        ),
        (
            with(|now| {
                now.payload.insert("gate".to_owned(), json!("another word"));
            }),
            Code::ApprovalDrift,
        ),
        (
            with(|now| now.base_revision = Some("b".repeat(64))),
            Code::StaleBase,
        ),
        (with(|now| now.base_revision = None), Code::StaleBase),
    ] {
        assert!(!now.is_what_was_asked(&question));
        let yes = approvals.check_answer(&owner, &decision(&question, true), NOW);
        let refused = approvals.decide_change(yes.unwrap(), Some(&now), &effect(), NOW);
        assert_eq!(refused.unwrap_err().code(), code, "{now:?}");
    }
    assert_eq!(approvals.look(&question.approval_id).unwrap(), question);
    let no = approvals.check_answer(&owner, &decision(&question, false), NOW);
    let done = approvals
        .decide_change(no.unwrap(), None, &effect(), NOW)
        .unwrap();
    assert_eq!(done.status, ApprovalStatus::Denied);
    assert_eq!(done.consumed_at_utc, None);
    // No automatic review ever has a word about it.
    let review = approvals.by_review(&change(), review(), NOW, LIFE);
    assert_eq!(review.unwrap_err().code(), Code::Denied);
}

#[test]
fn a_question_that_is_closed_has_no_answer_any_more() {
    let place = place();
    let (approvals, owner) = (&place.approvals, owner());
    let question = approvals.create(&change(), NOW, LIFE).unwrap().record;
    assert!(approvals.close(&question.approval_id).unwrap());
    let late = approvals.check_answer(&owner, &decision(&question, true), NOW);
    assert_eq!(late.unwrap_err().code(), Code::ApprovalExpired);
    assert!(!approvals.close(&question.approval_id).unwrap());
    // An answer that was given stays what it is.
    let question = approvals.create(&change(), NOW, LIFE).unwrap().record;
    let no = approvals.check_answer(&owner, &decision(&question, false), NOW);
    approvals
        .decide_change(no.unwrap(), None, &effect(), NOW)
        .unwrap();
    assert!(!approvals.close(&question.approval_id).unwrap());
    let kept = approvals.look(&question.approval_id).unwrap();
    assert_eq!(kept.status, ApprovalStatus::Denied);
}
