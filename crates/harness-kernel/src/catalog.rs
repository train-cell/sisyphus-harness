//! The method table as JSON, for `harness-kernel --methods` (decision 0002, "Method table"). A client compares its
//! own table with this output, so the two cannot drift apart. Only registered methods are listed.
//!
//! The output is one object: `methods` (one object per method, sorted by name, with the six fields `method`,
//! `principals`, `writes`, `command_id`, `params`, `result`), `notifications` (each with its `type`), and two
//! lists that say more than `result` can: `envelopes` (the contract-typed parts of an answer) and `untyped`
//! (the answers that have no contract type yet, with the reason).

use crate::table::{self, Answer, State, Who};
use serde_json::{Value, json};

/// The JSON of the method table. See the module documentation.
pub fn catalog() -> Value {
    let mut specs: Vec<&table::Spec> = table::METHODS
        .iter()
        .filter(|spec| spec.state == State::Registered)
        .collect();
    specs.sort_by_key(|spec| spec.name);
    let mut methods = Vec::new();
    let mut envelopes = Vec::new();
    let mut untyped = Vec::new();
    for spec in specs {
        let result = match spec.answer {
            Answer::Whole(name) => json!(name),
            _ => Value::Null,
        };
        methods.push(json!({
            "method": spec.name,
            "principals": principals(spec.who),
            "writes": spec.writes,
            "command_id": spec.command_id,
            "params": spec.params,
            "result": result,
        }));
        match spec.answer {
            Answer::Parts(parts) => envelopes.push(json!({
                "method": spec.name,
                "parts": parts
                    .iter()
                    .map(|part| json!({"path": part.path, "contract": part.contract, "optional": part.optional}))
                    .collect::<Vec<Value>>(),
            })),
            Answer::Untyped(reason) => untyped.push(json!({"method": spec.name, "reason": reason})),
            Answer::Unset | Answer::Whole(_) => {}
        }
    }
    let notifications: Vec<Value> = table::NOTIFICATIONS
        .iter()
        .map(|(method, kind)| json!({"method": method, "type": kind}))
        .collect();
    json!({
        "methods": methods,
        "notifications": notifications,
        "envelopes": envelopes,
        "untyped": untyped,
    })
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
