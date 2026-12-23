//! The pruning of `omit_absent` (decision 0002, "Contracts"): the optional members that are null are left out of a value,
//! by the type that the schema names. The validator is in `validate.rs`; this module follows the same nodes.

use crate::error::{Code, ContractError};
use crate::pointer::Place;
use crate::schema::definitions;
use crate::validate::{Checker, text_at};
use serde_json::{Map, Value};

/// The value with the optional members that are null left out. A member is optional when the schema does not
/// require it, and it is left out only when the schema does not allow null for it. A required member, a member
/// that allows null, and a member that the schema does not know are kept: the validator reports the last two.
/// Nothing else changes, and the value is not checked here (see [`validate`]).
pub fn omit_absent(name: &str, value: &Value) -> Result<Value, ContractError> {
    let table = definitions()?;
    let node = table.get(name).ok_or_else(|| {
        ContractError::new(Code::UnknownType, "", format!("there is no type {name}"))
    })?;
    Ok(Checker { table }.prune(node, value))
}

impl Checker<'_> {
    /// The pruning of `omit_absent`, following the same nodes as `check`.
    pub(crate) fn prune(&self, node: &Value, value: &Value) -> Value {
        if let Some(reference) = text_at(node, "$ref") {
            return match self.resolve(reference) {
                Ok(target) => self.prune(target, value),
                Err(_) => value.clone(),
            };
        }
        if let Some(branches) = node.get("oneOf").and_then(Value::as_array) {
            for branch in branches {
                let pruned = self.prune(branch, value);
                if self.check(branch, &pruned, &Place::root(), 0).is_ok() {
                    return pruned;
                }
            }
            return value.clone();
        }
        match value {
            Value::Object(map) => {
                let properties = node.get("properties").and_then(Value::as_object);
                let required: Vec<&str> = node
                    .get("required")
                    .and_then(Value::as_array)
                    .map(|list| list.iter().filter_map(Value::as_str).collect())
                    .unwrap_or_default();
                let mut kept = Map::new();
                for (key, item) in map {
                    let child = match properties {
                        Some(known) => known.get(key),
                        None => node.get("additionalProperties"),
                    };
                    if item.is_null() {
                        let optional = !required.contains(&key.as_str());
                        if let Some(child) = child
                            && optional
                            && !self.allows_null(child)
                        {
                            continue;
                        }
                        kept.insert(key.clone(), Value::Null);
                    } else {
                        let pruned = match child {
                            Some(child) => self.prune(child, item),
                            None => item.clone(),
                        };
                        kept.insert(key.clone(), pruned);
                    }
                }
                Value::Object(kept)
            }
            Value::Array(items) => match node.get("items") {
                Some(item_node) => Value::Array(
                    items
                        .iter()
                        .map(|item| self.prune(item_node, item))
                        .collect(),
                ),
                None => value.clone(),
            },
            _ => value.clone(),
        }
    }

    /// True when the schema of `node` accepts null: a nullable type, a free value, or a branch of a union that does.
    fn allows_null(&self, node: &Value) -> bool {
        if let Some(reference) = text_at(node, "$ref") {
            return self
                .resolve(reference)
                .is_ok_and(|target| self.allows_null(target));
        }
        if node.get("x-any") == Some(&Value::Bool(true)) {
            return true;
        }
        if let Some(branches) = node.get("oneOf").and_then(Value::as_array) {
            return branches.iter().any(|branch| self.allows_null(branch));
        }
        match node.get("type") {
            Some(Value::String(kind)) => kind == "null",
            Some(Value::Array(options)) => options.iter().any(|kind| kind.as_str() == Some("null")),
            _ => false,
        }
    }
}
