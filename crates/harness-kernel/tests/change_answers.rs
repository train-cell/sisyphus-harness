//! The owner decides a change of the harness from a device of theirs (plan §13 function 3, Appendix B, decision D67): the kernel seals into a
//! question what is decided, the device answers it once, and everything is looked at again at that moment.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Client;
use common::devices::{answer_of, answer_with_code, connect, pair, pair_with};
use common::evolving::{DAY_MS, Lab, Task, code_of, text};
use common::machine::{decision, ok, refused};
use serde_json::{Value, json};
use std::slice::from_ref;
use std::sync::Barrier;

const PART: &str = "rule.follow-up";
const OLD: &str = "Κράτα το έργο.";
const NEW: &str = "Κράτα και τον κλάδο.";
const OTHER: &str = "Κράτα και τη δοκιμή.";
const ASK: &str = "promotion.ask_owner";
const RESOLVE: &str = "trust.approval_resolve";
const REJECT: &str = "promotion.reject";
const UNDO: &str = "promotion.roll_back";

struct Phone {
    id: String,
    token: String,
    client: Client,
}

/// A device that acts for the owner.
fn phone(lab: &Lab) -> Phone {
    let (id, token) = pair_with(&lab.home, "Το κινητό μου", json!({"acts_for_owner": true}));
    let client = connect(&lab.home, &token);
    Phone { id, token, client }
}

impl Phone {
    fn answer(&self, question: &Value, yes: bool) -> Value {
        let mut answer = answer_with_code(&self.id, question);
        answer["decision"] = json!(if yes { "approved" } else { "denied" });
        answer
    }

    fn says(&mut self, question: &Value, yes: bool) -> Value {
        let answer = self.answer(question, yes);
        ok(&mut self.client, RESOLVE, answer)
    }

    fn is_refused(&mut self, question: &Value, yes: bool) -> String {
        let answer = self.answer(question, yes);
        refused(&mut self.client, RESOLVE, answer)
    }
}

/// A change that the gate has accepted and left to the owner.
fn waiting(lab: &mut Lab, id: &str, part: &str, words: &str) {
    lab.propose(id, part, words, |_| {});
    lab.decide(id, "accept", "owner", 0.0);
    let story = lab.step("promotion.start_shadow", id);
    assert_eq!(story["status"], "awaiting_approval", "{story}");
}

fn open_questions(lab: &mut Lab) -> Vec<Value> {
    let listed = ok(&mut lab.owner, "trust.approval_list", json!({}));
    assert_eq!(listed["tampered"], json!([]), "{listed}");
    listed["questions"].as_array().unwrap().clone()
}

#[test]
fn a_yes_from_the_phone_is_the_yes_of_the_owner() {
    let mut lab = Lab::in_its_first_state();
    lab.taught("cand-1", PART, OLD);
    let before = lab.live(PART);
    waiting(&mut lab, "cand-2", PART, NEW);
    let mut phone = phone(&lab);
    let question = lab.step(ASK, "cand-2");
    let record = &question["approval"];
    // What is decided stands in the question, by its digests. The caller has given nothing but the name of the change.
    let change = &record["payload"]["change"];
    assert_eq!(change["candidate_id"], "cand-2");
    assert_eq!(change["candidate_sha256"], json!(lab.wished("cand-2")));
    assert_eq!(change["baseline_sha256"], json!(before));
    assert_eq!(change["trust_ring"], "ring_2a");
    assert_eq!(record["base_revision"], json!(before));
    assert_eq!(record["payload"]["gate"]["decides"], "owner");
    assert_eq!(record["payload"]["gate"]["checks"][0]["state"], "passed");
    assert_eq!(
        (&record["kind"], &record["scopes"], &record["target"]),
        (
            &json!("worktree_merge"),
            &json!(["harness_change"]),
            &json!(PART)
        )
    );
    assert_eq!(record.get("run_id"), None);
    assert_eq!(question["owner_devices"], json!([phone.id]));
    // It is asked once, however often somebody asks, and it stands in the list of all questions.
    assert_eq!(lab.step(ASK, "cand-2"), question);
    assert_eq!(open_questions(&mut lab), from_ref(&question));
    let answer = phone.says(&question, true);
    assert_eq!(
        (&answer["status"], &answer["answered_by"]),
        (
            &json!("approved"),
            &json!({"kind": "device", "id": phone.id})
        )
    );
    assert_eq!(lab.status("cand-2"), "approved");
    assert!(open_questions(&mut lab).is_empty());
    let id = record["approval_id"].as_str().unwrap();
    assert_eq!(
        lab.word("SELECT approval_id FROM evolution_candidates WHERE candidate_id = 'cand-2'"),
        id
    );
    // The yes is used up with the change, so it is worth nothing for anything else.
    let used = format!(
        "SELECT count(*) FROM pending_approvals WHERE approval_id = '{id}' AND consumed_at_utc IS NOT NULL"
    );
    assert_eq!(lab.count(&used), 1);
    assert_eq!(phone.is_refused(&question, true), "ERR_COMMAND_CONFLICT");
    // The kernel knows its mark again after a new start, and the change goes the same way as with a yes at the computer.
    lab.again(&[]);
    lab.step("promotion.start_shadow", "cand-2");
    lab.step("promotion.start_canary", "cand-2");
    lab.sessions("cand-2", 20, |_| Task::Good);
    let story = lab.step("promotion.promote", "cand-2");
    assert_eq!(
        (&story["status"], &story["way"]["decided_by"]),
        (&json!("promoted"), &json!("owner"))
    );
    assert_eq!(lab.live_files().values().collect::<Vec<_>>(), [&text(NEW)]);
}

#[test]
fn a_no_from_the_phone_ends_the_change_with_its_reason() {
    let mut lab = Lab::in_its_first_state();
    let mut phone = phone(&lab);
    let failed = "SELECT count(*) FROM change_ends WHERE outcome = 'failed'";
    // The no to the question itself has no words, and the record says that it was the owner.
    waiting(&mut lab, "cand-1", PART, OLD);
    let question = lab.step(ASK, "cand-1");
    assert_eq!(phone.says(&question, false)["status"], "denied");
    let story = lab.story("cand-1");
    assert_eq!(
        (&story["status"], &story["reason"]),
        (&json!("rejected"), &json!("OWNER_NO"))
    );
    assert_eq!(lab.count(failed), 1);
    // With a reason it goes to the change itself, and the question is over with it.
    waiting(&mut lab, "cand-2", PART, NEW);
    let question = lab.step(ASK, "cand-2");
    let no =
        json!({"command_id": "no-1", "candidate_id": "cand-2", "reason": "Μπερδεύει τους κλάδους"});
    let ended = ok(&mut phone.client, REJECT, no.clone());
    assert_eq!(ended["status"], "rejected");
    assert_eq!(ok(&mut phone.client, REJECT, no), ended);
    assert_eq!(lab.story("cand-2")["reason"], "Μπερδεύει τους κλάδους");
    assert_eq!(lab.count(failed), 2);
    assert!(open_questions(&mut lab).is_empty());
    assert_eq!(phone.is_refused(&question, true), "ERR_INVALID_TRANSITION");
    assert_eq!(lab.status("cand-2"), "rejected");
    // Whoever proposes the same again hears that it is known.
    let again = lab.wish("cand-3", PART, NEW, |_| {});
    assert_eq!(
        refused(&mut lab.system, "promotion.propose", again),
        "ERR_CHANGE_KNOWN"
    );
}

#[test]
fn nobody_but_the_owner_and_their_marked_devices_answers() {
    let mut lab = Lab::in_its_first_state();
    waiting(&mut lab, "cand-1", PART, OLD);
    let mut mine = phone(&lab);
    let (stranger, token) = pair(&lab.home, "Ταμπλέτα");
    let mut other = connect(&lab.home, &token);
    let question = lab.step(ASK, "cand-1");
    let approval = &question["approval"]["approval_id"];
    // Whoever asks cannot answer, in no name.
    for by in [
        json!({"kind": "system", "id": "system"}),
        json!({"kind": "owner", "id": "owner"}),
        json!({"kind": "device", "id": mine.id}),
    ] {
        let mut answer = decision(approval, true, 0);
        answer["decided_by"] = by;
        assert_eq!(refused(&mut lab.system, RESOLVE, answer), "ERR_DENIED");
    }
    // Neither does a device without the mark, in its own name or in the one of the phone, also when it gets the mark later.
    for name in [&stranger, &mine.id] {
        let answer = answer_with_code(name, &question);
        assert_eq!(refused(&mut other, RESOLVE, answer), "ERR_DENIED");
    }
    let mark = |lab: &mut Lab, device: &str, acts: bool| {
        let params = json!({"device_id": device, "acts_for_owner": acts});
        ok(&mut lab.owner, "trust.device_pair", params);
    };
    let no = json!({"candidate_id": "cand-1", "reason": "Όχι"});
    let undo = json!({"candidate_id": "cand-1", "reason": "Πίσω"});
    assert_eq!(refused(&mut other, REJECT, no.clone()), "ERR_DENIED");
    assert_eq!(refused(&mut other, UNDO, undo.clone()), "ERR_DENIED");
    mark(&mut lab, &stranger, true);
    let answer = answer_with_code(&stranger, &question);
    assert_eq!(refused(&mut other, RESOLVE, answer), "ERR_DENIED");
    // The phone itself has no other way to a yes, and can bring no change and switch nothing on.
    let wished = lab.wished("cand-1");
    for (method, ask) in [
        (ASK, json!({"candidate_id": "cand-1"})),
        (
            "promotion.approve",
            json!({"candidate_id": "cand-1", "candidate_sha256": wished}),
        ),
        (
            "store.approve_and_promote",
            json!({"artifact_id": PART, "sha256": wished}),
        ),
        ("promotion.go_on", json!({})),
        ("guards.set_autopromote", json!({"enabled": true})),
        (
            REJECT,
            json!({"candidate_id": "cand-1", "reason": "Όχι τώρα", "is_untried": true}),
        ),
    ] {
        assert_eq!(refused(&mut mine.client, method, ask), "ERR_DENIED");
    }
    // The owner takes the mark back, and everything that the phone could do is over at once.
    mark(&mut lab, &mine.id, false);
    assert_eq!(mine.is_refused(&question, true), "ERR_DENIED");
    assert_eq!(refused(&mut mine.client, REJECT, no), "ERR_DENIED");
    assert_eq!(refused(&mut mine.client, UNDO, undo), "ERR_DENIED");
    // With the mark given again it may answer once more, because the question had named it.
    mark(&mut lab, &mine.id, true);
    ok(
        &mut lab.owner,
        "trust.device_revoke",
        json!({"device_id": mine.id}),
    );
    // Its connection is worth nothing any more.
    assert_eq!(mine.is_refused(&question, true), "ERR_UNAUTHENTICATED");
    assert_eq!(lab.status("cand-1"), "awaiting_approval");
    // The owner at the computer answers the same question.
    ok(&mut lab.owner, RESOLVE, decision(approval, true, 0));
    assert_eq!(lab.status("cand-1"), "approved");
}

/// Whoever has only the token of the phone has not read the card, and in a chat an answer can meet the wrong question.
#[test]
fn a_yes_from_the_phone_gives_the_code_of_its_question() {
    let mut lab = Lab::in_its_first_state();
    waiting(&mut lab, "cand-1", PART, OLD);
    waiting(&mut lab, "cand-2", "rule.second", NEW);
    let mut phone = phone(&lab);
    let question = lab.step(ASK, "cand-1");
    let other = lab.step(ASK, "cand-2");
    let mut without = answer_of(&phone.id, &question);
    assert_eq!(
        refused(&mut phone.client, RESOLVE, without.clone()),
        "ERR_DENIED"
    );
    without["short_code"] = other["short_code"].clone();
    assert_eq!(refused(&mut phone.client, RESOLVE, without), "ERR_DENIED");
    assert_eq!(lab.status("cand-1"), "awaiting_approval");
    assert_eq!(phone.says(&question, true)["status"], "approved");
    // A no does no harm, and the owner at the computer has the change itself before their eyes.
    let mut no = answer_of(&phone.id, &other);
    no["decision"] = json!("denied");
    assert_eq!(ok(&mut phone.client, RESOLVE, no)["status"], "denied");
    waiting(&mut lab, "cand-3", "rule.third", OTHER);
    let third = lab.step(ASK, "cand-3");
    let here = decision(&third["approval"]["approval_id"], true, 0);
    assert_eq!(ok(&mut lab.owner, RESOLVE, here)["status"], "approved");
}

/// What has moved since the question was asked, and what the phone hears.
#[test]
fn a_yes_counts_only_for_what_stood_in_the_question() {
    type Move = fn(&mut Lab);
    let moves: [(&str, Move, &str); 7] = [
        (
            "the version of the change",
            |lab| {
                lab.any_sql(&format!(
                    "UPDATE evolution_candidates SET candidate_sha256 = '{}' WHERE candidate_id = 'cand-2'",
                    "b".repeat(64)
                ));
            },
            "ERR_APPROVAL_DRIFT",
        ),
        (
            "a word of the gate that somebody wrote",
            |lab| lab.rewrite("cand-2", &forged(lab)),
            "ERR_APPROVAL_TAMPERED",
        ),
        (
            // While a change of a part waits, the kernel lets no other one of it begin, so only a hand on the disk does this.
            "the live version",
            |lab| {
                let pointer = lab
                    .home
                    .path()
                    .join("store/artifacts")
                    .join(PART)
                    .join("current");
                assert!(pointer.is_file());
                std::fs::write(pointer, format!("{}\n", "b".repeat(64))).unwrap();
            },
            "ERR_STALE_BASE",
        ),
        (
            "what it stands on was taken back, and it with that",
            |lab| {
                let ask = json!({"command_id": "back", "candidate_id": "cand-1", "reason": "Πίσω", "with_later": true});
                ok(&mut lab.owner, UNDO, ask);
            },
            "ERR_INVALID_TRANSITION",
        ),
        (
            "a day has passed",
            |lab| lab.pass(DAY_MS + 1_000),
            "ERR_APPROVAL_EXPIRED",
        ),
        (
            "the owner has said yes at the computer",
            |lab| {
                lab.approve("cand-2");
            },
            "ERR_INVALID_TRANSITION",
        ),
        (
            "the engine has given it up",
            |lab| {
                let ask = json!({"command_id": "lapse", "candidate_id": "cand-2", "reason": "Χωρίς χώρο"});
                ok(&mut lab.system, REJECT, ask);
            },
            "ERR_INVALID_TRANSITION",
        ),
    ];
    for (what, change, code) in moves {
        let mut lab = Lab::in_its_first_state();
        lab.taught("cand-1", PART, OLD);
        waiting(&mut lab, "cand-2", PART, NEW);
        let mut phone = phone(&lab);
        let question = lab.step(ASK, "cand-2");
        change(&mut lab);
        let before = lab.status("cand-2");
        assert_eq!(phone.is_refused(&question, true), code, "{what}");
        assert_eq!(lab.status("cand-2"), before, "{what}");
        // Nobody is asked once more about something that is not so. What somebody wrote into the ledger stays to be looked at.
        let is_shown = !open_questions(&mut lab).is_empty();
        assert_eq!(is_shown, code == "ERR_APPROVAL_TAMPERED", "{what}");
        let yes = "SELECT count(*) FROM rollouts WHERE candidate_id = 'cand-2' AND approved_at IS NOT NULL";
        let by_the_owner = i64::from(before == "approved");
        assert_eq!(lab.count(yes), by_the_owner, "{what}");
    }
}

/// The word that is there, with another difference. It is whole, and nobody has marked it.
fn forged(lab: &Lab) -> String {
    let said = lab.word(
        "SELECT decision_json FROM gate_decisions WHERE candidate_id = 'cand-2' ORDER BY rowid DESC LIMIT 1",
    );
    let forged = said.replace("για τη σύγκριση", "για την τύχη");
    assert_ne!(said, forged);
    forged
}

#[test]
fn a_question_that_is_old_makes_room_for_a_new_one() {
    let mut lab = Lab::in_its_first_state();
    waiting(&mut lab, "cand-1", PART, OLD);
    let mut phone = phone(&lab);
    let first = lab.step(ASK, "cand-1");
    lab.pass(DAY_MS + 1_000);
    assert!(open_questions(&mut lab).is_empty());
    let second = lab.step(ASK, "cand-1");
    assert_ne!(
        first["approval"]["approval_id"],
        second["approval"]["approval_id"]
    );
    assert_ne!(first["short_code"], second["short_code"]);
    assert_eq!(phone.is_refused(&first, true), "ERR_APPROVAL_EXPIRED");
    assert_eq!(open_questions(&mut lab), from_ref(&second));
    // Nobody adds a device to a question. The next one names it, and the one before is over.
    let mut later = self::phone(&lab);
    assert_eq!(later.is_refused(&second, true), "ERR_DENIED");
    let third = lab.step(ASK, "cand-1");
    assert_eq!(open_questions(&mut lab), from_ref(&third));
    assert_eq!(phone.is_refused(&second, true), "ERR_APPROVAL_EXPIRED");
    later.says(&third, true);
    assert_eq!(lab.status("cand-1"), "approved");
}

#[test]
fn only_a_change_that_waits_for_the_owner_becomes_a_question() {
    let mut lab = Lab::new();
    lab.accepted("cand-1", PART, OLD);
    // The gate decides this one alone.
    assert_eq!(lab.step_refused(ASK, "cand-1"), "ERR_INVALID_TRANSITION");
    lab.step("promotion.start_shadow", "cand-1");
    assert_eq!(lab.step_refused(ASK, "cand-1"), "ERR_INVALID_TRANSITION");
    assert_eq!(lab.step_refused(ASK, "cand-9"), "ERR_NOT_FOUND");
    // A change of the core is merged by the owner, at the computer, after its preview there.
    let wish = lab.wish_as("cand-2", "core.words", "core_code", "ring_1", NEW);
    ok(&mut lab.system, "promotion.propose", wish);
    // The kit gives this receipt to a real one.
    let receipt = "d".repeat(64);
    lab.raw(&format!(
        "UPDATE evolution_candidates SET conformance_receipt_sha256 = '{receipt}' WHERE candidate_id = 'cand-2'"
    ));
    lab.decide("cand-2", "accept", "owner_merge", 0.0);
    lab.step("promotion.start_shadow", "cand-2");
    assert_eq!(lab.step_refused(ASK, "cand-2"), "ERR_OWNER_MERGES");
    assert!(open_questions(&mut lab).is_empty());
}

#[test]
fn the_switches_hold_a_yes_back_and_never_a_no() {
    let mut lab = Lab::in_its_first_state();
    waiting(&mut lab, "cand-1", PART, OLD);
    let mut phone = phone(&lab);
    let question = lab.step(ASK, "cand-1");
    lab.home.switches(false, false);
    assert_eq!(phone.is_refused(&question, true), "ERR_GROWTH_OFF");
    // Nothing has moved, so the question waits on and has its answer later.
    assert_eq!(open_questions(&mut lab), from_ref(&question));
    lab.home.switches(true, true);
    phone.says(&question, true);
    waiting(&mut lab, "cand-2", "rule.second", NEW);
    let question = lab.step(ASK, "cand-2");
    lab.home.switches(false, false);
    assert_eq!(phone.says(&question, false)["status"], "denied");
    assert_eq!(lab.status("cand-2"), "rejected");
}

#[test]
fn of_two_answers_at_once_one_counts() {
    for round in 0..4 {
        let mut lab = Lab::in_its_first_state();
        waiting(&mut lab, "cand-1", PART, OLD);
        let (mut one, mut other) = (phone(&lab), phone(&lab));
        let question = lab.step(ASK, "cand-1");
        let start = Barrier::new(2);
        let is_second_yes = round % 2 == 0;
        let (first, second) = std::thread::scope(|scope| {
            let answers = [(&mut one, true), (&mut other, is_second_yes)].map(|(phone, yes)| {
                let (question, start) = (&question, &start);
                scope.spawn(move || {
                    let answer = phone.answer(question, yes);
                    start.wait();
                    phone.client.call(RESOLVE, answer)
                })
            });
            let [first, second] = answers.map(|answer| answer.join().unwrap());
            (first, second)
        });
        let counted = [&first, &second].map(|answer| answer.get("result").is_some());
        assert_eq!(
            counted.iter().filter(|one| **one).count(),
            1,
            "{first} {second}"
        );
        let expected = if counted[0] || is_second_yes {
            "approved"
        } else {
            "rejected"
        };
        assert_eq!(lab.status("cand-1"), expected);
    }
}

/// The process dies at each point of the answer. Afterwards the change has its yes and the question is used up, or neither has happened.
#[test]
fn an_answer_that_is_cut_off_has_happened_or_not() {
    for point in [
        "kernel.guarded_intent.after_intent",
        "kernel.guarded_intent.after_act",
    ] {
        for yes in [true, false] {
            let mut lab = Lab::in_its_first_state();
            waiting(&mut lab, "cand-1", PART, OLD);
            let mut phone = phone(&lab);
            let question = lab.step(ASK, "cand-1");
            let mut answer = phone.answer(&question, yes);
            answer["command_id"] = json!("the-same");
            let armed = format!("{point}:1");
            let marker = lab.home.marker("marker");
            lab.again(&[
                ("HARNESS_FAULT", &armed),
                ("HARNESS_FAULT_MARKER", marker.to_str().unwrap()),
            ]);
            phone.client = connect(&lab.home, &phone.token);
            let call =
                json!({"jsonrpc": "2.0", "id": "armed", "method": RESOLVE, "params": answer});
            phone.client.send_raw(&call.to_string());
            assert!(phone.client.read_raw().is_none(), "{point}: an answer");
            lab.next_kernel();
            let (done, word) = if yes {
                ("approved", "approved")
            } else {
                ("rejected", "denied")
            };
            let is_done = lab.status("cand-1") == done;
            assert_eq!(is_done, point.ends_with("after_act"), "{point}");
            assert_eq!(open_questions(&mut lab).is_empty(), is_done, "{point}");
            // The phone sends the same answer once more and hears what has come of it.
            phone.client = connect(&lab.home, &phone.token);
            let said = ok(&mut phone.client, RESOLVE, answer);
            assert_eq!(said["status"], word, "{point}: {said}");
            assert_eq!(lab.status("cand-1"), done, "{point}");
            let answers =
                "SELECT count(*) FROM pending_approvals WHERE status IN ('approved', 'denied')";
            assert_eq!(lab.count(answers), 1, "{point}");
        }
    }
}

#[test]
fn the_phone_takes_a_change_back_and_never_over_the_words_of_a_person() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", PART, OLD);
    lab.in_use("cand-2", PART, NEW);
    let mut phone = phone(&lab);
    // Somebody has edited the file: the phone changes nothing, and cannot let the words go either.
    let mine = "Δικά μου λόγια.\n";
    let whole = std::fs::read_to_string(lab.live_file(PART)).unwrap();
    std::fs::write(lab.live_file(PART), mine).unwrap();
    let undo = json!({"command_id": "undo-1", "candidate_id": "cand-2", "reason": "Από το κινητό"});
    let answer = phone.client.call(UNDO, undo.clone());
    assert_eq!(code_of(&answer), "ERR_HUMAN_DRIFT_DETECTED");
    let mut over = undo.clone();
    over["edited_sha256"] = lab.edited(PART);
    assert_eq!(refused(&mut phone.client, UNDO, over), "ERR_DENIED");
    assert_eq!(std::fs::read_to_string(lab.live_file(PART)).unwrap(), mine);
    std::fs::write(lab.live_file(PART), whole).unwrap();
    // The later change goes along only when somebody has said so.
    let earlier =
        json!({"command_id": "undo-2", "candidate_id": "cand-1", "reason": "Από το κινητό"});
    assert_eq!(
        refused(&mut phone.client, UNDO, earlier),
        "ERR_LATER_CHANGES"
    );
    // It works with every switch off.
    lab.home.switches(false, false);
    let story = ok(&mut phone.client, UNDO, undo);
    assert_eq!(story["status"], "rolled_back");
    assert_eq!(lab.live_files().values().collect::<Vec<_>>(), [&text(OLD)]);
}
