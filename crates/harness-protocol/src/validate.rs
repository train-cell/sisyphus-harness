//! The validator (ADR 0001): one walk over the embedded schemas, stopping at the first error.
//!
//! The order of checks is the one of the decision record, so every language reports the same code and path.

use crate::error::{Code, ContractError};
use crate::pointer::Place;
use crate::rules::{SAFE_MAX, code_points, deep_equal, first_repeated, is_date_time, number_value};
use crate::schema::{definitions, matches};
use serde_json::{Map, Number, Value};
use std::collections::BTreeMap;

/// The deepest nesting of arrays and objects that a value may have.
pub const MAX_DEPTH: usize = 64;

/// `Ok` when the value is valid. Otherwise the first error, with its code and JSON pointer.
pub fn validate(name: &str, value: &Value) -> Result<(), ContractError> {
    let table = definitions()?;
    let node = table.get(name).ok_or_else(|| {
        ContractError::new(Code::UnknownType, "", format!("there is no type {name}"))
    })?;
    Checker { table }.check(node, value, &Place::root(), 0)
}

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

fn fail(code: Code, at: &Place, message: &str) -> ContractError {
    ContractError::new(code, at.pointer(), message)
}

fn internal(message: &str) -> ContractError {
    ContractError::new(Code::SchemaType, "", message)
}

fn kind_of(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn integral(number: &Number) -> bool {
    number.is_i64() || number.is_u64() || number_value(number).fract() == 0.0
}

fn enter(value: &Value, at: &Place, depth: usize) -> Result<(), ContractError> {
    if matches!(value, Value::Array(_) | Value::Object(_)) && depth + 1 > MAX_DEPTH {
        return Err(fail(Code::SchemaDepth, at, "nested too deeply"));
    }
    Ok(())
}

fn text_at<'a>(node: &'a Value, key: &str) -> Option<&'a str> {
    node.get(key).and_then(Value::as_str)
}

fn count_at(node: &Value, key: &str) -> Option<usize> {
    node.get(key)
        .and_then(Value::as_u64)
        .map(|count| count as usize)
}

fn number_at(node: &Value, key: &str) -> Option<f64> {
    node.get(key).and_then(Value::as_f64)
}

fn const_check(node: &Value, value: &Value, at: &Place) -> Result<(), ContractError> {
    match node.get("const") {
        Some(fixed) if !deep_equal(fixed, value) => {
            Err(fail(Code::SchemaConst, at, "not the fixed value"))
        }
        _ => Ok(()),
    }
}

struct Checker<'a> {
    table: &'a BTreeMap<String, Value>,
}

impl<'a> Checker<'a> {
    fn resolve(&self, reference: &str) -> Result<&'a Value, ContractError> {
        let name = reference.rsplit('/').next().unwrap_or_default();
        self.table.get(name).ok_or_else(|| {
            ContractError::new(Code::UnknownType, "", format!("there is no type {name}"))
        })
    }

    fn check(
        &self,
        node: &Value,
        value: &Value,
        at: &Place,
        depth: usize,
    ) -> Result<(), ContractError> {
        if let Some(reference) = text_at(node, "$ref") {
            return self.check(self.resolve(reference)?, value, at, depth);
        }
        if node.get("x-any") == Some(&Value::Bool(true)) {
            if text_at(node, "type") == Some("object") && !value.is_object() {
                return Err(fail(Code::SchemaType, at, "an object is expected"));
            }
            return free(value, at, depth);
        }
        if node.get("oneOf").is_some() {
            return self.union(node, value, at, depth);
        }
        let (kind, nullable) = match node.get("type") {
            Some(Value::String(kind)) => (kind.as_str(), false),
            Some(Value::Array(options)) => {
                let kind = options
                    .iter()
                    .filter_map(Value::as_str)
                    .find(|name| *name != "null");
                (kind.unwrap_or_default(), true)
            }
            _ => return Err(internal("a schema node has no type")),
        };
        if value.is_null() {
            if nullable {
                return Ok(());
            }
            return Err(fail(Code::SchemaType, at, "null is not allowed here"));
        }
        let actual = kind_of(value);
        match (kind, value) {
            ("integer", Value::Number(number)) if integral(number) => {}
            ("integer", _) => {
                return Err(fail(Code::SchemaType, at, "a whole number is expected"));
            }
            ("number", Value::Number(_)) => {}
            ("number", _) => return Err(fail(Code::SchemaType, at, "a number is expected")),
            _ if actual != kind => {
                return Err(fail(Code::SchemaType, at, &format!("{kind} is expected")));
            }
            _ => {}
        }
        enter(value, at, depth)?;
        match value {
            Value::String(text) => self.string(node, value, text, at),
            Value::Number(number) => number_rules(node, kind, number, value, at),
            Value::Bool(_) => const_check(node, value, at),
            Value::Array(items) => self.array(node, items, at, depth),
            Value::Object(map) => self.record(node, map, at, depth),
            Value::Null => Ok(()),
        }
    }

    fn string(
        &self,
        node: &Value,
        value: &Value,
        text: &str,
        at: &Place,
    ) -> Result<(), ContractError> {
        const_check(node, value, at)?;
        if let Some(options) = node.get("enum").and_then(Value::as_array)
            && !options.iter().any(|option| option.as_str() == Some(text))
        {
            let code = text_at(node, "x-error")
                .and_then(Code::from_x_error)
                .unwrap_or(Code::SchemaEnum);
            return Err(fail(code, at, "not one of the allowed values"));
        }
        let length = code_points(text);
        if count_at(node, "minLength").is_some_and(|min| length < min) {
            return Err(fail(Code::SchemaLength, at, "too short"));
        }
        if count_at(node, "maxLength").is_some_and(|max| length > max) {
            return Err(fail(Code::SchemaLength, at, "too long"));
        }
        if let Some(pattern) = text_at(node, "pattern")
            && !matches(pattern, text)?
        {
            return Err(fail(Code::SchemaPattern, at, "does not match the pattern"));
        }
        if text_at(node, "format") == Some("date-time") && !is_date_time(text) {
            return Err(fail(Code::SchemaFormat, at, "not a UTC date-time"));
        }
        Ok(())
    }

    fn array(
        &self,
        node: &Value,
        items: &[Value],
        at: &Place,
        depth: usize,
    ) -> Result<(), ContractError> {
        if count_at(node, "minItems").is_some_and(|min| items.len() < min) {
            return Err(fail(Code::SchemaItems, at, "too few items"));
        }
        if count_at(node, "maxItems").is_some_and(|max| items.len() > max) {
            return Err(fail(Code::SchemaItems, at, "too many items"));
        }
        let item_node = node
            .get("items")
            .ok_or_else(|| internal("an array schema has no items"))?;
        for (index, item) in items.iter().enumerate() {
            self.check(item_node, item, &at.index(index), depth + 1)?;
        }
        if node.get("uniqueItems") == Some(&Value::Bool(true))
            && let Some(later) = first_repeated(items)
        {
            return Err(fail(
                Code::SchemaUnique,
                &at.index(later),
                "the same item twice",
            ));
        }
        Ok(())
    }

    /// The pruning of `omit_absent`, following the same nodes as `check`.
    fn prune(&self, node: &Value, value: &Value) -> Value {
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

    fn record(
        &self,
        node: &Value,
        map: &Map<String, Value>,
        at: &Place,
        depth: usize,
    ) -> Result<(), ContractError> {
        let mut keys: Vec<&String> = map.keys().collect();
        keys.sort();
        let Some(properties) = node.get("properties").and_then(Value::as_object) else {
            let pattern = text_at(node, "x-key-pattern");
            let value_node = node
                .get("additionalProperties")
                .ok_or_else(|| internal("a map schema has no value schema"))?;
            for key in keys {
                let child = at.key(key);
                if let Some(pattern) = pattern
                    && !matches(pattern, key)?
                {
                    return Err(fail(Code::SchemaPattern, &child, "the key does not match"));
                }
                if let Some(item) = map.get(key) {
                    self.check(value_node, item, &child, depth + 1)?;
                }
            }
            return Ok(());
        };
        let required = node
            .get("required")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for name in required.iter().filter_map(Value::as_str) {
            if !map.contains_key(name) {
                return Err(fail(
                    Code::SchemaRequired,
                    at,
                    &format!("{name} is missing"),
                ));
            }
        }
        if let Some(unknown) = keys
            .iter()
            .find(|key| !properties.contains_key(key.as_str()))
        {
            return Err(fail(
                Code::SchemaUnknownField,
                &at.key(unknown),
                "unknown field",
            ));
        }
        for (name, child_node) in properties {
            if let Some(item) = map.get(name) {
                self.check(child_node, item, &at.key(name), depth + 1)?;
            }
        }
        Ok(())
    }

    fn union(
        &self,
        node: &Value,
        value: &Value,
        at: &Place,
        depth: usize,
    ) -> Result<(), ContractError> {
        let Value::Object(map) = value else {
            return Err(fail(Code::SchemaType, at, "an object is expected"));
        };
        enter(value, at, depth)?;
        let discriminator = text_at(node, "x-discriminator").unwrap_or_default();
        let Some(chosen) = map.get(discriminator) else {
            return Err(fail(
                Code::SchemaRequired,
                at,
                &format!("{discriminator} is missing"),
            ));
        };
        let where_ = at.key(discriminator);
        let Some(chosen) = chosen.as_str() else {
            return Err(fail(Code::SchemaType, &where_, "a text is expected"));
        };
        for reference in node
            .get("oneOf")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let variant = self.resolve(text_at(reference, "$ref").unwrap_or_default())?;
            let fixed = variant
                .get("properties")
                .and_then(|props| props.get(discriminator));
            if fixed.and_then(|field| text_at(field, "const")) == Some(chosen) {
                return self.check(variant, value, at, depth);
            }
        }
        Err(fail(Code::SchemaVariant, &where_, "not a known kind"))
    }
}

fn number_rules(
    node: &Value,
    kind: &str,
    number: &Number,
    value: &Value,
    at: &Place,
) -> Result<(), ContractError> {
    const_check(node, value, at)?;
    let number = number_value(number);
    if kind == "integer" && number.abs() > SAFE_MAX {
        return Err(fail(
            Code::SchemaRange,
            at,
            "outside the safe integer range",
        ));
    }
    if number_at(node, "minimum").is_some_and(|min| number < min) {
        return Err(fail(Code::SchemaRange, at, "too small"));
    }
    if number_at(node, "maximum").is_some_and(|max| number > max) {
        return Err(fail(Code::SchemaRange, at, "too large"));
    }
    if number_at(node, "exclusiveMinimum").is_some_and(|min| number <= min) {
        return Err(fail(Code::SchemaRange, at, "too small"));
    }
    Ok(())
}

/// Any JSON. The only rule is the depth limit, applied in sorted key order.
fn free(value: &Value, at: &Place, depth: usize) -> Result<(), ContractError> {
    enter(value, at, depth)?;
    match value {
        Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                free(item, &at.index(index), depth + 1)?;
            }
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for key in keys {
                if let Some(item) = map.get(key) {
                    free(item, &at.key(key), depth + 1)?;
                }
            }
        }
        _ => {}
    }
    Ok(())
}
