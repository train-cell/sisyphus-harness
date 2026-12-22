//! The validator (ADR 0001): one walk over the embedded schemas, stopping at the first error.
//!
//! The order of checks is the one of the decision record, so every language reports the same code and path.

use crate::error::{Code, ContractError};
use crate::rules::{SAFE_MAX, code_points, deep_equal, is_date_time, number_value};
use crate::schema::definitions;
use regex::Regex;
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
    Checker { table }.check(node, value, "", 0)
}

/// The JSON pointer step of a key: `~` and `/` are escaped (RFC 6901).
#[must_use]
pub fn escape(key: &str) -> String {
    key.replace('~', "~0").replace('/', "~1")
}

fn fail(code: Code, path: &str, message: &str) -> ContractError {
    ContractError::new(code, path, message)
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

fn enter(value: &Value, path: &str, depth: usize) -> Result<(), ContractError> {
    if matches!(value, Value::Array(_) | Value::Object(_)) && depth + 1 > MAX_DEPTH {
        return Err(fail(Code::SchemaDepth, path, "nested too deeply"));
    }
    Ok(())
}

/// Whole text matches the pattern. The schema text holds the inner pattern; the anchors are added here.
fn fullmatch(pattern: &str, text: &str) -> Result<bool, ContractError> {
    let compiled = Regex::new(&format!("^(?:{pattern})$"))
        .map_err(|_| internal("a schema pattern cannot be compiled"))?;
    Ok(compiled.is_match(text))
}

fn text_at<'a>(node: &'a Value, key: &str) -> Option<&'a str> {
    node.get(key).and_then(Value::as_str)
}

fn const_check(node: &Value, value: &Value, path: &str) -> Result<(), ContractError> {
    match node.get("const") {
        Some(fixed) if !deep_equal(fixed, value) => {
            Err(fail(Code::SchemaConst, path, "not the fixed value"))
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
        path: &str,
        depth: usize,
    ) -> Result<(), ContractError> {
        if let Some(reference) = text_at(node, "$ref") {
            return self.check(self.resolve(reference)?, value, path, depth);
        }
        if node.get("x-any") == Some(&Value::Bool(true)) {
            if text_at(node, "type") == Some("object") && !value.is_object() {
                return Err(fail(Code::SchemaType, path, "an object is expected"));
            }
            return free(value, path, depth);
        }
        if node.get("oneOf").is_some() {
            return self.union(node, value, path, depth);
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
            return Err(fail(Code::SchemaType, path, "null is not allowed here"));
        }
        let actual = kind_of(value);
        match (kind, value) {
            ("integer", Value::Number(number)) if integral(number) => {}
            ("integer", _) => {
                return Err(fail(Code::SchemaType, path, "a whole number is expected"));
            }
            ("number", Value::Number(_)) => {}
            ("number", _) => return Err(fail(Code::SchemaType, path, "a number is expected")),
            _ if actual != kind => {
                return Err(fail(Code::SchemaType, path, &format!("{kind} is expected")));
            }
            _ => {}
        }
        enter(value, path, depth)?;
        match value {
            Value::String(text) => self.string(node, value, text, path),
            Value::Number(number) => number_rules(node, kind, number, value, path),
            Value::Bool(_) => const_check(node, value, path),
            Value::Array(items) => self.array(node, items, path, depth),
            Value::Object(map) => self.record(node, map, path, depth),
            Value::Null => Ok(()),
        }
    }

    fn string(
        &self,
        node: &Value,
        value: &Value,
        text: &str,
        path: &str,
    ) -> Result<(), ContractError> {
        const_check(node, value, path)?;
        if let Some(options) = node.get("enum").and_then(Value::as_array)
            && !options.iter().any(|option| option.as_str() == Some(text))
        {
            let code = text_at(node, "x-error")
                .and_then(Code::from_x_error)
                .unwrap_or(Code::SchemaEnum);
            return Err(fail(code, path, "not one of the allowed values"));
        }
        let length = code_points(text);
        if node
            .get("minLength")
            .and_then(Value::as_u64)
            .is_some_and(|min| length < min as usize)
        {
            return Err(fail(Code::SchemaLength, path, "too short"));
        }
        if node
            .get("maxLength")
            .and_then(Value::as_u64)
            .is_some_and(|max| length > max as usize)
        {
            return Err(fail(Code::SchemaLength, path, "too long"));
        }
        if let Some(pattern) = text_at(node, "pattern")
            && !fullmatch(pattern, text)?
        {
            return Err(fail(
                Code::SchemaPattern,
                path,
                "does not match the pattern",
            ));
        }
        if text_at(node, "format") == Some("date-time") && !is_date_time(text) {
            return Err(fail(Code::SchemaFormat, path, "not a UTC date-time"));
        }
        Ok(())
    }

    fn array(
        &self,
        node: &Value,
        items: &[Value],
        path: &str,
        depth: usize,
    ) -> Result<(), ContractError> {
        if node
            .get("minItems")
            .and_then(Value::as_u64)
            .is_some_and(|min| items.len() < min as usize)
        {
            return Err(fail(Code::SchemaItems, path, "too few items"));
        }
        if node
            .get("maxItems")
            .and_then(Value::as_u64)
            .is_some_and(|max| items.len() > max as usize)
        {
            return Err(fail(Code::SchemaItems, path, "too many items"));
        }
        let item_node = node
            .get("items")
            .ok_or_else(|| internal("an array schema has no items"))?;
        for (index, item) in items.iter().enumerate() {
            self.check(item_node, item, &format!("{path}/{index}"), depth + 1)?;
        }
        if node.get("uniqueItems") == Some(&Value::Bool(true)) {
            for later in 1..items.len() {
                if (0..later).any(|earlier| deep_equal(&items[earlier], &items[later])) {
                    return Err(fail(
                        Code::SchemaUnique,
                        &format!("{path}/{later}"),
                        "the same item twice",
                    ));
                }
            }
        }
        Ok(())
    }

    fn record(
        &self,
        node: &Value,
        map: &Map<String, Value>,
        path: &str,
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
                let child = format!("{path}/{}", escape(key));
                if let Some(pattern) = pattern
                    && !fullmatch(pattern, key)?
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
                    path,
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
                &format!("{path}/{}", escape(unknown)),
                "unknown field",
            ));
        }
        for (name, child_node) in properties {
            if let Some(item) = map.get(name) {
                self.check(
                    child_node,
                    item,
                    &format!("{path}/{}", escape(name)),
                    depth + 1,
                )?;
            }
        }
        Ok(())
    }

    fn union(
        &self,
        node: &Value,
        value: &Value,
        path: &str,
        depth: usize,
    ) -> Result<(), ContractError> {
        let Value::Object(map) = value else {
            return Err(fail(Code::SchemaType, path, "an object is expected"));
        };
        enter(value, path, depth)?;
        let discriminator = text_at(node, "x-discriminator").unwrap_or_default();
        let Some(chosen) = map.get(discriminator) else {
            return Err(fail(
                Code::SchemaRequired,
                path,
                &format!("{discriminator} is missing"),
            ));
        };
        let where_ = format!("{path}/{}", escape(discriminator));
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
                return self.check(variant, value, path, depth);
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
    path: &str,
) -> Result<(), ContractError> {
    const_check(node, value, path)?;
    let number = number_value(number);
    if kind == "integer" && number.abs() > SAFE_MAX {
        return Err(fail(
            Code::SchemaRange,
            path,
            "outside the safe integer range",
        ));
    }
    if node
        .get("minimum")
        .and_then(Value::as_f64)
        .is_some_and(|min| number < min)
    {
        return Err(fail(Code::SchemaRange, path, "too small"));
    }
    if node
        .get("maximum")
        .and_then(Value::as_f64)
        .is_some_and(|max| number > max)
    {
        return Err(fail(Code::SchemaRange, path, "too large"));
    }
    if node
        .get("exclusiveMinimum")
        .and_then(Value::as_f64)
        .is_some_and(|min| number <= min)
    {
        return Err(fail(Code::SchemaRange, path, "too small"));
    }
    Ok(())
}

/// Any JSON. The only rule is the depth limit, applied in sorted key order.
fn free(value: &Value, path: &str, depth: usize) -> Result<(), ContractError> {
    enter(value, path, depth)?;
    match value {
        Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                free(item, &format!("{path}/{index}"), depth + 1)?;
            }
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for key in keys {
                if let Some(item) = map.get(key) {
                    free(item, &format!("{path}/{}", escape(key)), depth + 1)?;
                }
            }
        }
        _ => {}
    }
    Ok(())
}
