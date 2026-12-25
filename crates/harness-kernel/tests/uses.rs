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

#[test]
fn what_a_run_used_is_told_and_counted_once() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut owner = home.owner();
    for (at, model) in ["*", "a small model:7b", "another"].iter().enumerate() {
        work::ok(owner.call(
            "flags.set",
            json!({"command_id": format!("on-{at}"), "flag_id": "tools.deferral", "model_id": model,
                "value": {"kind": "switch", "value": true}, "default_value": {"kind": "switch", "value": false},
                "proven_benefit": false}),
        ));
    }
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
    let secret = ["sk", "test", "Zx81QvLm2Rk09pTqWe"].join("-");
    let wish = json!({"name": "example", "value": secret});
    work::ok(home.owner().call("trust.secret_set", wish));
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
        // A key of the owner. An ID may have all of its letters.
        ("/parts/0/part_id", json!(secret)),
    ];
    for (at, (place, value)) in wrong.into_iter().enumerate() {
        let mut said = used();
        *said.pointer_mut(place).unwrap() = value;
        let answer = finish(&mut worker, &format!("wrong-{at}"), &said);
        assert!(answer.get("error").is_some(), "{place}: {answer}");
        assert!(
            !answer.to_string().contains("έγραψε") && !answer.to_string().contains("Zx81Qv"),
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
