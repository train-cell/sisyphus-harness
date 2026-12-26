//! Who may decide a change of the harness, and what everybody else hears (decision D67): each caller at each of the four routes, and what a
//! device that acts for the owner cannot end or take back.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Client;
use common::devices::{connect, pair, pair_with};
use common::evolving::{Lab, PILOT};
use common::machine::{contract, decision, ok, refused, submit};
use common::work::{token_of, worker};
use serde_json::{Value, json};

const OLD: &str = "Κράτα το έργο.";
const NEW: &str = "Κράτα και τον κλάδο.";
const ASK: &str = "promotion.ask_owner";
const RESOLVE: &str = "trust.approval_resolve";
const REJECT: &str = "promotion.reject";
const UNDO: &str = "promotion.roll_back";
const PAIR: &str = "trust.device_pair";

/// A device that acts for the owner: its ID and its token.
fn phone(lab: &Lab) -> (String, String) {
    pair_with(&lab.home, "Το κινητό μου", json!({"acts_for_owner": true}))
}

fn waiting(lab: &mut Lab, id: &str, part: &str, words: &str) {
    lab.propose(id, part, words, |_| {});
    lab.decide(id, "accept", "owner", 0.0);
    let story = lab.step("promotion.start_shadow", id);
    assert_eq!(story["status"], "awaiting_approval", "{story}");
}

fn no(id: &str) -> Value {
    json!({"candidate_id": id, "reason": "Όχι"})
}

fn failures(lab: &Lab) -> i64 {
    lab.count("SELECT count(*) FROM change_ends WHERE outcome = 'failed'")
}

/// Whoever may not decide hears the same about a change that waits, about one that is not there, and about words that make no sense. So
/// nobody learns by asking whether there is a change.
#[test]
fn whoever_may_not_decide_hears_nothing_about_the_change() {
    let mut lab = Lab::in_its_first_state();
    waiting(&mut lab, "cand-1", "rule.one", OLD);
    let (lost, lost_token) = phone(&lab);
    let (gone, gone_token) = phone(&lab);
    let question = lab.step(ASK, "cand-1");
    let approval = &question["approval"]["approval_id"];
    let stop = json!({"device_id": lost, "acts_for_owner": false});
    ok(&mut lab.owner, PAIR, stop);
    let mut removed = connect(&lab.home, &gone_token);
    let revoke = json!({"device_id": gone});
    ok(&mut lab.owner, "trust.device_revoke", revoke);
    let (plain, plain_token) = pair(&lab.home, "Ταμπλέτα");
    let program = ok(&mut lab.owner, PAIR, json!({"name": "api:editor"}));
    let program_id = program["device"]["device_id"].as_str().unwrap();
    let program_token = program["device_token"].as_str().unwrap();
    let session = json!({"session_id": "sess-w", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": PILOT});
    ok(&mut lab.system, "ledger.session_create", session);
    let caps = json!({"max_tokens": 1_000});
    let wish = contract("run-w", "sess-w", "/Users/example/project", caps);
    let run = json!({"result": submit(&mut lab.system, wish, json!({}))});
    let mut nobody = Client::connect(&lab.home.socket());
    nobody.handshake(None);
    let device = |id: &str| json!({"kind": "device", "id": id});
    let owner = json!({"kind": "owner", "id": "owner"});
    let callers = [
        ("nobody", nobody, owner.clone(), "ERR_UNAUTHENTICATED"),
        (
            "a worker",
            worker(&lab.home, &token_of(&run)),
            owner,
            "ERR_DENIED",
        ),
        (
            "a device",
            connect(&lab.home, &plain_token),
            device(&plain),
            "ERR_DENIED",
        ),
        (
            "one without its mark",
            connect(&lab.home, &lost_token),
            device(&lost),
            "ERR_DENIED",
        ),
        (
            "a program",
            connect(&lab.home, program_token),
            device(program_id),
            "ERR_DENIED",
        ),
    ];
    for (who, mut client, by, code) in callers {
        for method in [ASK, REJECT, UNDO] {
            let edited = json!({"candidate_id": "cand-1", "reason": "Όχι", "edited_sha256": null});
            let answers = [no("cand-1"), no("cand-9"), edited, json!({"nothing": 1})]
                .map(|ask| client.call(method, ask)["error"].clone());
            assert_eq!(answers[0]["data"]["code"], code, "{who} {method}");
            for other in &answers[1..] {
                assert_eq!(
                    (&other["data"], &other["message"]),
                    (&answers[0]["data"], &answers[0]["message"]),
                    "{who} {method}"
                );
            }
        }
        let mut yes = decision(approval, true, 0);
        yes["decided_by"] = by;
        assert_eq!(refused(&mut client, RESOLVE, yes), code, "{who}");
    }
    // The kernel has ended the connection of the removed device by itself meanwhile, so there is nobody to ask: this is its last word.
    assert_eq!(
        removed.next_answer()["error"]["data"]["code"],
        "ERR_UNAUTHENTICATED"
    );
    assert_eq!(lab.status("cand-1"), "awaiting_approval");
}

/// `promotion.reject` keeps a device to what waits for the owner, and taking back is no way around that: nobody has let such a change in yet,
/// and its end would be for good and count as a failure.
#[test]
fn a_device_ends_no_change_that_did_not_come_to_the_owner() {
    let mut lab = Lab::new();
    let mut device = connect(&lab.home, &phone(&lab).1);
    lab.propose("proposed", "rule.one", OLD, |_| {});
    lab.accepted("judged", "rule.two", NEW);
    // The person has said this themselves, and answers it at the computer.
    lab.lesson("lesson", "rule.mine", "Μίλα μου ελληνικά, except for code.");
    for (id, status) in [
        ("proposed", "staged"),
        ("judged", "evaluating"),
        ("lesson", "staged"),
    ] {
        assert_eq!(lab.status(id), status);
        for method in [REJECT, UNDO] {
            let code = refused(&mut device, method, no(id));
            assert_eq!(code, "ERR_INVALID_TRANSITION", "{method} {id}");
        }
        assert_eq!(lab.status(id), status);
    }
    assert_eq!(failures(&lab), 0);
    // At the computer all of it goes on as before.
    assert_eq!(
        lab.undo("proposed", json!({}))["result"]["status"],
        "rejected"
    );
    // What is on its way into use, what is in use and what waits for the owner can go from the device.
    lab.step("promotion.start_shadow", "judged");
    lab.taught("used", "rule.used", "Γράφε σύντομα.");
    waiting(&mut lab, "waits", "rule.waits", "Περίμενε λίγο.");
    for (id, end) in [
        ("judged", "rolled_back"),
        ("used", "rolled_back"),
        ("waits", "rejected"),
    ] {
        assert_eq!(ok(&mut device, UNDO, no(id))["status"], end, "{id}");
        // Twice is the same as once.
        assert_eq!(ok(&mut device, UNDO, no(id))["status"], end, "{id}");
    }
    assert_eq!(refused(&mut device, UNDO, no("cand-9")), "ERR_NOT_FOUND");
}

/// A change of the core gets no yes from afar and is not taken back from there. It may hear a no, as plan §13 function 3 says.
#[test]
fn a_change_of_the_core_hears_only_a_no_from_a_device() {
    let mut lab = Lab::in_its_first_state();
    let ask = lab.wish_as("core", "core.words", "core_code", "ring_1", OLD);
    ok(&mut lab.system, "promotion.propose", ask);
    // The kit gives this receipt to a real one.
    let receipt = "d".repeat(64);
    lab.raw(&format!(
        "UPDATE evolution_candidates SET conformance_receipt_sha256 = '{receipt}'"
    ));
    lab.decide("core", "accept", "owner_merge", 0.0);
    lab.step("promotion.start_shadow", "core");
    let mut device = connect(&lab.home, &phone(&lab).1);
    assert_eq!(lab.step_refused(ASK, "core"), "ERR_OWNER_MERGES");
    assert_eq!(refused(&mut device, UNDO, no("core")), "ERR_OWNER_MERGES");
    assert_eq!(lab.status("core"), "awaiting_approval");
    assert_eq!(ok(&mut device, REJECT, no("core"))["status"], "rejected");
}
