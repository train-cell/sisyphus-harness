//! One person with several surfaces: a device that the owner has marked answers in the place of the owner, and no other one does.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_protocol::contracts_generated::eval_generated::{
    ApprovalDecision, ApprovalKind, ApprovalScope, ApprovalStatus,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, Principal, SemVer};
use harness_trust::approvals::{
    Action, ApprovalKey, ApprovalStore, Approvals, CHANGE, Decider, Device, DeviceStore, Devices,
    Effect, MemoryApprovals, MemoryDevices, Sealed,
};
use harness_trust::permission::Ring;
use harness_trust::secrets::MemoryStore;
use harness_trust::{Code, Result};
use serde_json::json;
use std::sync::{Arc, Barrier};
use std::time::Duration;

const NOW: i64 = 1_767_323_045_000;
const LIFE: Duration = Duration::from_secs(600);
const GREEK: &str = "Το κινητό της Μαρίας";

struct Place {
    secrets: MemoryStore,
    rows: Arc<MemoryApprovals>,
    paired: Arc<MemoryDevices>,
    approvals: Arc<Approvals>,
    devices: Devices,
}

fn place() -> Place {
    let secrets = MemoryStore::default();
    let rows = Arc::new(MemoryApprovals::default());
    let paired = Arc::new(MemoryDevices::default());
    let key = ApprovalKey::of(&secrets).unwrap();
    let approvals = Arc::new(Approvals::new(rows.clone(), paired.clone(), key));
    Place {
        secrets,
        rows,
        devices: Devices::new(paired.clone()),
        paired,
        approvals,
    }
}

fn principal(kind: &str, id: &Id) -> Principal {
    serde_json::from_value(json!({"kind": kind, "id": id})).unwrap()
}

fn owner() -> Decider {
    Decider {
        principal: principal("owner", &Id("owner".to_owned())),
        grant_id: None,
    }
}

fn action(text: &str) -> Action {
    Action {
        session_id: Id("s1".to_owned()),
        project_id: Id("p1".to_owned()),
        run_id: Some(Id("r1".to_owned())),
        kind: ApprovalKind::ToolExec,
        ring: None,
        summary: format!("Τρέχει {text}"),
        payload: json!({"command": {"shell": text}})
            .as_object()
            .unwrap()
            .clone(),
        principal: Id("owner".to_owned()),
        grant_id: None,
        target: "/Users/example/έργο".to_owned(),
        scopes: vec![ApprovalScope("process_exec".to_owned())],
        policy_version: SemVer("1.0.0".to_owned()),
        base_revision: None,
        eval_receipt_sha256: None,
        critic_receipt_sha256: None,
        issuer: principal("system", &Id("system".to_owned())),
    }
}

impl Place {
    fn pair(&self, name: &str, for_owner: bool) -> Device {
        let code = self.devices.invite(for_owner, NOW).unwrap().code;
        let key = || Ok(Arc::clone(&self.approvals));
        let paired = self.devices.pair(&code.show_once(), name, key, NOW);
        paired.unwrap().0
    }

    fn ask(&self, action: &Action) -> Sealed {
        self.approvals.create(action, NOW, LIFE).unwrap().record
    }

    fn answer(&self, by: &Decider, question: &Sealed, yes: bool) -> Result<Sealed> {
        let decision: ApprovalDecision = serde_json::from_value(json!({
            "approval_id": question.approval_id, "decision": if yes { "approved" } else { "denied" },
            "decided_by": by.principal, "decided_by_surface": "mobile", "decision_revision": 0,
            "decided_utc": question.created_at,
        }))
        .unwrap();
        self.approvals.decide(by, &decision, NOW)
    }

    fn refused(&self, by: &Decider, question: &Sealed) -> Code {
        self.answer(by, question, true).unwrap_err().code()
    }

    fn run(&self, question: &Sealed, now: &Action) -> Result<Sealed> {
        let effect = Effect {
            command_id: Id("c1".to_owned()),
            kind: "process_exec".to_owned(),
            value: json!({}),
        };
        self.approvals
            .consume(&question.approval_id, now, effect, NOW)
    }
}

#[test]
fn a_paired_device_does_not_act_for_the_owner_by_itself() {
    let place = place();
    let phone = place.pair(GREEK, false);
    let question = place.ask(&action("make"));
    assert_eq!(question.owner_devices(), []);
    assert_eq!(place.refused(&phone.decider(), &question), Code::Denied);
    place.answer(&owner(), &question, true).unwrap();
}

#[test]
fn a_device_with_the_mark_answers_and_the_record_says_so() {
    let place = place();
    let marked = [place.pair(GREEK, true), place.pair("Tablet", true)];
    place.pair("Ξένο", false);
    let mut ids = marked.clone().map(|device| device.device_id);
    ids.sort_by(|one, other| one.0.cmp(&other.0));
    let make = action("make");
    let question = place.ask(&make);
    assert_eq!(question.owner_devices(), ids);
    let phone = marked[0].decider();
    let yes = place.answer(&phone, &question, true).unwrap();
    assert_eq!(yes.status, ApprovalStatus::Approved);
    assert_eq!(yes.answered_by(), Some(&phone.principal));
    let used = place.run(&question, &make).unwrap();
    assert_eq!(used.answered_by(), Some(&phone.principal));
    assert_eq!(place.rows.effects().len(), 1);
    // The answers of the run name it, also after the use, and the owner is named in the same way.
    let other = place.ask(&action("make δοκιμή"));
    let no = place.answer(&owner(), &other, false).unwrap();
    place.ask(&action("make open"));
    let answers = place.approvals.answers(&Id("r1".to_owned())).unwrap();
    assert_eq!(answers.tampered, []);
    assert_eq!(answers.given.len(), 2);
    assert!(answers.given.contains(&used) && answers.given.contains(&no));
    assert_eq!(no.answered_by(), Some(&owner().principal));
    let elsewhere = place.approvals.answers(&Id("r2".to_owned())).unwrap();
    assert_eq!(elsewhere.given, []);
}

#[test]
fn the_mark_can_be_given_later_and_reaches_no_older_question() {
    let place = place();
    let phone = place.pair(GREEK, false);
    let before = place.ask(&action("make before"));
    let marked = place
        .devices
        .let_act_for_owner(&phone.device_id, &place.approvals)
        .unwrap();
    assert!(marked.owner_mark.is_some());
    let late = place.pair("Tablet", true);
    for device in [&phone, &late] {
        assert_eq!(place.refused(&device.decider(), &before), Code::Denied);
    }
    let after = place.ask(&action("make after"));
    assert_eq!(after.owner_devices().len(), 2);
    place.answer(&phone.decider(), &after, true).unwrap();
    let nobody = Id("dev_nobody".to_owned());
    let unknown = place.devices.let_act_for_owner(&nobody, &place.approvals);
    assert_eq!(unknown.unwrap_err().code(), Code::NotFound);
}

#[test]
fn a_mark_that_was_taken_back_answers_nothing_more() {
    let place = place();
    let phone = place.pair(GREEK, true);
    let key = || Ok(Arc::clone(&place.approvals));
    let (open, given, own_yes) = (action("make a"), action("make b"), action("make c"));
    let questions = [&open, &given, &own_yes].map(|action| place.ask(action));
    let mut to_phone = action("make d");
    to_phone.principal = phone.device_id.clone();
    to_phone.grant_id = Some(phone.device_id.clone());
    let named = place.ask(&to_phone);
    place.answer(&phone.decider(), &questions[1], true).unwrap();
    place.answer(&owner(), &questions[2], true).unwrap();
    // The one unused yes that the device gave for the owner ends. The yes of the owner and the open question stay.
    let ended = place.devices.stop_acting_for_owner(&phone.device_id, key);
    assert_eq!(ended.unwrap(), 1);
    assert_eq!(place.approvals.owner_devices().unwrap(), []);
    assert_eq!(place.refused(&phone.decider(), &questions[0]), Code::Denied);
    assert_eq!(
        place.run(&questions[1], &given).unwrap_err().code(),
        Code::Denied
    );
    place.run(&questions[2], &own_yes).unwrap();
    place.answer(&owner(), &questions[0], true).unwrap();
    // It is still paired, so it answers what it is asked itself.
    place.answer(&phone.decider(), &named, true).unwrap();
    let unknown = Id("dev_nobody".to_owned());
    let nobody = place.devices.stop_acting_for_owner(&unknown, key);
    assert_eq!(nobody.unwrap_err().code(), Code::NotFound);
}

#[test]
fn a_removed_device_loses_the_mark_and_its_unused_yes() {
    let place = place();
    let phone = place.pair(GREEK, true);
    let given = action("make b");
    let questions = [place.ask(&action("make a")), place.ask(&given)];
    place.answer(&phone.decider(), &questions[1], true).unwrap();
    let ended = place
        .devices
        .revoke(&phone.device_id, &place.approvals, NOW);
    assert_eq!(ended.unwrap(), 1);
    assert_eq!(place.refused(&phone.decider(), &questions[0]), Code::Denied);
    assert_eq!(
        place.run(&questions[1], &given).unwrap_err().code(),
        Code::Denied
    );
    // The question of the owner is still there for the owner.
    place.answer(&owner(), &questions[0], true).unwrap();
    let again = place
        .devices
        .let_act_for_owner(&phone.device_id, &place.approvals);
    assert_eq!(again.unwrap_err().code(), Code::NotFound);
}

/// The device answers at the very moment in which its mark goes: the use looks once more.
#[test]
fn a_yes_is_worth_what_its_device_is_when_it_is_used() {
    let place = place();
    let phone = place.pair(GREEK, true);
    let make = action("make");
    let question = place.ask(&make);
    place.answer(&phone.decider(), &question, true).unwrap();
    assert!(place.paired.set_mark(&phone.device_id, None).unwrap());
    assert_eq!(
        place.run(&question, &make).unwrap_err().code(),
        Code::Denied
    );
    assert!(place.rows.effects().is_empty());
}

#[test]
fn some_questions_are_for_the_owner_alone() {
    let place = place();
    let phone = place.pair(GREEK, true);
    let with = |ring: Option<Ring>, kind: ApprovalKind| {
        let mut action = action("make");
        (action.ring, action.kind) = (ring, kind);
        action
    };
    for alone in [
        with(Some(Ring::Ring3), ApprovalKind::ToolExec),
        with(Some(Ring::Ring0), ApprovalKind::ToolExec),
        with(None, ApprovalKind::ExternalAction),
    ] {
        let question = place.ask(&alone);
        assert_eq!(question.owner_devices(), [], "{alone:?}");
        assert_eq!(place.refused(&phone.decider(), &question), Code::Denied);
        place.answer(&owner(), &question, true).unwrap();
        place.run(&question, &alone).unwrap();
    }
    let before = place.rows.effects().len();
    let shared = with(Some(Ring::Ring2b), ApprovalKind::ToolExec);
    let question = place.ask(&shared);
    place.answer(&phone.decider(), &question, true).unwrap();
    // The rules have become stricter since: the yes of a device is not enough any more.
    let now = with(Some(Ring::Ring3), ApprovalKind::ToolExec);
    assert_eq!(place.run(&question, &now).unwrap_err().code(), Code::Denied);
    assert_eq!(place.rows.effects().len(), before);
    place.run(&question, &shared).unwrap();
}

#[test]
fn a_question_to_one_device_stays_with_that_device() {
    let place = place();
    let (phone, tablet) = (place.pair(GREEK, true), place.pair("Tablet", true));
    let mut to_phone = action("make");
    to_phone.principal = phone.device_id.clone();
    to_phone.grant_id = Some(phone.device_id.clone());
    let question = place.ask(&to_phone);
    assert_eq!(question.owner_devices(), []);
    for other in [tablet.decider(), owner()] {
        assert_eq!(place.refused(&other, &question), Code::Denied);
    }
    place.answer(&phone.decider(), &question, true).unwrap();
    // The device loses its mark, and this was never a yes for the owner.
    let key = || Ok(Arc::clone(&place.approvals));
    let ended = place.devices.stop_acting_for_owner(&phone.device_id, key);
    assert_eq!(ended.unwrap(), 0);
    place.run(&question, &to_phone).unwrap();
}

#[test]
fn nobody_answers_in_the_name_of_a_marked_device() {
    let place = place();
    let (phone, other) = (place.pair(GREEK, true), place.pair("Ξένο", false));
    let question = place.ask(&action("make"));
    let code = place.approvals.pending(NOW).unwrap().questions[0]
        .short_code
        .clone();
    let by = |kind: &str, id: &Id, grant: Option<&Id>| Decider {
        principal: principal(kind, id),
        grant_id: grant.cloned(),
    };
    for decider in [
        by("device", &phone.device_id, None),
        by("device", &phone.device_id, Some(&other.device_id)),
        by("device", &other.device_id, Some(&phone.device_id)),
        by("channel", &phone.device_id, Some(&phone.device_id)),
        by("worker", &phone.device_id, Some(&phone.device_id)),
        by("system", &phone.device_id, Some(&phone.device_id)),
        by("owner", &phone.device_id, None),
    ] {
        assert_eq!(
            place.refused(&decider, &question),
            Code::Denied,
            "{decider:?}"
        );
        // With the right code of the question it is still somebody else.
        let decision: ApprovalDecision = serde_json::from_value(json!({
            "approval_id": question.approval_id, "decision": "approved", "short_code": code,
            "decided_by": decider.principal, "decided_by_surface": "mobile",
            "decision_revision": 0, "decided_utc": question.created_at,
        }))
        .unwrap();
        let answer = place.approvals.decide(&decider, &decision, NOW);
        assert_eq!(answer.unwrap_err().code(), Code::Denied, "{decider:?}");
    }
    // The connection is one of another device, and the message names the marked one.
    let decision: ApprovalDecision = serde_json::from_value(json!({
        "approval_id": question.approval_id, "decision": "approved",
        "decided_by": phone.decider().principal, "decided_by_surface": "mobile",
        "decision_revision": 0, "decided_utc": question.created_at,
    }))
    .unwrap();
    let error = place.approvals.decide(&other.decider(), &decision, NOW);
    assert_eq!(error.unwrap_err().code(), Code::Denied);
}

type Change = fn(&mut Sealed, &Id);

#[test]
fn a_changed_list_is_worth_nothing() {
    let changes: [(&str, bool, Change); 5] = [
        ("a device joins", false, |sealed, device| {
            sealed
                .bound
                .as_mut()
                .unwrap()
                .owner_devices
                .push(device.clone());
        }),
        ("a device leaves", true, |sealed, _| {
            sealed.bound.as_mut().unwrap().owner_devices.clear();
        }),
        ("another one answered", true, |sealed, device| {
            sealed.bound.as_mut().unwrap().answered_by = Some(principal("device", device));
        }),
        ("the older form", true, |sealed, _| sealed.bound = None),
        ("the older form of an empty list", false, |sealed, _| {
            sealed.bound = None;
        }),
    ];
    for (what, for_owner, change) in changes {
        let place = place();
        let phone = place.pair(GREEK, for_owner);
        let make = action("make");
        let question = place.ask(&make);
        let mut changed = question.clone();
        change(&mut changed, &phone.device_id);
        assert_ne!(changed, question, "{what}");
        assert!(place.rows.swap(&question, &changed, None).unwrap());
        if !for_owner {
            // Also with the mark that it gets now.
            let marked = place
                .devices
                .let_act_for_owner(&phone.device_id, &place.approvals);
            marked.unwrap();
        }
        for by in [phone.decider(), owner()] {
            assert_eq!(
                place.refused(&by, &question),
                Code::ApprovalTampered,
                "{what}"
            );
        }
        let listed = place.approvals.pending(NOW).unwrap();
        assert_eq!(listed.questions, [], "{what}");
        assert_eq!(
            listed.tampered,
            std::slice::from_ref(&question.approval_id),
            "{what}"
        );
        let answers = place.approvals.answers(&Id("r1".to_owned())).unwrap();
        assert_eq!(answers.tampered, listed.tampered, "{what}");
    }
}

/// Whoever can write into the store cannot make a device act for the owner.
#[test]
fn a_mark_that_the_owner_did_not_give_is_none() {
    let place = place();
    let (marked, plain) = (place.pair(GREEK, true), place.pair("Ξένο", false));
    let right = marked.owner_mark.clone().unwrap();
    let foreign = {
        let secrets = MemoryStore::default();
        let key = ApprovalKey::of(&secrets).unwrap();
        let other = Approvals::new(place.rows.clone(), place.paired.clone(), key);
        let device = place.devices.let_act_for_owner(&plain.device_id, &other);
        device.unwrap().owner_mark.unwrap()
    };
    for mark in ["", "1", "true", &"0".repeat(64), &right, &foreign] {
        place.paired.set_mark(&plain.device_id, Some(mark)).unwrap();
        let acting = place.approvals.owner_devices().unwrap();
        assert_eq!(
            acting,
            std::slice::from_ref(&marked.device_id),
            "{mark:?} is no mark"
        );
        let question = place.ask(&action("make"));
        assert_eq!(place.refused(&plain.decider(), &question), Code::Denied);
    }
    // The mark belongs to the device as it was: another ID, another token or another name in its row ends it.
    let changes: [fn(&mut Device); 3] = [
        |device| device.device_id = Id(format!("dev_{}", "0".repeat(32))),
        |device| device.token_sha256.0 = "0".repeat(64),
        |device| device.name = "Το κινητό του Νίκου".to_owned(),
    ];
    for change in changes {
        let mut changed = marked.clone();
        change(&mut changed);
        let store = Arc::new(MemoryDevices::default());
        store.insert(&changed).unwrap();
        let key = ApprovalKey::of(&place.secrets).unwrap();
        let approvals = Approvals::new(place.rows.clone(), store, key);
        assert_eq!(approvals.owner_devices().unwrap(), []);
    }
}

#[test]
fn of_two_surfaces_at_the_same_moment_the_first_one_counts() {
    for round in 0..50 {
        let place = place();
        let (phone, tablet) = (place.pair(GREEK, true), place.pair("Tablet", true));
        let question = place.ask(&action("make"));
        let surfaces = [owner(), phone.decider(), tablet.decider()];
        let start = Barrier::new(surfaces.len());
        let answers: Vec<Result<Sealed>> = std::thread::scope(|threads| {
            let started: Vec<_> = surfaces
                .iter()
                .enumerate()
                .map(|(number, by)| {
                    let (place, question, start) = (&place, &question, &start);
                    threads.spawn(move || {
                        start.wait();
                        place.answer(by, question, (number + round) % 2 == 0)
                    })
                })
                .collect();
            started.into_iter().map(|one| one.join().unwrap()).collect()
        });
        let won: Vec<usize> = (0..answers.len())
            .filter(|number| answers[*number].is_ok())
            .collect();
        assert_eq!(won.len(), 1, "{answers:?}");
        for answer in answers.iter().filter_map(|answer| answer.as_ref().err()) {
            assert_eq!(answer.code(), Code::CommandConflict);
        }
        let stored = place.rows.load(&question.approval_id).unwrap().unwrap();
        assert_eq!(stored.answered_by(), Some(&surfaces[won[0]].principal));
        assert_eq!(Some(&stored), answers[won[0]].as_ref().ok());
    }
}

#[test]
fn a_marked_device_finds_a_question_by_its_code_and_holds_up_nobody() {
    let place = place();
    let (phone, plain) = (place.pair(GREEK, true), place.pair("Ξένο", false));
    let asked = place.approvals.create(&action("make"), NOW, LIFE).unwrap();
    let find = |who: &Id, code: &str| {
        let found = place.approvals.find(who, code, NOW);
        found
            .map(|record| record.approval_id.clone())
            .map_err(|error| error.code())
    };
    let own = Ok(asked.record.approval_id.clone());
    assert_eq!(find(&phone.device_id, &asked.short_code), own);
    assert_eq!(
        find(&plain.device_id, &asked.short_code),
        Err(Code::NotFound)
    );
    let wrong = if asked.short_code == "0000-0000" {
        "0000-0001"
    } else {
        "0000-0000"
    };
    let with_code = |by: &Decider, code: &str| {
        let decision: ApprovalDecision = serde_json::from_value(json!({
            "approval_id": asked.record.approval_id, "decision": "approved", "short_code": code,
            "decided_by": by.principal, "decided_by_surface": "mobile", "decision_revision": 0,
            "decided_utc": asked.record.created_at,
        }))
        .unwrap();
        let answer = place.approvals.decide(by, &decision, NOW);
        answer.map(|_| ()).map_err(|error| error.code())
    };
    for _ in 0..5 {
        assert_eq!(with_code(&phone.decider(), wrong), Err(Code::Denied));
    }
    assert_eq!(
        with_code(&phone.decider(), &asked.short_code),
        Err(Code::TooManyTries)
    );
    assert_eq!(with_code(&owner(), &asked.short_code), Ok(()));
}

/// A command of a run is another thing: its question goes to the device itself, and the device shows it.
#[test]
fn a_device_says_yes_to_a_change_of_the_harness_only_with_its_code() {
    let place = place();
    let phone = place.pair(GREEK, true);
    let change = Action {
        run_id: None,
        kind: ApprovalKind::WorktreeMerge,
        ring: Some(Ring::Ring2b),
        scopes: vec![ApprovalScope(CHANGE.to_owned())],
        ..action("a rule")
    };
    let [asked, other] = [0, 1].map(|_| place.approvals.create(&change, NOW, LIFE).unwrap());
    let check = |by: &Decider, yes: bool, code: Option<&str>| {
        let mut decision = json!({
            "approval_id": asked.record.approval_id, "decision": if yes { "approved" } else { "denied" },
            "decided_by": by.principal, "decided_by_surface": "whatsapp", "decision_revision": 0,
            "decided_utc": asked.record.created_at,
        });
        if let Some(code) = code {
            decision["short_code"] = json!(code);
        }
        let decision: ApprovalDecision = serde_json::from_value(decision).unwrap();
        let answer = place.approvals.check_answer(by, &decision, NOW);
        answer
            .map(|answer| answer.is_yes())
            .map_err(|error| error.code())
    };
    let by = phone.decider();
    assert_eq!(check(&by, true, None), Err(Code::Denied));
    assert_eq!(check(&by, true, Some(&other.short_code)), Err(Code::Denied));
    assert_eq!(check(&by, true, Some(&asked.short_code)), Ok(true));
    assert_eq!(check(&by, false, None), Ok(false));
    assert_eq!(check(&owner(), true, None), Ok(true));
}

/// An invitation for a device that acts for the owner lets nobody in when the mark cannot be sealed.
#[test]
fn without_the_key_no_device_comes_in_with_the_mark() {
    let place = place();
    let code = place.devices.invite(true, NOW).unwrap().code.show_once();
    let locked = || Err(harness_trust::TrustError::new(Code::VaultLocked, "locked"));
    let error = place.devices.pair(&code, GREEK, locked, NOW).unwrap_err();
    assert_eq!(error.code(), Code::VaultLocked);
    assert_eq!(place.paired.marked().unwrap(), []);
    // Taking the mark back works without it: the device can do nothing for the owner any more.
    let phone = place.pair(GREEK, true);
    let locked = || Err(harness_trust::TrustError::new(Code::VaultLocked, "locked"));
    let error = place
        .devices
        .stop_acting_for_owner(&phone.device_id, locked)
        .unwrap_err();
    assert_eq!(error.code(), Code::VaultLocked);
    assert_eq!(place.approvals.owner_devices().unwrap(), []);
}
