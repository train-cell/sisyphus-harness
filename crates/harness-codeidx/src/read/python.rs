//! Python.

use super::Reader;
use crate::facts::{GapKind, Kind};
use tree_sitter::Node;

/// These look a name up at run time.
const DYNAMIC: [&str; 6] = [
    "getattr",
    "eval",
    "exec",
    "__import__",
    "globals",
    "import_module",
];

fn is_test_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.starts_with("test_") || name.ends_with("_test.py") || name == "conftest.py"
}

/// Looks at a node. The answer says whether its children are looked at too.
pub(super) fn enter<'a>(reader: &mut Reader<'a>, node: Node<'a>) -> bool {
    match node.kind() {
        "function_definition" => {
            let Some(name) = reader.field(node, "name") else {
                return true;
            };
            let is_method = reader
                .within()
                .is_some_and(|symbol| symbol.kind == Kind::Class);
            let kind = if name.starts_with("test") && is_test_file(reader.path) {
                Kind::Test
            } else if is_method {
                Kind::Method
            } else {
                Kind::Function
            };
            let container = reader.container();
            reader.define(node, name, kind, container, true);
            true
        }
        "class_definition" => {
            if let Some(name) = reader.field(node, "name") {
                let container = reader.container();
                reader.define(node, name, Kind::Class, container, true);
            }
            true
        }
        "assignment" => {
            let left = node.child_by_field_name("left");
            if let Some(left) =
                left.filter(|left| left.kind() == "identifier" && reader.scopes.is_empty())
            {
                let name = reader.text(left);
                reader.define(node, name, Kind::Variable, String::new(), false);
            }
            true
        }
        "import_statement" => {
            let mut cursor = node.walk();
            for part in node.named_children(&mut cursor) {
                let (module, local) = named(reader, part);
                // `import a.b` binds `a`, and the code then says `a.b.name`.
                reader.import(local.unwrap_or(module), "", module);
            }
            false
        }
        "import_from_statement" | "future_import_statement" => {
            let from = node.child_by_field_name("module_name");
            let module = from.map_or("", |from| reader.text(from));
            let mut cursor = node.walk();
            for part in node.named_children(&mut cursor) {
                if Some(part) == from {
                    continue;
                }
                if part.kind() == "wildcard_import" {
                    reader.import("*", "*", module);
                } else {
                    let (name, local) = named(reader, part);
                    reader.import(local.unwrap_or(name), name, module);
                }
            }
            false
        }
        "call" => {
            if let Some(callee) = node.child_by_field_name("function") {
                call(reader, node, callee);
            }
            true
        }
        "attribute" => {
            if !reader.is_called() {
                let before = reader.field(node, "object").unwrap_or_default();
                let name = reader.field(node, "attribute").unwrap_or_default();
                reader.uses(node, name, before, false);
            }
            true
        }
        "identifier" => {
            if is_a_use(reader) {
                reader.uses(node, reader.text(node), "", false);
            }
            false
        }
        // The name of an argument is a name of the function that is called.
        "keyword_argument" => {
            if let Some(value) = node
                .child_by_field_name("value")
                .filter(|v| v.kind() == "identifier")
            {
                reader.uses(value, reader.text(value), "", false);
            }
            true
        }
        "comment" | "string_content" => false,
        _ => true,
    }
}

/// `name` or `name as other`.
fn named<'a>(reader: &Reader<'a>, node: Node<'_>) -> (&'a str, Option<&'a str>) {
    if node.kind() == "aliased_import" {
        let name = reader.field(node, "name").unwrap_or_default();
        return (name, reader.field(node, "alias"));
    }
    (reader.text(node), None)
}

fn call(reader: &mut Reader<'_>, node: Node<'_>, callee: Node<'_>) {
    match callee.kind() {
        "identifier" => {
            let name = reader.text(callee);
            if DYNAMIC.contains(&name) {
                reader.gap(GapKind::DynamicCall, node);
            }
            reader.uses(node, name, "", true);
        }
        "attribute" => {
            let before = reader.field(callee, "object").unwrap_or_default();
            let name = reader.field(callee, "attribute").unwrap_or_default();
            if name == "import_module" {
                reader.gap(GapKind::DynamicCall, node);
            }
            reader.uses(node, name, before, true);
        }
        // `table[key]()` and `make()()`.
        _ => reader.gap(GapKind::DynamicCall, node),
    }
}

fn is_a_use(reader: &Reader<'_>) -> bool {
    let part = reader.part;
    match reader.parent() {
        "function_definition" | "class_definition" => part != "name",
        "attribute" => part == "object",
        "keyword_argument" => false,
        "assignment" | "named_expression" => part != "left" && part != "name",
        "call" => part != "function",
        "parameters"
        | "lambda_parameters"
        | "default_parameter"
        | "typed_parameter"
        | "typed_default_parameter"
        | "list_splat_pattern"
        | "dictionary_splat_pattern"
        | "global_statement"
        | "nonlocal_statement"
        | "for_in_clause" => part == "value" || part == "right",
        _ => true,
    }
}
