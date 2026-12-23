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
    for method in methods {
        let keys: Vec<&str> = method
            .as_object()
            .expect("an object")
            .keys()
            .map(String::as_str)
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect();
        assert_eq!(
            keys,
            vec![
                "command_id",
                "method",
                "params",
                "principals",
                "result",
                "writes"
            ],
            "{method}"
        );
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
    assert_eq!(submit["command_id"], Value::Bool(true));
    assert_eq!(
        submit["params"],
        Value::Null,
        "an envelope has no one parameter type"
    );
    assert_eq!(
        submit["result"],
        Value::Null,
        "an envelope has no one result type"
    );
    let get = methods
        .iter()
        .find(|method| method["method"] == "run.get")
        .expect("run.get is listed");
    assert_eq!(
        get["principals"],
        serde_json::json!(["owner", "system", "worker"])
    );
    assert_eq!(get["result"], serde_json::json!("Run"));
    let cancel = methods
        .iter()
        .find(|method| method["method"] == "run.cancel")
        .expect("run.cancel is listed");
    assert_eq!(cancel["params"], serde_json::json!("CancelRequest"));
}

#[test]
fn the_envelopes_and_the_untyped_answers_are_listed_with_their_parts_and_reasons() {
    let catalog = catalog();
    let envelopes = catalog["envelopes"].as_array().expect("the envelopes");
    let events = envelopes
        .iter()
        .find(|entry| entry["method"] == "run.events")
        .expect("run.events is an envelope");
    let paths: Vec<&str> = events["parts"]
        .as_array()
        .expect("its parts")
        .iter()
        .map(|part| part["path"].as_str().expect("a path"))
        .collect();
    assert_eq!(paths, vec!["events/*", "reset/snapshot"]);
    let untyped = catalog["untyped"].as_array().expect("the untyped answers");
    assert!(!untyped.is_empty());
    for entry in untyped {
        assert!(
            !entry["reason"].as_str().unwrap_or_default().is_empty(),
            "{entry}: a reason"
        );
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
