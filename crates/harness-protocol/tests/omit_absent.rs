//! Answers leave out the optional members that are null (decision 0002, "Answers"). A member that the schema
//! allows to be null, or that is required, stays: a contract echoes `base_revision: null` as it was written.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use harness_protocol::{omit_absent, validate};
use serde_json::{Value, json};

const RUN_WITH_RECEIPT: &str =
    include_str!("../../../schemas/examples/run/good/run-succeeded-with-receipt.json");

fn run_example() -> Value {
    serde_json::from_str::<Value>(RUN_WITH_RECEIPT).expect("the example is JSON")["value"].clone()
}

#[test]
fn an_optional_member_that_is_null_is_left_out_and_the_rest_validates() {
    let mut run = run_example();
    run["parent_run_id"] = Value::Null;
    run["project_id"] = Value::Null;
    run["base_revision"] = Value::Null;
    run["deadline_utc"] = Value::Null;
    run["receipt"] = Value::Null;
    assert!(
        validate("Run", &run).is_err(),
        "a null where the schema allows none is refused"
    );
    let pruned = omit_absent("Run", &run).expect("the type exists");
    for key in [
        "parent_run_id",
        "project_id",
        "base_revision",
        "deadline_utc",
        "receipt",
    ] {
        assert!(pruned.get(key).is_none(), "{key} is left out: {pruned}");
    }
    validate("Run", &pruned).expect("the pruned run is a valid Run");
}

#[test]
fn a_member_that_the_schema_allows_to_be_null_stays_null() {
    let mut run = run_example();
    run["contract"]["base_revision"] = Value::Null;
    let pruned = omit_absent("Run", &run).expect("the type exists");
    assert_eq!(
        pruned["contract"]["base_revision"],
        Value::Null,
        "required and nullable: kept"
    );
    validate("Run", &pruned).expect("the pruned run is a valid Run");
}

#[test]
fn a_required_member_that_is_null_is_kept_so_that_validation_refuses_it() {
    let mut run = run_example();
    run["run_id"] = Value::Null;
    let pruned = omit_absent("Run", &run).expect("the type exists");
    assert_eq!(pruned["run_id"], Value::Null);
    assert!(validate("Run", &pruned).is_err());
}

#[test]
fn filled_optional_members_are_kept_unchanged() {
    let run = run_example();
    assert!(run["receipt"].is_object(), "the example has a receipt");
    assert_eq!(omit_absent("Run", &run).expect("the type exists"), run);
}

#[test]
fn a_receipt_inside_a_stored_run_loses_its_null_optional_members_too() {
    let mut run = run_example();
    run["receipt"]["state_reason"] = Value::Null;
    let pruned = omit_absent("Run", &run).expect("the type exists");
    assert!(pruned["receipt"].get("state_reason").is_none());
    assert_eq!(
        pruned["receipt"]["base_revision"],
        run["receipt"]["base_revision"]
    );
    validate("Run", &pruned).expect("the pruned run is a valid Run");
}

#[test]
fn an_unknown_member_that_is_null_is_kept_so_that_validation_names_it() {
    let mut run = run_example();
    run["surprise"] = json!(null);
    let pruned = omit_absent("Run", &run).expect("the type exists");
    assert_eq!(pruned["surprise"], Value::Null);
    assert!(validate("Run", &pruned).is_err());
}

#[test]
fn an_unknown_type_name_is_an_error() {
    assert!(omit_absent("NoSuchType", &json!({})).is_err());
}
