//! The shape of what the kernel sends (decision 0002, "Answers"). Before an answer or a notification leaves, the
//! optional members that are null are left out, as the schemas say they are absent. In builds with debug
//! assertions the result is also checked against the contract type that the method table names; a mismatch is
//! `ERR_INTERNAL` with the method and the path of the member, so that a wrong answer never reaches a client
//! unnoticed in a test.

use crate::errors::KernelError;
use crate::table::{self, Answer, Part};
use harness_protocol::{omit_absent, validate};
use serde_json::Value;

/// Shapes the answer of `method` by its row in the table.
pub fn answer(method: &str, value: Value) -> Result<Value, KernelError> {
    match table::find(method).map(|spec| spec.answer) {
        Some(Answer::Whole(contract)) => whole(method, contract, value),
        Some(Answer::Parts(parts)) => with_parts(method, parts, value),
        _ => Ok(value),
    }
}

/// Shapes the parameters of a notification whose whole value is one contract type (`run.event`).
pub fn notification(method: &str, contract: &str, value: Value) -> Result<Value, KernelError> {
    whole(method, contract, value)
}

/// Shapes the contract-typed members of `value` that `parts` name. Every other member is left as it is.
pub fn with_parts(method: &str, parts: &[Part], mut value: Value) -> Result<Value, KernelError> {
    for part in parts {
        let segments: Vec<&str> = part.path.split('/').collect();
        shape_at(method, part, &segments, &mut value, "")?;
    }
    Ok(value)
}

fn whole(method: &str, contract: &str, value: Value) -> Result<Value, KernelError> {
    let pruned = omit_absent(contract, &value).map_err(|error| {
        KernelError::new(
            -32603,
            "ERR_INTERNAL",
            format!(
                "{method}: {contract} is not a contract type: {}",
                error.message
            ),
        )
    })?;
    check(method, contract, "", &pruned)?;
    Ok(pruned)
}

fn shape_at(
    method: &str,
    part: &Part,
    segments: &[&str],
    node: &mut Value,
    at: &str,
) -> Result<(), KernelError> {
    let Some((first, rest)) = segments.split_first() else {
        if node.is_null() && part.optional {
            return Ok(());
        }
        let pruned = omit_absent(part.contract, node).map_err(|error| {
            KernelError::new(
                -32603,
                "ERR_INTERNAL",
                format!(
                    "{method}: {} is not a contract type: {}",
                    part.contract, error.message
                ),
            )
        })?;
        *node = pruned;
        return check(method, part.contract, at, node);
    };
    if *first == "*" {
        if let Value::Array(items) = node {
            for (index, item) in items.iter_mut().enumerate() {
                shape_at(method, part, rest, item, &format!("{at}/{index}"))?;
            }
        }
        return Ok(());
    }
    match node.get_mut(*first) {
        Some(child) => shape_at(method, part, rest, child, &format!("{at}/{first}")),
        None if part.optional => Ok(()),
        None => Err(mismatch(
            method,
            &format!("{at}/{first}"),
            &format!("the member {} is missing", part.contract),
        )),
    }
}

/// In builds with debug assertions, the value is validated against `contract`; release builds only shape it.
fn check(method: &str, contract: &str, at: &str, value: &Value) -> Result<(), KernelError> {
    if !cfg!(debug_assertions) {
        return Ok(());
    }
    validate(contract, value).map_err(|error| {
        mismatch(
            method,
            &format!("{at}{}", error.path),
            &format!("does not fit {contract}: {}", error.message),
        )
    })
}

fn mismatch(method: &str, path: &str, message: &str) -> KernelError {
    let at = if path.is_empty() { "/" } else { path };
    KernelError::new(-32603, "ERR_INTERNAL", format!("{method}: {at} {message}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const RUN_WITH_RECEIPT: &str =
        include_str!("../../../schemas/examples/run/good/run-succeeded-with-receipt.json");

    fn run_example() -> Value {
        serde_json::from_str::<Value>(RUN_WITH_RECEIPT).expect("the example is JSON")["value"]
            .clone()
    }

    /// Every null that is left in the value, as a JSON pointer.
    fn nulls_in(value: &Value, at: &str, found: &mut Vec<String>) {
        match value {
            Value::Null => found.push(at.to_owned()),
            Value::Object(map) => {
                for (key, item) in map {
                    nulls_in(item, &format!("{at}/{key}"), found);
                }
            }
            Value::Array(items) => {
                for (index, item) in items.iter().enumerate() {
                    nulls_in(item, &format!("{at}/{index}"), found);
                }
            }
            _ => {}
        }
    }

    #[test]
    fn a_run_with_every_optional_member_empty_leaves_them_out_and_keeps_the_required_null() {
        let mut run = run_example();
        for key in [
            "parent_run_id",
            "project_id",
            "base_revision",
            "deadline_utc",
            "receipt",
        ] {
            run[key] = Value::Null;
        }
        run["contract"]["base_revision"] = Value::Null;
        let answer = answer("run.get", run).expect("the answer is shaped");
        let mut found = Vec::new();
        nulls_in(&answer, "", &mut found);
        assert_eq!(
            found,
            vec!["/contract/base_revision".to_owned()],
            "only the required null stays"
        );
    }

    #[test]
    fn a_run_with_every_optional_member_filled_keeps_them_all() {
        let run = run_example();
        assert!(run["receipt"].is_object() && run["deadline_utc"].is_string());
        let answer = answer("run.get", run.clone()).expect("the answer is shaped");
        assert_eq!(answer, run);
    }

    #[test]
    fn a_submit_answer_shapes_the_run_inside_its_envelope() {
        let mut run = run_example();
        run["parent_run_id"] = Value::Null;
        let answer = answer(
            "run.submit",
            json!({"run": run, "run_token": "token-not-checked"}),
        )
        .expect("the answer is shaped");
        assert!(answer["run"].get("parent_run_id").is_none());
        assert_eq!(answer["run_token"], json!("token-not-checked"));
    }

    #[test]
    fn a_member_that_does_not_fit_its_contract_is_internal_with_the_method_and_the_path() {
        let mut run = run_example();
        run["run_id"] = json!(7);
        let refused = answer("run.get", run).expect_err("the wrong answer is refused");
        assert_eq!(refused.code, "ERR_INTERNAL");
        let message = refused.to_string();
        assert!(message.contains("run.get"), "names the method: {message}");
        assert!(message.contains("/run_id"), "names the path: {message}");
    }

    #[test]
    fn a_part_that_is_missing_from_an_envelope_is_refused() {
        let refused = answer("run.cancel", json!({})).expect_err("the run is missing");
        assert_eq!(refused.code, "ERR_INTERNAL");
        assert!(refused.to_string().contains("/run"));
    }

    #[test]
    fn a_nullable_part_may_be_null_and_an_untyped_answer_is_left_alone() {
        let receipt = answer("run.receipt", json!({"run_id": "run-x", "receipt": null}))
            .expect("the null receipt is allowed");
        assert_eq!(receipt, json!({"run_id": "run-x", "receipt": null}));
        let pong = answer("kernel.ping", json!({"pong": true})).expect("untyped is not checked");
        assert_eq!(pong, json!({"pong": true}));
    }

    #[test]
    fn an_event_with_every_optional_member_empty_or_filled_is_shaped_both_ways() {
        let base = json!({
            "schema_version": "1.0.0", "run_id": "run-x", "session_id": "sess-7", "run_seq": 2,
            "ts_utc": "2026-12-23T01:02:03.000Z", "event_type": "status", "payload": {}
        });
        let mut empty = base.clone();
        empty["command_id"] = Value::Null;
        empty["correlation_id"] = Value::Null;
        empty["handle"] = Value::Null;
        let shaped = notification("run.event", "RunEvent", empty).expect("valid when empty");
        for key in ["command_id", "correlation_id", "handle"] {
            assert!(shaped.get(key).is_none(), "{key} left out: {shaped}");
        }
        let mut filled = base;
        filled["command_id"] = json!("cmd-7");
        filled["correlation_id"] = json!("corr-7");
        filled["handle"] = json!(
            run_example()["receipt"]["evidence"]
                .get(0)
                .cloned()
                .unwrap_or_else(|| json!("evidence-1"))
        );
        let kept =
            notification("run.event", "RunEvent", filled.clone()).expect("valid when filled");
        assert_eq!(kept, filled, "filled members are kept");
    }

    #[test]
    fn a_notification_is_shaped_by_its_contract() {
        let event = json!({
            "schema_version": "1.0.0", "run_id": "run-x", "session_id": "sess-7", "run_seq": 1,
            "ts_utc": "2026-12-23T01:02:03.000Z", "event_type": "status", "payload": {}, "handle": null
        });
        let shaped = notification("run.event", "RunEvent", event).expect("a valid event");
        assert!(shaped.get("handle").is_none());
        let broken = json!({"run_id": "run-x"});
        assert!(notification("run.event", "RunEvent", broken).is_err());
    }
}
