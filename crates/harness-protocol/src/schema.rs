//! The embedded schemas, read once. Every `$defs` entry of every file is one named node.

use crate::contracts_generated::SCHEMA_FILES;
use crate::decode::parse_schema_text;
use crate::error::{Code, ContractError};
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::OnceLock;

type Table = Result<BTreeMap<String, Value>, ContractError>;

static TABLE: OnceLock<Table> = OnceLock::new();

/// Every type name of every schema file, with its schema node.
pub fn definitions() -> Result<&'static BTreeMap<String, Value>, ContractError> {
    TABLE.get_or_init(build).as_ref().map_err(Clone::clone)
}

fn build() -> Table {
    let mut table = BTreeMap::new();
    for (file, text) in SCHEMA_FILES {
        let document = parse_schema_text(text)?;
        let defs = document
            .get("$defs")
            .and_then(Value::as_object)
            .ok_or_else(|| {
                ContractError::new(Code::SchemaType, "", format!("{file} has no $defs"))
            })?;
        for (name, node) in defs {
            table.insert(name.clone(), node.clone());
        }
    }
    Ok(table)
}
