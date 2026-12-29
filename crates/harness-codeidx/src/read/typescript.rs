//! TypeScript, JavaScript and their forms with tags.

use super::Reader;
use crate::facts::{GapKind, Kind, Language};
use crate::index::npm;
use crate::names::Reach;
use crate::rules::Rules;
use tree_sitter::Node;

pub(crate) const RULES: Rules = Rules {
    language: Language::TypeScript,
    sample: &[
        (
            "src/a.ts",
            "export function Alpha(x: number): number {\n  return x + 1;\n}\n\nexport function Eta() {}\n\nexport function Theta() {}\n\nexport class Omega {\n  Theta() {}\n}\n",
        ),
        (
            "src/b.ts",
            "import * as a from \"./a.ts\";\nimport { Alpha, Eta } from \"./a.ts\";\n\nexport function Beta(): number {\n  const much = Alpha(1);\n  return much;\n}\n\nexport function Iota() {\n  return Eta;\n}\n\nexport function Kappa(a: { Theta(): void }) {\n  a.Theta();\n}\n",
        ),
        (
            "test/c.test.ts",
            "import { Beta } from \"../src/b.ts\";\n\nit(\"gamma\", () => {\n  expect(Beta()).toBe(2);\n});\n",
        ),
    ],
    at_run_time: "\nexport function Nu(x: Record<string, () => void>, name: string) {\n  x[name]();\n}\n",
    endings: &["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"],
    inside: &["vue", "svelte", "astro"],
    // `<T>x` is a cast in one of the two and a tag in the other one.
    grammar: |path| {
        let is_typed_only = [".ts", ".mts", ".cts"]
            .iter()
            .any(|end| path.ends_with(end));
        if is_typed_only {
            tree_sitter_typescript::LANGUAGE_TYPESCRIPT
        } else {
            tree_sitter_typescript::LANGUAGE_TSX
        }
    },
    enter,
    manifests: &[("package.json", npm)],
    module: |resolver, at, module| resolver.typescript(at, module),
    is_foreign: |resolver, _, module, _| resolver.is_foreign_typescript(module),
    values: &[
        "Array",
        "Atomics",
        "BigInt",
        "Buffer",
        "Date",
        "Error",
        "Intl",
        "JSON",
        "Map",
        "Math",
        "Number",
        "Object",
        "Promise",
        "Proxy",
        "Reflect",
        "RegExp",
        "Set",
        "String",
        "Symbol",
        "URL",
        "WeakMap",
        "console",
        "crypto",
        "document",
        "localStorage",
        "navigator",
        "performance",
        "process",
    ],
    is_folder_whole: false,
    // Everything in a script that is no module.
    reaches: Some(Reach::Scripts),
    constructors: &["constructor"],
    is_special: |name| {
        ["toString", "valueOf", "toJSON", "then"].contains(&name) || name.starts_with('[')
    },
    calls_from_above: true,
};

/// What test programs call a test and a group of tests.
const TESTS: [&str; 2] = ["it", "test"];
const GROUPS: [&str; 2] = ["describe", "suite"];

/// They take the name of something as a text: `spyOn(module, "name")`.
const BY_SECOND_TEXT: [&str; 2] = ["spyOn", "replaceProperty"];
/// They take the name of a module: `vi.mock("./a")`.
const BY_MODULE: [&str; 6] = [
    "mock",
    "doMock",
    "unmock",
    "importActual",
    "requireActual",
    "resolve",
];

fn inner(text: &str) -> &str {
    text.trim_matches(['"', '\'', '`'])
}

fn enter<'a>(reader: &mut Reader<'a>, node: Node<'a>) -> bool {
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
            let Some(name) = node.child_by_field_name("name") else {
                return true;
            };
            if let Some((module, member)) = value.and_then(|value| loaded(reader, value)) {
                bind(reader, name, module, member);
                return true;
            }
            if name.kind() == "object_pattern" {
                taken_out(reader, name, value.map_or("?", |value| reader.text(value)));
            }
            if name.kind() != "identifier" {
                return true;
            }
            let (is_function, is_top) = (is_function(value), reader.scopes.is_empty());
            if is_function || is_top {
                let kind = if is_function {
                    Kind::Function
                } else {
                    Kind::Variable
                };
                let container = reader.container();
                // Whoever uses a variable uses what it was made of.
                reader.define(node, reader.text(name), kind, container, true);
            }
            true
        }
        "assignment_expression" => {
            assigned(reader, node);
            true
        }
        "extends_clause" | "implements_clause" | "extends_type_clause" => {
            let mut cursor = node.walk();
            if let Some(own) = reader.scopes.last().map(|scope| scope.symbol) {
                for base in node.named_children(&mut cursor) {
                    if base.kind() != "type_arguments" {
                        reader.base(own, base);
                    }
                }
            }
            true
        }
        "program" => {
            let mut cursor = node.walk();
            let mut parts = node.named_children(&mut cursor);
            let is_module =
                parts.any(|part| matches!(part.kind(), "import_statement" | "export_statement"));
            reader.facts.is_script = !is_module;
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
            under_another_name(reader, node)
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
        "nested_type_identifier" => {
            let before = reader.field(node, "module").unwrap_or_default();
            let name = reader.field(node, "name").unwrap_or_default();
            reader.uses(node, name, before, false);
            true
        }
        // `value["name"]` is `value.name`. What stands there at run time says nobody.
        "subscript_expression" => {
            let object = reader.field(node, "object").unwrap_or_default();
            let index = node.child_by_field_name("index");
            if let Some(name) = index.filter(|index| index.kind() == "string") {
                reader.uses(node, inner(reader.text(name)), object, reader.is_called());
            } else if is_module(reader, object) {
                reader.gap(GapKind::DynamicCall, node);
            }
            true
        }
        "identifier" | "type_identifier" | "shorthand_property_identifier" => {
            let is_of_loop = reader.parent() == "for_in_statement" && reader.part == "left";
            if is_a_use(reader) && !is_of_loop {
                reader.uses(node, reader.text(node), "", false);
            } else if !reader.is_called() && !reader.parent().ends_with("_declaration") {
                reader.local(node);
            }
            false
        }
        "shorthand_property_identifier_pattern" => {
            reader.local(node);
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

/// Whether a name is a whole module in this file.
fn is_module(reader: &Reader<'_>, name: &str) -> bool {
    let mut imports = reader.facts.imports.iter();
    imports.any(|import| import.local == name && import.name.is_empty() && !name.is_empty())
}

/// `require("./a")` and `await import("./a")`, also with a member after it.
fn loaded<'a>(reader: &Reader<'a>, value: Node<'a>) -> Option<(&'a str, &'a str)> {
    let mut value = value;
    let mut member = "";
    loop {
        match value.kind() {
            "await_expression" | "parenthesized_expression" => value = value.named_child(0)?,
            "member_expression" if member.is_empty() => {
                member = reader.field(value, "property")?;
                value = value.child_by_field_name("object")?;
            }
            "call_expression" => break,
            _ => return None,
        }
    }
    let callee = reader.field(value, "function")?;
    let module = value.child_by_field_name("arguments")?.named_child(0)?;
    (matches!(callee, "require" | "import") && module.kind() == "string")
        .then(|| (inner(reader.text(module)), member))
}

/// The names that a pattern takes out of a value: the name there, and the name here.
fn parts<'a>(reader: &Reader<'a>, pattern: Node<'_>) -> Vec<(&'a str, &'a str)> {
    let mut cursor = pattern.walk();
    let mut found = Vec::new();
    for one in pattern.named_children(&mut cursor) {
        // `{ name = value }`.
        let one = one.child_by_field_name("left").unwrap_or(one);
        match one.kind() {
            "shorthand_property_identifier_pattern" => {
                found.push((reader.text(one), reader.text(one)));
            }
            "pair_pattern" => {
                let name = inner(reader.field(one, "key").unwrap_or_default());
                let value = one.child_by_field_name("value");
                let value = value.map(|value| value.child_by_field_name("left").unwrap_or(value));
                let local = value.filter(|value| value.kind() == "identifier");
                found.push((name, local.map_or("", |local| reader.text(local))));
            }
            _ => {}
        }
    }
    found
}

fn bind(reader: &mut Reader<'_>, pattern: Node<'_>, module: &str, member: &str) {
    match pattern.kind() {
        "identifier" => reader.import(reader.text(pattern), member, module),
        "object_pattern" if member.is_empty() => {
            for (name, local) in parts(reader, pattern) {
                reader.import(local, name, module);
            }
        }
        _ => taken_out(reader, pattern, "?"),
    }
}

/// `const { name } = value` reads `value.name`.
fn taken_out(reader: &mut Reader<'_>, pattern: Node<'_>, value: &str) {
    for (name, _) in parts(reader, pattern) {
        reader.uses(pattern, name, value, false);
    }
}

/// `exports.run = …`, `module.exports = …` and `Old.prototype.run = function …`, as code without modules has it.
fn assigned<'a>(reader: &mut Reader<'a>, node: Node<'a>) {
    let left = node.child_by_field_name("left");
    let right = node.child_by_field_name("right");
    let (Some(left), Some(right)) = (
        left.filter(|left| left.kind() == "member_expression"),
        right,
    ) else {
        return;
    };
    let whole = reader.text(left);
    let object = reader.field(left, "object").unwrap_or_default();
    let name = reader.field(left, "property").unwrap_or_default();
    if whole == "module.exports" {
        match right.kind() {
            "identifier" => reader.import("default", reader.text(right), ""),
            "object" => {
                let mut cursor = right.walk();
                for pair in right.named_children(&mut cursor) {
                    let value = pair.child_by_field_name("value");
                    let value = value.filter(|value| value.kind() == "identifier");
                    if let (Some(key), Some(value)) = (reader.field(pair, "key"), value) {
                        reader.import(inner(key), reader.text(value), "");
                    }
                }
            }
            _ => {}
        }
    } else if matches!(object, "exports" | "module.exports") {
        if is_function(Some(right)) {
            reader.define(node, name, Kind::Function, String::new(), true);
        } else if right.kind() == "identifier" {
            reader.import(name, reader.text(right), "");
        }
    } else if is_function(Some(right)) {
        let holder = object.trim_end_matches(".prototype");
        let holder = holder.rsplit('.').next().unwrap_or(holder);
        reader.define(node, name, Kind::Method, holder.to_owned(), true);
    }
}

/// `export { run as go }` and `export default run`: others know it under this name. False when nothing in it is a use.
fn under_another_name(reader: &mut Reader<'_>, node: Node<'_>) -> bool {
    let mut cursor = node.walk();
    let children: Vec<Node<'_>> = node.children(&mut cursor).collect();
    let is_default = children
        .iter()
        .any(|part| matches!(part.kind(), "default" | "="));
    if let Some(list) = children.iter().find(|part| part.kind() == "export_clause") {
        names(reader, *list, "");
        return false;
    }
    let declared = node.child_by_field_name("declaration");
    if let Some(name) = declared
        .and_then(|own| reader.field(own, "name"))
        .filter(|_| is_default)
    {
        reader.import("default", name, "");
    }
    let value = node.child_by_field_name("value").or_else(|| {
        let mut plain = children.iter().filter(|part| part.kind() == "identifier");
        plain.next().copied()
    });
    if let Some(value) = value.filter(|value| is_default && value.kind() == "identifier") {
        reader.import("default", reader.text(value), "");
        return false;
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
        .find(|part| part.kind() == "import_clause" || part.kind() == "import_require_clause");
    let Some(clause) = clause else {
        // Only for what the file does when it is loaded.
        reader.import("", "", module);
        return;
    };
    let mut cursor = clause.walk();
    for part in clause.named_children(&mut cursor) {
        match part.kind() {
            "identifier" if clause.kind() == "import_require_clause" => {
                reader.import(reader.text(part), "", module);
            }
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
        if let Some(name) = reader.field(one, "name").map(inner) {
            let local = reader.field(one, "alias").map_or(name, inner);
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
    let arguments = node.child_by_field_name("arguments");
    let first = arguments.and_then(|arguments| arguments.named_child(0));
    let said = first.filter(|first| first.kind() == "string");
    if callee.kind() == "import" || reader.text(callee) == "require" {
        match said {
            Some(name) => reader.import("", "", inner(reader.text(name))),
            None => reader.gap(GapKind::DynamicCall, node),
        }
        return;
    }
    if callee.kind() == "member_expression" {
        let name = reader.field(callee, "property").unwrap_or_default();
        if let Some(module) = said.filter(|_| BY_MODULE.contains(&name)) {
            reader.import("", "", inner(reader.text(module)));
        }
        let second = arguments.and_then(|arguments| arguments.named_child(1));
        let second = second.filter(|second| second.kind() == "string");
        if let (Some(value), Some(second), true) = (first, second, BY_SECOND_TEXT.contains(&name)) {
            let (name, value) = (inner(reader.text(second)), reader.text(value));
            reader.uses(node, name, value, false);
        }
    }
    // `it(…)`, `it.each(…)(…)`, `test.skip(…)`.
    let whole = reader.text(callee);
    let word = whole.split(['.', '(']).next().unwrap_or(whole);
    let is_group = GROUPS.contains(&word);
    let title = first.filter(|first| matches!(first.kind(), "string" | "template_string"));
    if let Some(title) = title.filter(|_| is_group || TESTS.contains(&word)) {
        let container = reader.container();
        let kind = if is_group { Kind::Module } else { Kind::Test };
        let own = reader.define(node, inner(reader.text(title)), kind, container, true);
        if let Some(own) = reader.facts.symbols.get_mut(own as usize) {
            own.is_title = true;
        }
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
        // `value["name"]()` is seen where the brackets are.
        "subscript_expression"
            if callee
                .child_by_field_name("index")
                .is_some_and(|index| index.kind() == "string") => {}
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
        // `Box<string>` uses `Box`, and nothing else has a name of its own there.
        "jsx_opening_element" | "jsx_self_closing_element" | "generic_type" => true,
        "labeled_statement" | "break_statement" | "continue_statement" | "rest_pattern"
        | "array_pattern" | "object_pattern" | "catch_clause" | "type_parameter" => false,
        _ => part != "name" && part != "alias",
    }
}
