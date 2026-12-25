//! What a run used, through the socket (plan §4 rule 6, §10.7): its worker says it with the receipt, the observer hears it, and `flags.list`
//! counts it. What cannot be true is refused, and the run stays open for a right one.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start, work};
use serde_json::{Value, json};

const RUN: &str = "run-uses";

fn used() -> Value {
    json!({
        "model_id": "a small model:7b",
        "flags": [{"flag_id": "tools.deferral", "times": 2}],
        "parts": [
            {"part_id": "rule.short", "tokens": null},
            {"part_id": "skill.api-key-rotation", "tokens": 210},
        ],
        "offered": ["skill.tides"],
    })
}

/// A run at work, and its worker.
fn at_work(home: &Home) -> Client {
    let token = work::submitted(&mut work::system(home), RUN);
    let mut worker = work::worker(home, &token);
    work::ok(worker.call("run.append_event", work::moves(RUN, "running")));
    worker
}

fn finish(worker: &mut Client, command: &str, used: &Value) -> Value {
    let receipt = work::receipt(RUN, "failed", Some("gave_up"), "failed");
    let ask = json!({"command_id": command, "run_id": RUN, "receipt": receipt, "used": used});
    worker.call("run.finish", ask)
}

fn times(home: &Home) -> Vec<(Value, Value)> {
    let answer = work::ok(work::system(home).call("flags.list", json!({})));
    let rows = answer["items"].as_array().unwrap().iter();
    rows.map(|row| (row["model_id"].clone(), row["times_fired_30d"].clone()))
        .collect()
}

/// The owner has switched the flag on for these models.
fn on_for(home: &Home, models: &[&str]) {
    let mut owner = home.owner();
    for (at, model) in models.iter().enumerate() {
        work::ok(owner.call(
            "flags.set",
            json!({"command_id": format!("on-{at}"), "flag_id": "tools.deferral", "model_id": model,
                "value": {"kind": "switch", "value": true}, "default_value": {"kind": "switch", "value": false},
                "proven_benefit": false}),
        ));
    }
}

#[test]
fn what_a_run_used_is_told_and_counted_once() {
    let home = Home::new();
    let _kernel = start(&home);
    on_for(&home, &["*", "a small model:7b", "another"]);
    let mut worker = at_work(&home);
    work::ok(finish(&mut worker, "end", &used()));
    // The first answer was lost, so the worker asks again.
    work::ok(finish(&mut worker, "end", &used()));
    let mut told = used();
    told.as_object_mut().unwrap().remove("model_id");
    let page = work::ok(work::system(&home).call("ledger.observe", json!({"limit": 5})));
    assert_eq!(page["runs"][0]["run_id"], json!(RUN));
    assert_eq!(page["runs"][0]["used"], told);
    assert_eq!(
        times(&home),
        [
            (json!("*"), json!(2)),
            (json!("a small model:7b"), json!(2)),
            (json!("another"), json!(0)),
        ]
    );
}

#[test]
fn what_cannot_be_true_is_refused_and_the_run_can_still_end() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut worker = at_work(&home);
    let wrong = [
        ("/flags/0/times", json!(0)),
        ("/flags/0/flag_id", json!("ό,τι έγραψε ο άνθρωπος")),
        ("/flags/0/times", json!("two")),
        ("/parts/1/part_id", json!("rule.short")),
        ("/parts/0/tokens", json!(-1)),
        ("/offered/0", json!("rule.short")),
        ("/offered", Value::Null),
        ("/model_id", json!("*")),
        ("/model_id", json!("two\nlines")),
    ];
    for (at, (place, value)) in wrong.into_iter().enumerate() {
        let mut said = used();
        *said.pointer_mut(place).unwrap() = value;
        let answer = finish(&mut worker, &format!("wrong-{at}"), &said);
        assert!(answer.get("error").is_some(), "{place}: {answer}");
        assert!(
            !answer.to_string().contains("έγραψε"),
            "it says the words again"
        );
    }
    let mut more = used();
    more["because"] = json!("the person asked for it");
    assert!(finish(&mut worker, "more", &more).get("error").is_some());
    let open = work::ok(work::system(&home).call("run.get", json!({"run_id": RUN})));
    assert_eq!(open["state"], json!("running"));
    work::ok(finish(&mut worker, "right", &Value::Null));
    let page = work::ok(work::system(&home).call("ledger.observe", json!({"limit": 5})));
    // Unknown, and not "nothing".
    assert_eq!(page["runs"][0]["used"], Value::Null);
}

/// An ID may have all letters of a key of the owner. It is left out, because the observer hears the names. One that only begins like a key
/// goes too, because nobody can tell the two apart. The run ends in each case, and what is left is told.
#[test]
fn a_name_with_a_key_of_the_owner_is_left_out_and_the_run_ends() {
    let secret = ["github", "pat", "11ABCDEFG0123456789abcdefghijklmnop"].join("_");
    let with_name = |place: &str, value: Value| {
        let mut said = used();
        *said.pointer_mut(place).unwrap() = value;
        said
    };
    let like_one = "skill.github_pr-review";
    let cases = [
        ("/flags/0/flag_id", json!(secret), "/flags", json!([])),
        (
            "/parts/0/part_id",
            json!(secret),
            "/parts",
            json!([used()["parts"][1]]),
        ),
        (
            "/parts/0/part_id",
            json!(like_one),
            "/parts",
            json!([used()["parts"][1]]),
        ),
        ("/offered/0", json!(like_one), "/offered", json!([])),
        // Without its model nobody knows for whom the rest counts.
        ("/model_id", json!(secret), "", Value::Null),
    ];
    for (place, value, left_at, left) in cases {
        let home = Home::new();
        let _kernel = start(&home);
        let wish = json!({"name": "example", "value": secret});
        work::ok(home.owner().call("trust.secret_set", wish));
        let mut worker = at_work(&home);
        work::ok(finish(&mut worker, "end", &with_name(place, value)));
        let mut told = used();
        told.as_object_mut().unwrap().remove("model_id");
        *told.pointer_mut(left_at).unwrap() = left;
        let mut system = work::system(&home);
        let page = work::ok(system.call("ledger.observe", json!({"limit": 5})));
        assert_eq!(page["runs"][0]["used"], told, "{place}");
        let events = work::ok(system.call("run.events", json!({"run_id": RUN})));
        assert!(
            !events.to_string().contains("github_p"),
            "{place}: {events}"
        );
    }
}

/// The list of the names of the keys does not read, so nobody can say what is a secret. Nothing is told about the use then, and the run ends
/// all the same.
#[test]
fn a_run_ends_when_nobody_can_say_what_is_a_secret() {
    let home = Home::new();
    let _kernel = start(&home);
    let wish = json!({"name": "example", "value": "sk-test-0123456789"});
    work::ok(home.owner().call("trust.secret_set", wish));
    let mut worker = at_work(&home);
    std::fs::write(home.path().join("secrets/names.json"), "{").unwrap();
    work::ok(finish(&mut worker, "end", &used()));
    let page = work::ok(work::system(&home).call("ledger.observe", json!({"limit": 5})));
    assert_eq!(page["runs"][0]["used"], Value::Null);
}

/// The kernel has written down whom the run asked, so its worker cannot count for another model.
#[test]
fn a_worker_that_names_another_model_than_the_one_it_asked_counts_for_none() {
    let home = Home::new();
    let _kernel = start(&home);
    on_for(&home, &["*", "a small model:7b", "another"]);
    let mut worker = at_work(&home);
    let ask = json!({"run_id": RUN, "lease_epoch": 0, "attempt": 1, "turn": 0, "provider_id": "here", "model_id": "another",
        "tokens_high": 10, "cost_usd_high": 0.0});
    work::ok(work::system(&home).call("guards.reserve", ask));
    work::ok(finish(&mut worker, "end", &used()));
    let counts: Vec<_> = times(&home).into_iter().map(|(_, times)| times).collect();
    assert_eq!(counts, [json!(0), json!(0), json!(0)]);
}

/// The cleanup of a start takes away the days that no figure reads any more, and no other one.
#[test]
fn the_cleanup_of_the_kernel_takes_old_days_away() {
    let home = Home::new();
    let mut kernel = start(&home);
    on_for(&home, &["*"]);
    let mut worker = at_work(&home);
    work::ok(finish(&mut worker, "end", &used()));
    kernel.stop();
    let ledger = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    let again = "INSERT INTO flag_uses SELECT flag_id, model_id, day - ?1, 5 FROM flag_uses WHERE times = 2";
    for days in [28, 30, 400] {
        ledger.execute(again, [days]).unwrap();
    }
    let _kernel = start(&home);
    let days = "SELECT count(*) FROM flag_uses";
    let left: i64 = ledger.query_row(days, [], |row| row.get(0)).unwrap();
    assert_eq!(left, 2);
    assert_eq!(times(&home), [(json!("*"), json!(7))]);
}
