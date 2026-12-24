//! `harness-kernel --methods` prints the method table as JSON and exits 0, with no app home and no start. The
//! clients compare their own tables with this output, so it must list exactly the registered methods.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use harness_kernel::table::{METHODS, State};
use serde_json::Value;
use std::process::Command;

fn catalog() -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_harness-kernel"))
        .arg("--methods")
        .output()
        .expect("the kernel starts");
    assert_eq!(output.status.code(), Some(0), "exit 0: {:?}", output.status);
    assert!(output.stderr.is_empty(), "no message on stderr");
    serde_json::from_slice(&output.stdout).expect("the output is one JSON document")
}

#[test]
fn the_methods_are_the_registered_rows_sorted_by_name_with_the_six_fields() {
    let catalog = catalog();
    let methods = catalog["methods"].as_array().expect("a list of methods");
    let names: Vec<&str> = methods
        .iter()
        .map(|method| method["method"].as_str().expect("a name"))
        .collect();
    let mut sorted = names.clone();
    sorted.sort_unstable();
    assert_eq!(names, sorted, "sorted by name");
    let mut registered: Vec<&str> = METHODS
        .iter()
        .filter(|spec| spec.state == State::Registered)
        .map(|spec| spec.name)
        .collect();
    registered.sort_unstable();
    assert_eq!(
        names, registered,
        "exactly the registered methods, none that is missing"
    );
    // The six fields of every method. `key`, `reason` and `note` are given only where they say something.
    let required = [
        "method",
        "params",
        "principals",
        "repeat",
        "result",
        "writes",
    ];
    let optional = ["key", "reason", "note"];
    for method in methods {
        let keys: Vec<&str> = method
            .as_object()
            .expect("an object")
            .keys()
            .map(String::as_str)
            .collect();
        for field in required {
            assert!(keys.contains(&field), "{method}: {field}");
        }
        for key in keys {
            assert!(
                required.contains(&key) || optional.contains(&key),
                "{method}: {key}"
            );
        }
    }
}

#[test]
fn each_method_says_who_may_call_it_whether_it_writes_and_what_it_answers() {
    let catalog = catalog();
    let methods = catalog["methods"].as_array().expect("a list of methods");
    let submit = methods
        .iter()
        .find(|method| method["method"] == "run.submit")
        .expect("run.submit is listed");
    assert_eq!(submit["principals"], serde_json::json!(["owner", "system"]));
    assert_eq!(submit["writes"], Value::Bool(true));
    assert_eq!(submit["repeat"], serde_json::json!("command_id"));
    assert_eq!(submit["params"], serde_json::json!("RunSubmit"));
    assert_eq!(submit["result"], serde_json::json!("RunWithToken"));
    let get = methods
        .iter()
        .find(|method| method["method"] == "run.get")
        .expect("run.get is listed");
    assert_eq!(
        get["principals"],
        serde_json::json!(["owner", "system", "worker"])
    );
    assert_eq!(get["result"], serde_json::json!("Run"));
    assert_eq!(get["repeat"], Value::Null, "a read has no repeat rule");
    let cancel = methods
        .iter()
        .find(|method| method["method"] == "run.cancel")
        .expect("run.cancel is listed");
    assert_eq!(cancel["params"], serde_json::json!("CancelRequest"));
}

#[test]
fn the_params_are_null_only_for_a_method_that_takes_nothing_and_every_type_is_named() {
    let catalog = catalog();
    let methods = catalog["methods"].as_array().expect("a list of methods");
    let takes_nothing: Vec<&str> = methods
        .iter()
        .filter(|method| method["params"].is_null())
        .map(|method| method["method"].as_str().expect("a name"))
        .collect();
    assert_eq!(
        takes_nothing,
        vec![
            "ability.exam_plan",
            "ability.hardware",
            "guards.killswitch_status",
            "kernel.away_mode_status",
            "kernel.health",
            "kernel.ping",
            "kernel.resource_status",
            "kernel.shutdown",
            "kernel.version",
            "ledger.prune_expired",
            "route.outcomes",
            "trust.approval_list",
            "trust.device_list",
        ]
    );
    for method in methods {
        assert!(
            method["result"].is_string(),
            "{}: a result is named, never null",
            method["method"]
        );
    }
    let shapes = catalog["shapes"].as_array().expect("the shapes");
    let names: Vec<&str> = shapes
        .iter()
        .map(|shape| shape["name"].as_str().expect("a name"))
        .collect();
    let events = shapes
        .iter()
        .find(|shape| shape["name"] == "EventsReply")
        .expect("the events answer is a shape");
    assert_eq!(events["members"]["events"], serde_json::json!("[RunEvent]"));
    assert_eq!(events["members"]["reset"], serde_json::json!("?ResetReply"));
    let run = methods
        .iter()
        .find(|method| method["method"] == "run.events")
        .expect("run.events is listed");
    assert_eq!(run["result"], serde_json::json!("EventsReply"));
    assert!(names.contains(&"ResetReply"));
}

#[test]
fn a_method_that_never_answers_says_so_and_a_write_names_its_repeat_rule() {
    let catalog = catalog();
    let methods = catalog["methods"].as_array().expect("a list of methods");
    let promote = methods
        .iter()
        .find(|method| method["method"] == "store.approve_and_promote")
        .expect("store.approve_and_promote is listed");
    assert_eq!(promote["result"], serde_json::json!("none"));
    assert!(!promote["note"].as_str().unwrap_or_default().is_empty());
    for method in methods {
        let repeat = &method["repeat"];
        if method["writes"] == Value::Bool(true) {
            assert!(
                ["command_id", "same_key", "not_safe"]
                    .contains(&repeat.as_str().unwrap_or_default()),
                "{}: a write names its repeat rule",
                method["method"]
            );
        } else {
            assert!(
                repeat.is_null(),
                "{}: a read has no repeat rule",
                method["method"]
            );
        }
        if repeat == "same_key" {
            assert!(method["key"].as_array().is_some_and(|key| !key.is_empty()));
        }
        if repeat == "not_safe" {
            assert!(!method["reason"].as_str().unwrap_or_default().is_empty());
        }
    }
}

#[test]
fn the_notifications_are_listed_with_their_type() {
    let catalog = catalog();
    let notifications = catalog["notifications"]
        .as_array()
        .expect("the notifications");
    let event = notifications
        .iter()
        .find(|entry| entry["method"] == "run.event")
        .expect("run.event is listed");
    assert_eq!(event["type"], serde_json::json!("RunEvent"));
    for name in ["run.reset", "kernel.keepalive"] {
        assert!(
            notifications.iter().any(|entry| entry["method"] == name),
            "{name} is listed"
        );
    }
}

#[test]
fn a_closed_pipe_ends_the_methods_listing_quietly_with_exit_zero() {
    // The reader of the pipe is gone before the kernel writes: `harness-kernel --methods | head -1` does this.
    let (reader, writer) = std::io::pipe().expect("a pipe");
    drop(reader);
    let output = Command::new(env!("CARGO_BIN_EXE_harness-kernel"))
        .arg("--methods")
        .stdout(writer)
        .output()
        .expect("the kernel starts");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        !stderr.contains("panicked"),
        "no panic on a closed pipe: {stderr}"
    );
    assert_eq!(
        output.status.code(),
        Some(0),
        "exit 0 on a closed pipe: {stderr}"
    );
}

#[test]
fn the_catalog_names_every_kind_of_caller_that_the_table_allows() {
    use harness_kernel::table::{METHODS, Who};
    let catalog = catalog();
    for row in catalog["methods"].as_array().expect("a list of methods") {
        let spec = METHODS
            .iter()
            .find(|spec| row["method"] == spec.name)
            .expect("a method of the table");
        let expected: Vec<&str> = Who::ALL
            .into_iter()
            .filter(|kind| spec.who.contains(kind))
            .map(Who::name)
            .collect();
        assert_eq!(expected.len(), spec.who.len(), "{}", spec.name);
        assert_eq!(
            row["principals"],
            serde_json::json!(expected),
            "{}",
            spec.name
        );
    }
}
