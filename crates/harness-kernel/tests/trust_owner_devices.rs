//! One person with several surfaces over the socket (plan §13, Appendix B): the owner lets a device act for the owner, takes that back, and
//! nobody else can. Whoever answers first counts, and the record says who it was.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::devices::{answer_of, connect, pair, pair_with};
use common::machine::{
    ask, assert_unchanged, decision, ok, project, refused, run_in, shell, start_calm, state,
};
use common::sandbox::{text_of, wish};
use common::{Client, Home};
use harness_kernel::table::{METHODS, State};
use serde_json::{Value, json};
use std::sync::Barrier;

const RUN: &str = "run-1";
const GREEK: &str = "Το κινητό της Μαρίας";

fn marked(home: &Home, name: &str) -> (String, String) {
    pair_with(home, name, json!({"acts_for_owner": true}))
}

fn mark(home: &Home, device: &str, acts: bool) -> Value {
    let params = json!({"device_id": device, "acts_for_owner": acts});
    ok(&mut home.owner(), "trust.device_pair", params)["device"].clone()
}

fn review(client: &mut Client) -> Value {
    ok(client, "run.review", json!({"run_id": RUN}))["approvals"].clone()
}

fn resolve(client: &mut Client, answer: Value) -> String {
    refused(client, "trust.approval_resolve", answer)
}

#[test]
fn a_device_acts_for_the_owner_only_after_the_owner_said_so() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    std::fs::write(root.join("a"), "καλημέρα\n").unwrap();
    let lease = run_in(&mut system, RUN, &root, "worktree");
    let (phone, token) = pair(&home, GREEK);
    let known = json!({"device_token": token});
    let device = ok(&mut system, "trust.device_verify", known.clone());
    assert_eq!(
        (&device["name"], &device["acts_for_owner"]),
        (&json!(GREEK), &json!(false))
    );
    let mut connection = connect(&home, &token);
    let before = ok(
        &mut system,
        "trust.approval_create",
        wish("cmd-0", lease, "cp a before"),
    );
    assert_eq!(before["owner_devices"], json!([]));
    assert_eq!(
        resolve(&mut connection, answer_of(&phone, &before)),
        "ERR_DENIED"
    );
    let device = mark(&home, &phone, true);
    assert_eq!(device["acts_for_owner"], json!(true));
    assert_eq!(ok(&mut system, "trust.device_verify", known), device);
    // The older question did not name the phone, and nobody adds it.
    assert_eq!(
        resolve(&mut connection, answer_of(&phone, &before)),
        "ERR_DENIED"
    );
    let ask = wish("cmd-1", lease, "cp a b");
    let question = ok(&mut system, "trust.approval_create", ask.clone());
    assert_eq!(question["owner_devices"], json!([phone]));
    assert_eq!(review(&mut system)["questions"][1], question);
    let answer = ok(
        &mut connection,
        "trust.approval_resolve",
        answer_of(&phone, &question),
    );
    let by = json!({"kind": "device", "id": phone});
    assert_eq!(
        (&answer["status"], &answer["answered_by"]),
        (&json!("approved"), &by)
    );
    // The command runs with this yes, and the review of the run says who gave it.
    let mut run = ask;
    run["command_id"] = json!("cmd-run");
    run["approval_id"] = question["approval"]["approval_id"].clone();
    let done = ok(&mut system, "trust.run_sandboxed", run);
    let complaint = text_of(&mut system, &done["stderr"]);
    assert_eq!(
        (&done["end"], &done["code"]),
        (&json!("exited"), &json!(0)),
        "{complaint}"
    );
    let shown = review(&mut system);
    let given = &shown["answers"];
    assert_eq!(given.as_array().unwrap().len(), 1, "{shown}");
    assert_eq!(given[0]["answered_by"], by);
    assert_eq!(
        (&given[0]["status"], &given[0]["surface"]),
        (&json!("approved"), &json!("mobile"))
    );
    assert!(given[0]["used_at"].is_string(), "{shown}");
}

/// A server shows a phone the questions that name it. A question that was asked before the owner took the right back named the phone, and it
/// would go on showing the command and its files for as long as it waits.
#[test]
fn a_question_names_only_the_devices_that_may_answer_it_now() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    std::fs::write(root.join("a"), "καλημέρα\n").unwrap();
    let lease = run_in(&mut system, RUN, &root, "worktree");
    let (phone, token) = marked(&home, GREEK);
    let (tablet, _) = marked(&home, "Tablet");
    let question = ok(
        &mut system,
        "trust.approval_create",
        wish("cmd-1", lease, "cp a b"),
    );
    let mut named = || {
        let open = ok(&mut home.owner(), "trust.approval_list", json!({}));
        let of_run = review(&mut system);
        let (one, other) = (&open["questions"][0], &of_run["questions"][0]);
        assert_eq!(one, other);
        assert_eq!(one["approval"], question["approval"]);
        let mut ids: Vec<String> = serde_json::from_value(one["owner_devices"].clone()).unwrap();
        ids.sort();
        ids
    };
    let both = {
        let mut ids = vec![phone.clone(), tablet.clone()];
        ids.sort();
        ids
    };
    assert_eq!(named(), both);
    mark(&home, &phone, false);
    assert_eq!(named(), [tablet]);
    let mut connection = connect(&home, &token);
    let answer = answer_of(&phone, &question);
    assert_eq!(resolve(&mut connection, answer.clone()), "ERR_DENIED");
    // With the right given back, it is asked again, and its answer counts.
    mark(&home, &phone, true);
    assert_eq!(named(), both);
    let yes = ok(&mut connection, "trust.approval_resolve", answer);
    assert_eq!(yes["status"], json!("approved"));
}

#[test]
fn only_the_owner_gives_the_mark_and_only_on_a_connection_of_the_owner() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let (phone, token) = marked(&home, GREEK);
    let (tablet, _) = pair(&home, "Tablet");
    let code = |params: Value| {
        let invited = ok(&mut home.owner(), "trust.device_pair", params);
        invited["invitation"]["code"].clone()
    };
    let open = code(json!({}));
    let mut device = connect(&home, &token);
    let before = state(&home);
    let forms = [
        json!({"acts_for_owner": true}),
        json!({"acts_for_owner": false}),
        json!({"device_id": phone, "acts_for_owner": true}),
        json!({"device_id": tablet, "acts_for_owner": true}),
        json!({"device_id": tablet, "acts_for_owner": false}),
        json!({"device_id": tablet}),
        json!({"invitation": open, "name": "Τρίτο", "acts_for_owner": true}),
    ];
    for form in &forms {
        for client in [&mut device, &mut system] {
            let code = refused(client, "trust.device_pair", form.clone());
            assert_eq!(code, "ERR_DENIED", "{form}");
        }
    }
    // The owner says it in one of two ways. Anything between them is a mistake and changes nothing.
    let mut owner = home.owner();
    for (wrong, code) in [
        (json!({"device_id": tablet}), "ERR_SCHEMA_REQUIRED"),
        (forms[6].clone(), "ERR_SCHEMA_REQUIRED"),
        (
            json!({"device_id": "dev_none", "acts_for_owner": true}),
            "ERR_NOT_FOUND",
        ),
        (
            json!({"device_id": "dev_none", "acts_for_owner": false}),
            "ERR_NOT_FOUND",
        ),
        (
            json!({"device_id": tablet, "acts_for_owner": "yes"}),
            "ERR_SCHEMA_TYPE",
        ),
        (
            json!({"device_id": tablet, "acts_for_owner": true, "who": "me"}),
            "ERR_SCHEMA_UNKNOWN_FIELD",
        ),
    ] {
        assert_eq!(
            refused(&mut owner, "trust.device_pair", wrong.clone()),
            code,
            "{wrong}"
        );
    }
    assert_unchanged(&home, &before);
    // The invitation of an ordinary device is still open, and lets in an ordinary device.
    let with = json!({"invitation": open, "name": "Τρίτο"});
    let paired = ok(&mut system, "trust.device_pair", with);
    assert_eq!(paired["device"]["acts_for_owner"], json!(false));
}

/// Secrets, pairing, the mark, the switches, a promotion: none of these is a question that somebody could answer, and a device that acts for
/// the owner cannot call them. It can do the three things that every device can, and it can refuse a change of the harness or take one back
/// (D67). A device without the mark cannot do these two either.
#[test]
fn a_device_with_the_mark_can_call_only_two_methods_more() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (_, token) = marked(&home, GREEK);
    let mut device = connect(&home, &token);
    let before = state(&home);
    let own = ["kernel.ping", "kernel.version", "trust.approval_resolve"];
    let with_the_mark = ["promotion.reject", "promotion.roll_back"];
    let there: Vec<&str> = METHODS
        .iter()
        .filter(|spec| matches!(spec.state, State::Registered))
        .map(|spec| spec.name)
        .collect();
    for method in [
        "trust.secret_set",
        "trust.secret_command",
        "trust.secret_delete",
        "trust.device_pair",
        "trust.device_revoke",
        "trust.approval_create",
        "guards.set_killswitch",
        "store.approve_and_promote",
        "store.rollback",
        "run.review",
    ] {
        assert!(there.contains(&method), "{method}");
    }
    // The first message of a connection is answered in its own way.
    let not_own = |method: &&&str| !own.contains(method) && **method != "kernel.handshake";
    for method in there.iter().filter(not_own) {
        let code = refused(&mut device, method, json!({}));
        if with_the_mark.contains(method) {
            assert_eq!(code, "ERR_SCHEMA_TYPE", "{method}");
        } else {
            assert_eq!(code, "ERR_DENIED", "{method}");
        }
    }
    ok(&mut device, "kernel.ping", json!({}));
    assert_unchanged(&home, &before);
    let (_, token) = pair(&home, "tablet");
    let mut unmarked = connect(&home, &token);
    for method in with_the_mark {
        let change = json!({"candidate_id": "cand-1", "reason": "no"});
        assert_eq!(
            refused(&mut unmarked, method, change),
            "ERR_DENIED",
            "{method}"
        );
    }
}

/// Ring 3 is a question, and it is one for the owner alone.
#[test]
fn a_question_that_reaches_ring_3_is_for_the_owner_alone() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &project(&home), "worktree");
    let (phone, token) = marked(&home, GREEK);
    let mut device = connect(&home, &token);
    let push = "git push origin main";
    let judged = ok(
        &mut system,
        "trust.check_permission",
        json!({"run_id": RUN, "request": shell(push)}),
    );
    assert_eq!(
        (&judged["verdict"], &judged["ring"]),
        (&json!("ask"), &json!("ring_3")),
        "{judged}"
    );
    let question = ask(&mut system, "cmd-1", RUN, lease, push);
    assert_eq!(question["owner_devices"], json!([]));
    assert_eq!(
        resolve(&mut device, answer_of(&phone, &question)),
        "ERR_DENIED"
    );
    let of_owner = decision(&question["approval"]["approval_id"], false, 0);
    ok(&mut home.owner(), "trust.approval_resolve", of_owner);
    // An ordinary question beside it names the phone.
    let shared = ask(&mut system, "cmd-2", RUN, lease, "cp a b");
    assert_eq!(shared["owner_devices"], json!([phone]));
}

#[test]
fn a_mark_that_is_taken_back_or_a_device_that_is_removed_answers_nothing() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &project(&home), "worktree");
    let (phone, phone_token) = marked(&home, GREEK);
    let (tablet, tablet_token) = marked(&home, "Tablet");
    let mut sorted = [phone.clone(), tablet.clone()];
    sorted.sort();
    let open = ask(&mut system, "cmd-1", RUN, lease, "cp a open");
    let given = ask(&mut system, "cmd-2", RUN, lease, "cp a given");
    let last = ask(&mut system, "cmd-3", RUN, lease, "cp a last");
    assert_eq!(open["owner_devices"], json!(sorted));
    let mut with_phone = connect(&home, &phone_token);
    let mut with_tablet = connect(&home, &tablet_token);
    ok(
        &mut with_phone,
        "trust.approval_resolve",
        answer_of(&phone, &given),
    );
    ok(
        &mut with_tablet,
        "trust.approval_resolve",
        answer_of(&tablet, &last),
    );
    let device = mark(&home, &phone, false);
    assert_eq!(device["acts_for_owner"], json!(false));
    assert_eq!(
        resolve(&mut with_phone, answer_of(&phone, &open)),
        "ERR_DENIED"
    );
    ok(&mut with_phone, "kernel.ping", json!({}));
    let gone = json!({"command_id": "cmd-r", "device_id": tablet});
    let gone = ok(&mut home.owner(), "trust.device_revoke", gone);
    assert_eq!(gone["ended_approvals"], json!(1));
    // The kernel ends the connection by itself. `trust_devices.rs` has the call that comes before that.
    let last_word = with_tablet.next_answer();
    assert_eq!(
        last_word["error"]["data"]["code"],
        json!("ERR_UNAUTHENTICATED")
    );
    // Neither yes is worth anything now, and the owner is asked again.
    for (name, question) in [("given", &given), ("last", &last)] {
        let text = format!("cp a {name}");
        let mut run = wish(&format!("cmd-run-{name}"), lease, &text);
        run["approval_id"] = question["approval"]["approval_id"].clone();
        // The question named no time, so the command has the same one.
        run.as_object_mut().unwrap().remove("wall_ms");
        assert_eq!(
            refused(&mut system, "trust.run_sandboxed", run),
            "ERR_DENIED"
        );
        let again = ask(&mut system, &format!("cmd-again-{name}"), RUN, lease, &text);
        assert_ne!(
            again["approval"]["approval_id"],
            question["approval"]["approval_id"]
        );
        assert_eq!(again["owner_devices"], json!([]));
    }
    // The open question stays, for the owner.
    let yes = decision(&open["approval"]["approval_id"], true, 0);
    let answer = ok(&mut home.owner(), "trust.approval_resolve", yes);
    assert_eq!(
        answer["answered_by"],
        json!({"kind": "owner", "id": "owner"})
    );
}

fn sql(home: &Home, text: &str, with: &[&str]) {
    let ledger = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    let changed = ledger.execute(text, rusqlite::params_from_iter(with));
    assert_eq!(changed.unwrap(), 1, "{text}");
}

/// Somebody can write into the ledger. That makes nobody act for the owner.
#[test]
fn a_changed_list_or_a_written_mark_gives_no_device_a_right() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &project(&home), "worktree");
    let (phone, _) = marked(&home, GREEK);
    let (other, token) = pair(&home, "Ξένο");
    let mut device = connect(&home, &token);
    let copy = "UPDATE paired_devices SET owner_mark =
                    (SELECT owner_mark FROM paired_devices WHERE device_id = ?2) WHERE device_id = ?1";
    sql(&home, copy, &[&other, &phone]);
    let known = json!({"device_token": token});
    let shown = ok(&mut system, "trust.device_verify", known);
    assert_eq!(shown["acts_for_owner"], json!(false));
    let question = ask(&mut system, "cmd-good", RUN, lease, "cp a good");
    assert_eq!(question["owner_devices"], json!([phone]));
    assert_eq!(
        resolve(&mut device, answer_of(&other, &question)),
        "ERR_DENIED"
    );
    let joined = json!({"owner_devices": [other, phone], "answered_by": null}).to_string();
    let more = json!({"owner_devices": [phone], "answered_by": null, "more": 1}).to_string();
    for (number, changed) in [Some(joined.as_str()), Some(&more), Some("{"), None]
        .into_iter()
        .enumerate()
    {
        let bad = ask(
            &mut system,
            &format!("cmd-{number}"),
            RUN,
            lease,
            &format!("cp a {number}"),
        );
        let id = bad["approval"]["approval_id"].as_str().unwrap();
        match changed {
            Some(text) => sql(
                &home,
                "UPDATE sealed_approvals SET bound_json = ?2 WHERE approval_id = ?1",
                &[id, text],
            ),
            // The form of the first seal, with the seal of the second one.
            None => sql(
                &home,
                "UPDATE sealed_approvals SET bound_json = NULL WHERE approval_id = ?1",
                &[id],
            ),
        }
        let yes = decision(&bad["approval"]["approval_id"], true, 0);
        for (client, answer) in [
            (&mut device, answer_of(&other, &bad)),
            (&mut home.owner(), yes),
        ] {
            assert_eq!(
                resolve(client, answer),
                "ERR_APPROVAL_TAMPERED",
                "{changed:?}"
            );
        }
        let shown = review(&mut system);
        assert_eq!(shown["questions"], json!([question]), "{changed:?}");
        let named = shown["tampered"].as_array().unwrap();
        assert_eq!(named.len(), number + 1, "{shown}");
        assert!(named.contains(&json!(id)), "{shown}");
    }
}

#[test]
fn of_an_owner_and_a_telephone_at_the_same_moment_the_first_one_counts() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &project(&home), "worktree");
    let (phone, token) = marked(&home, GREEK);
    let mut won = [0, 0];
    for round in 0..12 {
        let question = ask(
            &mut system,
            &format!("cmd-{round}"),
            RUN,
            lease,
            &format!("cp a b{round}"),
        );
        let mut of_owner = decision(&question["approval"]["approval_id"], false, 0);
        of_owner["command_id"] = json!(format!("cmd-owner-{round}"));
        let mut of_phone = answer_of(&phone, &question);
        of_phone["command_id"] = json!(format!("cmd-phone-{round}"));
        let start = Barrier::new(2);
        let mut both = [
            (home.owner(), of_owner, "denied"),
            (connect(&home, &token), of_phone, "approved"),
        ];
        let answers: Vec<Value> = std::thread::scope(|scope| {
            let threads: Vec<_> = both
                .iter_mut()
                .map(|(client, answer, _)| {
                    let (start, answer) = (&start, answer.clone());
                    scope.spawn(move || {
                        start.wait();
                        client.call("trust.approval_resolve", answer)
                    })
                })
                .collect();
            threads.into_iter().map(|one| one.join().unwrap()).collect()
        });
        let first = usize::from(answers[0].get("result").is_none());
        let (winner, loser) = (&answers[first], &answers[1 - first]);
        assert_eq!(winner["result"]["status"], json!(both[first].2), "{winner}");
        assert_eq!(
            loser["error"]["data"]["code"],
            json!("ERR_COMMAND_CONFLICT"),
            "{loser}"
        );
        won[first] += 1;
        // A repeat of either gives the same answer again, and the record names the first one.
        for (number, (client, answer, _)) in both.iter_mut().enumerate() {
            let again = client.call("trust.approval_resolve", answer.clone());
            assert_eq!(again.get("result"), answers[number].get("result"));
        }
        let id = &question["approval"]["approval_id"];
        let given = review(&mut system)["answers"].clone();
        let given = given.as_array().unwrap().iter();
        let of_this: Vec<&Value> = given.filter(|one| one["approval_id"] == *id).collect();
        assert_eq!(of_this.len(), 1);
        assert_eq!(of_this[0]["answered_by"], winner["result"]["answered_by"]);
    }
    assert_eq!(won[0] + won[1], 12);
}
