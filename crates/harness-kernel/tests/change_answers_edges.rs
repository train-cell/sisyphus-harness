//! The answer of the owner to a change of the harness, where something else happens in the middle (plan §13 function 3, Appendix B, decision D67):
//! a kill at each write, a full disk, a ledger that somebody holds, a mark that is taken back while the call waits, many callers at once, and
//! rows that say less than the word of the gate.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Client;
use common::devices::{answer_with_code, connect, pair_with};
use common::evolving::{Lab, code_of};
use common::in_process::{call, code};
use common::machine::{decision, ok};
use harness_kernel::app::App;
use harness_kernel::secret_place::Kind;
use harness_kernel::session::Session;
use harness_protocol::contracts_generated::rpc_generated::Id;
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::mpsc;
use std::time::{Duration, Instant};

const PART: &str = "rule.follow-up";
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

fn says(device: &str, question: &Value, yes: bool) -> Value {
    let mut answer = answer_with_code(device, question);
    answer["decision"] = json!(if yes { "approved" } else { "denied" });
    answer["command_id"] = json!("the-same");
    answer
}

/// Sends a call and does not wait for its answer.
fn send(client: &mut Client, method: &str, params: &Value) {
    client.send_raw(&call_of(method, params));
}

fn call_of(method: &str, params: &Value) -> String {
    json!({"jsonrpc": "2.0", "id": "sent", "method": method, "params": params}).to_string()
}

/// The call has come in by then, and whoever has to wait waits.
fn a_moment() {
    std::thread::sleep(Duration::from_millis(500));
}

/// How the change stands and how its question does. They say the same, whatever has happened.
fn both(lab: &Lab, id: &str) -> (String, String) {
    let change = lab.word(&format!(
        "SELECT status FROM evolution_candidates WHERE candidate_id = '{id}'"
    ));
    let question = lab.word(
        "SELECT status || CASE WHEN consumed_at_utc IS NULL THEN '' ELSE ', used' END FROM pending_approvals ORDER BY rowid DESC LIMIT 1",
    );
    (change, question)
}

fn pair_of(change: &str, question: &str) -> (String, String) {
    (change.to_owned(), question.to_owned())
}

const HELLO: &str = "kernel.handshake";

fn hello(token: &str) -> Value {
    json!({"protocol": {"major": 1, "minor": 0}, "client_name": "test-client", "client_version": "0.1.0",
        "capabilities": ["kernel"], "session_token": token})
}

/// The device comes in and answers. False when the kernel has died before one of its replies. It also writes what nobody has asked for, so on a
/// busy computer it can be gone before the device comes.
fn is_answered(lab: &Lab, token: &str, answer: &Value) -> bool {
    let Some(mut client) = Client::try_connect(&lab.home.socket()) else {
        return false;
    };
    [(HELLO, &hello(token)), (RESOLVE, answer)]
        .into_iter()
        .all(|(method, params)| {
            client.try_send_raw(&call_of(method, params)) && client.read_raw().is_some()
        })
}

/// The kernel dies before and after each commit of the answer, whatever it writes there.
#[test]
fn an_answer_that_is_cut_off_at_any_write_has_happened_or_not() {
    std::thread::scope(|scope| {
        for yes in [true, false] {
            for point in ["ledger.tx.before_commit", "ledger.tx.after_commit"] {
                scope.spawn(move || cut_off_at_each(point, yes));
            }
        }
    });
}

fn cut_off_at_each(point: &str, yes: bool) {
    let done = if yes {
        pair_of("approved", "approved, used")
    } else {
        pair_of("rejected", "denied")
    };
    let mut deaths = 0;
    for visit in 1..20 {
        let mut lab = Lab::in_its_first_state();
        waiting(&mut lab, "cand-1", PART, OLD);
        let (id, token) = phone(&lab);
        let question = lab.step(ASK, "cand-1");
        let answer = says(&id, &question, yes);
        let armed = format!("{point}:{visit}");
        let marker = lab.home.marker("marker");
        lab.again(&[
            ("HARNESS_FAULT", &armed),
            ("HARNESS_FAULT_MARKER", marker.to_str().unwrap()),
        ]);
        if is_answered(&lab, &token, &answer) {
            assert!(!marker.exists(), "{armed}");
            break;
        }
        assert!(marker.exists(), "{armed}: it died of something else");
        deaths += 1;
        lab.next_kernel();
        let now = both(&lab, "cand-1");
        // The mark of the ledger is written before its commit, so a kill between the two looks like a ledger that went back in time:
        // the open question ends and the devices lose their marks. Nothing has happened to the change then.
        let went_back = now == pair_of("awaiting_approval", "expired");
        let is_open = now == pair_of("awaiting_approval", "pending");
        assert!(
            now == done || is_open || went_back,
            "{armed}, {yes}: {now:?}"
        );
        // The device says it once more, in the same words.
        let again = connect(&lab.home, &token).call(RESOLVE, answer);
        assert_eq!(
            again.get("result").is_some(),
            !went_back,
            "{armed}: {again}"
        );
        if went_back {
            let asked = lab.step(ASK, "cand-1");
            let by = &asked["approval"]["approval_id"];
            ok(&mut lab.owner, RESOLVE, decision(by, yes, 0));
        }
        assert_eq!(both(&lab, "cand-1"), done, "{armed}");
    }
    assert!((3..19).contains(&deaths), "{point}: {deaths}");
}

/// The kernel of the lab stops, and this process opens the same home, with the key of its vault.
fn in_this_process(lab: &mut Lab) -> Arc<App> {
    lab.kernel.stop();
    let home = harness_kernel::home::Home::prepare(&lab.home.path()).unwrap();
    let passphrase = Some(lab.home.marker("passphrase"));
    Arc::new(App::open_with(home, Kind::Vault, passphrase).unwrap())
}

#[test]
fn a_no_needs_no_room_and_a_yes_on_a_full_disk_changes_nothing() {
    let mut lab = Lab::in_its_first_state();
    waiting(&mut lab, "cand-1", PART, OLD);
    waiting(&mut lab, "cand-2", "rule.other", NEW);
    waiting(
        &mut lab,
        "cand-3",
        "rule.third",
        "Κάτι άλλο, or in English.",
    );
    let (id, token) = phone(&lab);
    let questions = ["cand-1", "cand-2", "cand-3"].map(|one| lab.step(ASK, one));
    let app = in_this_process(&mut lab);
    let mut device = said_hello(&app, &token);
    let read = std::fs::read_to_string(app.home.run_dir().join("owner.token")).unwrap();
    let mut owner = said_hello(&app, read.trim());
    app.ledger.set_min_free_bytes(u64::MAX);
    let yes = says(&id, &questions[0], true);
    assert_eq!(code(&mut device, RESOLVE, yes), "ERR_LOW_DISK");
    let sql = "SELECT group_concat(status, ' ') FROM (SELECT status FROM pending_approvals ORDER BY rowid)";
    assert_eq!(lab.word(sql), "pending pending pending");
    assert_eq!(
        lab.count("SELECT count(*) FROM evolution_candidates WHERE status = 'awaiting_approval'"),
        3
    );
    // The same person says no, in the same way and with the same kind of command: first the device, then the owner at the computer.
    let mut no = says(&id, &questions[0], false);
    no["command_id"] = json!("the-no");
    assert_eq!(call(&mut device, RESOLVE, no.clone())["status"], "denied");
    let mut at_home = decision(&questions[1]["approval"]["approval_id"], false, 0);
    at_home["command_id"] = json!("the-no");
    assert_eq!(call(&mut owner, RESOLVE, at_home)["status"], "denied");
    // From the card of the change, without the question.
    let card = json!({"command_id": "card", "candidate_id": "cand-3", "reason": "Όχι"});
    assert_eq!(call(&mut device, REJECT, card)["status"], "rejected");
    assert_eq!(
        lab.count("SELECT count(*) FROM evolution_candidates WHERE status = 'rejected'"),
        3
    );
    // The repeat of a no is the same answer.
    assert_eq!(call(&mut device, RESOLVE, no)["status"], "denied");
}

fn said_hello(app: &Arc<App>, token: &str) -> Session {
    let mut session = Session::new(Arc::clone(app));
    call(&mut session, HELLO, hello(token));
    session
}

/// "All of it ends at once": also for a call that was sent before and waited for the store.
#[test]
fn a_device_that_does_not_act_any_more_does_nothing_with_a_call_that_waited() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, OLD);
    lab.in_use("cand-2", "rule.other", NEW);
    let (id, token) = phone(&lab);
    let undo = |id: &str| json!({"command_id": format!("undo-{id}"), "candidate_id": id, "reason": "Δεν μου άρεσε"});
    let held = lab.held_at("kernel.roll_back.before_switch", UNDO, &undo("cand-1"));
    let mut device = connect(&lab.home, &token);
    send(&mut device, UNDO, &undo("cand-2"));
    // It has said who it is, and now it waits for the store.
    a_moment();
    ok(
        &mut lab.owner,
        PAIR,
        json!({"device_id": id, "acts_for_owner": false}),
    );
    held.go_on();
    let answer = device.next_answer();
    assert_eq!(code_of(&answer), "ERR_DENIED", "{answer}");
    assert_eq!(lab.status("cand-1"), "rolled_back");
    assert_eq!(lab.status("cand-2"), "promoted");
}

/// The owner takes the mark back at this moment, and the no of the device waits for that and then counts no more.
#[test]
fn a_no_of_a_device_waits_for_whoever_takes_its_mark_back() {
    let mut lab = Lab::in_its_first_state();
    waiting(&mut lab, "cand-1", PART, OLD);
    let (id, token) = phone(&lab);
    let app = in_this_process(&mut lab);
    let mut device = said_hello(&app, &token);
    let (tell, told) = mpsc::channel();
    let no = json!({"jsonrpc": "2.0", "id": "no", "method": REJECT,
        "params": {"command_id": "no", "candidate_id": "cand-1", "reason": "Όχι"}});
    std::thread::scope(|scope| {
        let owner_acts = app.trust.one_act();
        scope.spawn(move || {
            let answer = device.handle(no.to_string().as_bytes()).message;
            tell.send(code_of(&answer).to_owned()).unwrap();
        });
        let early = told.recv_timeout(Duration::from_millis(500));
        assert!(early.is_err(), "it did not wait: {early:?}");
        let devices = &app.trust.devices;
        devices
            .stop_acting_for_owner(&Id(id), || app.trust.approvals())
            .unwrap();
        drop(owner_acts);
        assert_eq!(told.recv().unwrap(), "ERR_DENIED");
    });
    let sql = "SELECT count(*) FROM evolution_candidates WHERE status = 'awaiting_approval'";
    assert_eq!(lab.count(sql), 1);
}

/// Once the owner has heard that the mark is gone, nothing that the device has begun goes on.
#[test]
fn whoever_takes_a_mark_back_waits_for_what_the_device_has_begun() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, OLD);
    let (id, token) = phone(&lab);
    let (go, here) = (lab.home.marker("go"), lab.home.marker("go.here"));
    let hold = format!("kernel.roll_back.before_switch:{}", go.to_str().unwrap());
    lab.again(&[("HARNESS_HOLD", &hold)]);
    let mut device = connect(&lab.home, &token);
    let undo = json!({"command_id": "undo", "candidate_id": "cand-1", "reason": "Δεν μου άρεσε"});
    send(&mut device, UNDO, &undo);
    let until = Instant::now() + Duration::from_secs(50);
    while !here.exists() {
        assert!(Instant::now() < until, "the device has not begun");
        std::thread::sleep(Duration::from_millis(5));
    }
    let stop = json!({"device_id": id, "acts_for_owner": false});
    send(&mut lab.owner, PAIR, &stop);
    a_moment();
    let is_early = lab.owner.has_message();
    std::fs::write(&go, "").unwrap();
    assert!(!is_early, "the owner heard it while the device still acted");
    assert_eq!(device.next_answer()["result"]["status"], "rolled_back");
    let answer = lab.owner.next_answer();
    assert_eq!(
        answer["result"]["device"]["acts_for_owner"], false,
        "{answer}"
    );
}

/// A row says that the change is no change of the core, and the word of the gate, which has the mark of the kernel, says that it is one.
#[test]
fn the_ring_in_a_row_does_not_make_a_change_of_the_core_one_for_the_phone() {
    let mut lab = Lab::in_its_first_state();
    let ask = lab.wish_as("cand-1", "core.words", "core_code", "ring_1", OLD);
    ok(&mut lab.system, "promotion.propose", ask);
    // The kit gives this receipt to a real one.
    let receipt = "d".repeat(64);
    lab.raw(&format!(
        "UPDATE evolution_candidates SET conformance_receipt_sha256 = '{receipt}'"
    ));
    lab.decide("cand-1", "accept", "owner_merge", 0.0);
    lab.step("promotion.start_shadow", "cand-1");
    let (id, token) = phone(&lab);
    assert_eq!(lab.step_refused(ASK, "cand-1"), "ERR_OWNER_MERGES");
    lab.raw("UPDATE evolution_candidates SET trust_ring = 'ring_2b' WHERE candidate_id = 'cand-1'");
    let asked = lab.try_step(ASK, "cand-1");
    if asked.get("result").is_some() {
        let mut device = connect(&lab.home, &token);
        let answer = device.call(RESOLVE, says(&id, &asked["result"], true));
        panic!("asked, and the phone has said yes: {answer}");
    }
    assert_eq!(code_of(&asked), "ERR_OWNER_MERGES", "{asked}");
    assert_eq!(lab.count("SELECT count(*) FROM pending_approvals"), 0);
}

/// A lesson and a change that nobody decides have no question, and neither has one that is decided.
#[test]
fn a_lesson_asks_nobody_from_far_away() {
    let mut lab = Lab::in_its_first_state();
    lab.lesson(
        "lesson-1",
        "rule.mine",
        "Μίλα μου ελληνικά, except for code.",
    );
    assert_eq!(lab.step_refused(ASK, "lesson-1"), "ERR_INVALID_TRANSITION");
    lab.taught("lesson-2", "rule.yours", OLD);
    assert_eq!(lab.step_refused(ASK, "lesson-2"), "ERR_INVALID_TRANSITION");
    assert_eq!(lab.step_refused(ASK, "no-such-change"), "ERR_NOT_FOUND");
    assert_eq!(lab.count("SELECT count(*) FROM pending_approvals"), 0);
}

/// The live version moves at this moment. The yes to a change of it waits, and then it is about something that is not live any more.
#[test]
fn a_yes_waits_for_whoever_moves_the_live_version() {
    let mut lab = Lab::in_its_first_state();
    lab.taught("cand-1", PART, OLD);
    waiting(&mut lab, "cand-2", PART, NEW);
    let (id, token) = phone(&lab);
    let question = lab.step(ASK, "cand-2");
    let undo = json!({"command_id": "undo", "candidate_id": "cand-1", "reason": "Δεν μου άρεσε"});
    let held = lab.held_at("kernel.roll_back.before_switch", UNDO, &undo);
    let mut device = connect(&lab.home, &token);
    send(&mut device, RESOLVE, &says(&id, &question, true));
    a_moment();
    assert!(!device.has_message(), "the yes did not wait");
    held.go_on();
    let answer = device.next_answer();
    assert!(answer.get("result").is_none(), "{answer}");
    assert_ne!(both(&lab, "cand-2").0, "approved");
}

/// An answer that has begun and a question that is asked now take their locks in one order, so both come to an end.
#[test]
fn a_question_that_is_asked_while_an_answer_is_written_gets_its_turn() {
    let mut lab = Lab::in_its_first_state();
    waiting(&mut lab, "cand-1", PART, OLD);
    waiting(&mut lab, "cand-2", "rule.other", NEW);
    let question = lab.step(ASK, "cand-1");
    let mut yes = decision(&question["approval"]["approval_id"], true, 0);
    yes["command_id"] = json!("yes");
    let held = lab.held_at("kernel.guarded_intent.after_intent", RESOLVE, &yes);
    let ask = json!({"command_id": "ask", "candidate_id": "cand-2"});
    send(&mut lab.system, ASK, &ask);
    a_moment();
    assert_eq!(held.go_on()["result"]["status"], "approved");
    let asked = lab.system.next_answer();
    let change = &asked["result"]["approval"]["payload"]["change"];
    assert_eq!(change["candidate_id"], "cand-2", "{asked}");
}

/// Somebody who does their part on a connection of their own.
type Caller = Box<dyn FnOnce(&common::Home) + Send>;

/// Everybody at once, each on their own connection: whoever asks, answers, takes back, says no and gives marks. Nobody waits for ever, and
/// at the end each question says the same as its change.
#[test]
fn many_callers_at_once_end_and_every_answer_fits_its_change() {
    let mut lab = Lab::new();
    lab.in_use("used-1", "rule.used", OLD);
    let ids = [1, 2, 3, 4].map(|one| format!("cand-{one}"));
    for (number, id) in ids.iter().enumerate() {
        let words = format!("{NEW} Part {number}.");
        waiting(&mut lab, id, &format!("rule.part-{number}"), &words);
    }
    let (phone_id, token) = phone(&lab);
    let (other_id, _) = pair_with(&lab.home, "Άλλη συσκευή", json!({}));
    let (tell, told) = mpsc::channel();
    let mut work: Vec<Caller> = Vec::new();
    for round in 0..2 {
        for id in ids.clone() {
            let (phone_id, token) = (phone_id.clone(), token.clone());
            work.push(Box::new(move |home| {
                let mut system = home.system();
                let asked = system.call(
                    ASK,
                    json!({"command_id": format!("ask-{round}-{id}"), "candidate_id": id}),
                );
                if asked.get("result").is_none() {
                    return;
                }
                let mut answer = says(&phone_id, &asked["result"], id.ends_with(['1', '3']));
                answer["command_id"] = json!(format!("say-{round}-{id}"));
                connect(home, &token).call(RESOLVE, answer);
            }));
        }
    }
    work.push(Box::new(move |home| {
        for _ in 0..6 {
            home.owner()
                .call(PAIR, json!({"device_id": other_id, "acts_for_owner": true}));
            home.owner().call(
                PAIR,
                json!({"device_id": other_id, "acts_for_owner": false}),
            );
        }
    }));
    let undoes = token.clone();
    work.push(Box::new(move |home| {
        let ask =
            json!({"command_id": "undo", "candidate_id": "used-1", "reason": "Δεν μου άρεσε"});
        connect(home, &undoes).call(UNDO, ask);
    }));
    work.push(Box::new(|home| {
        let ask = json!({"command_id": "no", "candidate_id": "cand-4", "reason": "Όχι"});
        home.owner().call(REJECT, ask);
    }));
    let all = work.len();
    std::thread::scope(|scope| {
        for one in work {
            let (tell, home) = (tell.clone(), &lab.home);
            scope.spawn(move || {
                one(home);
                tell.send(()).unwrap();
            });
        }
        for number in 0..all {
            let came = told.recv_timeout(Duration::from_secs(60));
            assert!(came.is_ok(), "{number} of {all} came to an end");
        }
    });
    // A yes and an approved change, a no and a rejected one, and nothing in between.
    let odd = "SELECT count(*) FROM pending_approvals AS asked
        JOIN evolution_candidates AS change ON change.candidate_id = json_extract(asked.payload_json, '$.change.candidate_id')
        WHERE (asked.status = 'approved') AND change.status != 'approved' OR (asked.status = 'denied') AND change.status != 'rejected'";
    assert_eq!(lab.count(odd), 0);
    assert_eq!(lab.status("used-1"), "rolled_back");
    // Only a newer question ends an older one, so the last one about each change was heard.
    let ends = ids.map(|id| lab.status(&id));
    assert_eq!(ends, ["approved", "rejected", "approved", "rejected"]);
}
