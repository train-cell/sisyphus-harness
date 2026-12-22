//! The embedded schemas, read once. Every `$defs` entry of every file is one named node.

use crate::contracts_generated::SCHEMA_FILES;
use crate::decode::parse_schema_text;
use crate::error::{Code, ContractError};
use regex::Regex;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;

struct Table {
    types: BTreeMap<String, Value>,
    /// Every pattern of the schemas, compiled once. Compiling costs far more than matching.
    patterns: HashMap<String, Regex>,
}

static TABLE: OnceLock<Result<Table, ContractError>> = OnceLock::new();

fn table() -> Result<&'static Table, ContractError> {
    TABLE.get_or_init(build).as_ref().map_err(Clone::clone)
}

/// Every type name of every schema file, with its schema node.
pub fn definitions() -> Result<&'static BTreeMap<String, Value>, ContractError> {
    Ok(&table()?.types)
}

/// True when the whole text matches a pattern of the schemas.
pub fn matches(pattern: &str, text: &str) -> Result<bool, ContractError> {
    let compiled = table()?
        .patterns
        .get(pattern)
        .ok_or_else(|| internal(format!("{pattern} is not a pattern of the schemas")))?;
    Ok(compiled.is_match(text))
}

fn internal(message: String) -> ContractError {
    ContractError::new(Code::SchemaType, "", message)
}

fn build() -> Result<Table, ContractError> {
    let mut table = Table {
        types: BTreeMap::new(),
        patterns: HashMap::new(),
    };
    for (file, text) in SCHEMA_FILES {
        let document = parse_schema_text(text)?;
        let defs = document
            .get("$defs")
            .and_then(Value::as_object)
            .ok_or_else(|| internal(format!("{file} has no $defs")))?;
        for (name, node) in defs {
            compile_patterns(node, &mut table.patterns)?;
            table.types.insert(name.clone(), node.clone());
        }
    }
    Ok(table)
}

/// The schema text holds the inner pattern; the anchors are added here (ADR 0001).
fn compile_patterns(
    node: &Value,
    patterns: &mut HashMap<String, Regex>,
) -> Result<(), ContractError> {
    match node {
        Value::Object(map) => {
            for (key, child) in map {
                if let ("pattern" | "x-key-pattern", Value::String(text)) = (key.as_str(), child) {
                    let compiled = Regex::new(&format!("^(?:{text})$")).map_err(|error| {
                        internal(format!("a pattern does not compile: {error}"))
                    })?;
                    patterns.insert(text.clone(), compiled);
                }
                compile_patterns(child, patterns)?;
            }
        }
        Value::Array(items) => {
            for item in items {
                compile_patterns(item, patterns)?;
            }
        }
        _ => {}
    }
    Ok(())
}
