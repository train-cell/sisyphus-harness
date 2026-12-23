//! The method table as JSON, for `harness-kernel --methods` (decision 0002, "Method table"). A client compares its
//! own table with this output, so the two cannot drift apart. Only registered methods are listed.
//!
//! The output is one object with three lists:
//! - `methods`: one object per registered method, sorted by name, with `method`, `principals`, `writes`, `repeat`,
//!   `params` and `result`. `params` and `result` are type names: a contract type, a shape name from `shapes`, or
//!   `[T]` for a list. `params` is `null` only for a method that takes nothing. A `result` of `none` is a method that
//!   never answers; its `note` says why. `repeat` is `null` for a read, and otherwise one of `command_id`,
//!   `same_key` (with its `key`), or `not_safe` (with its `reason`).
//! - `shapes`: each object type that has no contract type, sorted by name, with its exact `members`. A member whose
//!   type starts with `?` may be absent.
//! - `notifications`: each notification with its `type`.

use crate::table::{self, Answer, NOTIFICATIONS, Params, Repeat, SHAPES, Spec, State, Who};
use serde_json::{Map, Value, json};

/// The JSON of the method table. See the module documentation.
pub fn catalog() -> Value {
    let mut specs: Vec<&Spec> = table::METHODS
        .iter()
        .filter(|spec| spec.state == State::Registered)
        .collect();
    specs.sort_by_key(|spec| spec.name);
    let methods: Vec<Value> = specs.into_iter().map(method).collect();

    let mut shapes: Vec<&table::Shape> = SHAPES.iter().collect();
    shapes.sort_by_key(|shape| shape.name);
    let shapes: Vec<Value> = shapes
        .into_iter()
        .map(|shape| {
            let members: Map<String, Value> = shape
                .fields
                .iter()
                .map(|(name, ty)| ((*name).to_owned(), json!(ty)))
                .collect();
            json!({"name": shape.name, "members": members})
        })
        .collect();

    let notifications: Vec<Value> = NOTIFICATIONS
        .iter()
        .map(|(method, kind)| json!({"method": method, "type": kind}))
        .collect();
    json!({
        "methods": methods,
        "shapes": shapes,
        "notifications": notifications,
    })
}

/// One registered method, with its parameter and answer types and its repeat rule.
fn method(spec: &Spec) -> Value {
    let params = match spec.params {
        Params::Shape(name) => json!(name),
        Params::Nothing | Params::Unset => Value::Null,
    };
    let (result, note) = match spec.answer {
        Answer::Shape(name) => (json!(name), None),
        Answer::Refused(reason) => (json!("none"), Some(reason)),
        Answer::Unset => (Value::Null, None),
    };
    let mut entry = json!({
        "method": spec.name,
        "principals": principals(spec.who),
        "writes": spec.writes,
        "repeat": Value::Null,
        "params": params,
        "result": result,
    });
    match spec.repeat {
        Repeat::Read => {}
        Repeat::CommandId => entry["repeat"] = json!("command_id"),
        Repeat::SameKey(key) => {
            entry["repeat"] = json!("same_key");
            entry["key"] = json!(key);
        }
        Repeat::NotSafe(reason) => {
            entry["repeat"] = json!("not_safe");
            entry["reason"] = json!(reason);
        }
    }
    if let Some(note) = note {
        entry["note"] = json!(note);
    }
    entry
}

/// The kinds of caller that may call a method, in the order of the protocol.
fn principals(who: &[Who]) -> Vec<&'static str> {
    [
        (Who::Anonymous, "anonymous"),
        (Who::Owner, "owner"),
        (Who::System, "system"),
        (Who::Worker, "worker"),
    ]
    .iter()
    .filter(|(kind, _)| who.contains(kind))
    .map(|(_, name)| *name)
    .collect()
}
