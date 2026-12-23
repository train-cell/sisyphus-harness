//! TypeScript, JavaScript and their forms with tags.

use super::Reader;
use crate::facts::{GapKind, Kind};
use tree_sitter::Node;

/// What test programs call a test and a group of tests.
const TESTS: [&str; 2] = ["it", "test"];
const GROUPS: [&str; 2] = ["describe", "suite"];

fn inner(text: &str) -> &str {
    text.trim_matches(['"', '\'', '`'])
}

pub(super) fn enter<'a>(reader: &mut Reader<'a>, node: Node<'a>) -> bool {
    match node.kind() {
        "function_declaration" | "generator_function_declaration" | "function_signature" => {
            define(reader, node, Kind::Function)
        }
        "class_declaration" | "abstract_class_declaration" => define(reader, node, Kind::Class),
        "interface_declaration" | "type_alias_declaration" | "enum_declaration" => {
            define(reader, node, Kind::Type)
        }
        "internal_module" | "module" => define(reader, node, Kind::Module),
        "method_definition" | "method_signature" | "abstract_method_signature" => {
            define(reader, node, Kind::Method)
        }
        "public_field_definition" => {
            if is_function(node.child_by_field_name("value")) {
                define(reader, node, Kind::Method);
            }
            true
        }
        "variable_declarator" => {
            let value = node.child_by_field_name("value");
            let Some(name) = node
                .child_by_field_name("name")
                .filter(|name| name.kind() == "identifier")
            else {
                return true;
            };
            let (is_function, is_top) = (is_function(value), reader.scopes.is_empty());
            if is_function || is_top {
                let kind = if is_function {
                    Kind::Function
                } else {
                    Kind::Variable
                };
                let container = reader.container();
                reader.define(node, reader.text(name), kind, container, is_function);
            }
            true
        }
        "import_statement" => {
            import(reader, node);
            false
        }
        "export_statement" => {
            if let Some(source) = reader.field(node, "source") {
                exported(reader, node, inner(source));
                return false;
            }
            true
        }
        "call_expression" => {
            if let Some(callee) = node.child_by_field_name("function") {
                call(reader, node, callee);
            }
            true
        }
        "new_expression" => {
            if let Some(callee) = node.child_by_field_name("constructor") {
                used(reader, node, callee, true);
            }
            true
        }
        "member_expression" => {
            if !reader.is_called() {
                let before = reader.field(node, "object").unwrap_or_default();
                let name = reader.field(node, "property").unwrap_or_default();
                reader.uses(node, name, before, false);
            }
            true
        }
        "identifier" | "type_identifier" | "shorthand_property_identifier" => {
            if is_a_use(reader) {
                reader.uses(node, reader.text(node), "", false);
            }
            false
        }
        "comment" | "string" | "regex" => false,
        _ => true,
    }
}

fn define(reader: &mut Reader<'_>, node: Node<'_>, kind: Kind) -> bool {
    if let Some(name) = reader.field(node, "name") {
        let container = reader.container();
        reader.define(node, inner(name), kind, container, true);
    }
    true
}

fn is_function(value: Option<Node<'_>>) -> bool {
    value.is_some_and(|value| {
        matches!(
            value.kind(),
            "arrow_function" | "function_expression" | "generator_function"
        )
    })
}

fn import(reader: &mut Reader<'_>, node: Node<'_>) {
    let Some(module) = reader.field(node, "source").map(inner) else {
        return;
    };
    let mut cursor = node.walk();
    let clause = node
        .named_children(&mut cursor)
        .find(|part| part.kind() == "import_clause");
    let Some(clause) = clause else {
        // Only for what the file does when it is loaded.
        reader.import("", "", module);
        return;
    };
    let mut cursor = clause.walk();
    for part in clause.named_children(&mut cursor) {
        match part.kind() {
            "identifier" => reader.import(reader.text(part), "default", module),
            "namespace_import" => {
                let name = part.named_child(0).map_or("", |name| reader.text(name));
                reader.import(name, "", module);
            }
            "named_imports" => names(reader, part, module),
            _ => {}
        }
    }
}

/// `{ a, b as c }` of an import or an export.
fn names(reader: &mut Reader<'_>, list: Node<'_>, module: &str) {
    let mut cursor = list.walk();
    for one in list.named_children(&mut cursor) {
        if let Some(name) = reader.field(one, "name") {
            let local = reader.field(one, "alias").unwrap_or(name);
            reader.import(local, name, module);
        }
    }
}

/// `export { a } from`, `export * from` and `export * as x from`: the names go on through this file.
fn exported(reader: &mut Reader<'_>, node: Node<'_>, module: &str) {
    let mut cursor = node.walk();
    let mut is_all = true;
    for part in node.named_children(&mut cursor) {
        match part.kind() {
            "export_clause" => {
                is_all = false;
                names(reader, part, module);
            }
            "namespace_export" => {
                is_all = false;
                let name = part.named_child(0).map_or("", |name| reader.text(name));
                reader.import(name, "", module);
            }
            _ => {}
        }
    }
    if is_all {
        reader.import("*", "*", module);
    }
}

fn call(reader: &mut Reader<'_>, node: Node<'_>, callee: Node<'_>) {
    let first = node
        .child_by_field_name("arguments")
        .and_then(|arguments| arguments.named_child(0));
    if callee.kind() == "import" {
        match first.filter(|first| first.kind() == "string") {
            Some(name) => reader.import("", "", inner(reader.text(name))),
            None => reader.gap(GapKind::DynamicCall, node),
        }
        return;
    }
    // `it(…)`, `it.each(…)(…)`, `test.skip(…)`.
    let whole = reader.text(callee);
    let word = whole.split(['.', '(']).next().unwrap_or(whole);
    let is_group = GROUPS.contains(&word);
    let title = first.filter(|first| matches!(first.kind(), "string" | "template_string"));
    if let Some(title) = title.filter(|_| is_group || TESTS.contains(&word)) {
        let container = reader.container();
        let kind = if is_group { Kind::Module } else { Kind::Test };
        reader.define(node, inner(reader.text(title)), kind, container, true);
        return;
    }
    used(reader, node, callee, true);
}

fn used(reader: &mut Reader<'_>, node: Node<'_>, callee: Node<'_>, is_call: bool) {
    match callee.kind() {
        "identifier" => {
            let name = reader.text(callee);
            if name == "eval" || name == "Function" {
                reader.gap(GapKind::DynamicCall, node);
            }
            reader.uses(node, name, "", is_call);
        }
        "member_expression" => {
            let before = reader.field(callee, "object").unwrap_or_default();
            let name = reader.field(callee, "property").unwrap_or_default();
            reader.uses(node, name, before, is_call);
        }
        // Its own code is below this node.
        "parenthesized_expression" | "arrow_function" | "function_expression" | "super" => {}
        _ => reader.gap(GapKind::DynamicCall, node),
    }
}

fn is_a_use(reader: &Reader<'_>) -> bool {
    let part = reader.part;
    match reader.parent() {
        "member_expression" => part == "object",
        "call_expression" => part != "function",
        "new_expression" => part != "constructor",
        "required_parameter" | "optional_parameter" => part == "value",
        "arrow_function" => part != "parameter",
        "jsx_opening_element" | "jsx_self_closing_element" => true,
        "labeled_statement" | "break_statement" | "continue_statement" | "rest_pattern"
        | "array_pattern" | "object_pattern" | "catch_clause" | "type_parameter" => false,
        _ => part != "name" && part != "alias",
    }
}
