//! Go. All files of a folder are one package, and a type does not say which interfaces it fits.

use super::{Reader, is_word};
use crate::facts::{GapKind, Kind, Language, Via};
use crate::index::Package;
use crate::rules::Rules;
use tree_sitter::Node;

pub(crate) const RULES: Rules = Rules {
    language: Language::Go,
    sample: &[
        (
            "a/a.go",
            "package a\n\nfunc Alpha(x int) int {\n\treturn x + 1\n}\n",
        ),
        (
            "b/b.go",
            "package b\n\nimport \"example.com/bank/a\"\n\nfunc Beta() int {\n\tmuch := a.Alpha(1)\n\treturn much\n}\n",
        ),
        (
            "b/b_test.go",
            "package b\n\nimport \"testing\"\n\nfunc Test_gamma(t *testing.T) {\n\tif Beta() != 2 {\n\t\tt.Fail()\n\t}\n}\n",
        ),
        ("go.mod", "module example.com/bank\n\ngo 1.26\n"),
    ],
    endings: &["go"],
    // Assembler, and templates, which call methods by their names.
    inside: &["s", "tmpl", "gotmpl", "gohtml"],
    grammar: |_| tree_sitter_go::LANGUAGE,
    enter,
    manifest: Some(("go.mod", module)),
    module: |resolver, _, module| resolver.go(module),
    is_foreign: |resolver, module, _| resolver.is_foreign_go(module),
    is_folder_whole: true,
    reaches: |_, _| false,
    constructors: &[],
    // Everything from outside can ask for a method with a large first letter. The language itself asks only for these.
    is_special: |resolver, name| {
        name.starts_with(char::is_uppercase)
            && (OF_THE_LANGUAGE.split(' ').any(|own| own == name)
                || resolver.needs_others("go.mod"))
    },
    calls_from_above: false,
};

/// Methods of the interfaces that come with the language.
const OF_THE_LANGUAGE: &str = "As At Bounds Close ColorModel Deadline Done Enabled Err Error Format GobDecode GobEncode \
    GoString Handle Is Len Less MarshalBinary MarshalJSON MarshalText MarshalXML Open Pop Push \
    Read ReadFrom RoundTrip Scan Seek ServeHTTP Set String Swap UnmarshalBinary UnmarshalJSON \
    UnmarshalText Unwrap Value Write";

/// The names of the module and of those that it needs. `require (`, `name version`, `)`.
fn module(text: &str) -> Package {
    let mut done = Package::default();
    let mut is_open = false;
    for line in text
        .lines()
        .map(|line| line.split("//").next().unwrap_or(line))
    {
        let words: Vec<&str> = line.split_whitespace().collect();
        let name = |word: &str| word.trim_matches(['"', '`']).to_owned();
        match words[..] {
            ["module", own] => done.name = name(own),
            ["require", "("] => is_open = true,
            [")"] => is_open = false,
            ["require", other, _] => drop(done.needs.insert(name(other), name(other))),
            [other, _] if is_open => drop(done.needs.insert(name(other), name(other))),
            _ => {}
        }
    }
    done
}

fn enter<'a>(reader: &mut Reader<'a>, node: Node<'a>) -> bool {
    match node.kind() {
        "package_clause" | "label_name" | "package_identifier" | "field_identifier" => false,
        "import_spec" => {
            import(reader, node);
            false
        }
        "comment" => {
            // The function has another name for the linker, or for C.
            let text = reader.text(node);
            if text.starts_with("//go:linkname ") || text.starts_with("//export ") {
                reader.gap(GapKind::DynamicCall, node);
            }
            false
        }
        "function_declaration" => {
            reader.own = "";
            let name = reader.field(node, "name").unwrap_or_default();
            let container = reader.container();
            let kind = if is_test(reader.path, name) {
                Kind::Test
            } else {
                Kind::Function
            };
            let own = reader.define(node, name, kind, container, true);
            if ["init", "main"].contains(&name) {
                reader.facts.given.push((own, String::new()));
            }
            true
        }
        "method_declaration" => {
            let taken = node
                .child_by_field_name("receiver")
                .and_then(|all| all.named_child(0));
            let part = |name: &str| taken.and_then(|taken| reader.field(taken, name));
            let holder = bare(part("type").unwrap_or_default());
            let holder = holder.split('[').next().unwrap_or(holder).to_owned();
            reader.own = part("name").unwrap_or_default();
            let name = reader.field(node, "name").unwrap_or_default();
            reader.define(node, name, Kind::Method, holder, true);
            true
        }
        "method_elem" => {
            let name = reader.field(node, "name").unwrap_or_default();
            let container = reader.container();
            reader.define(node, name, Kind::Method, container, true);
            true
        }
        "type_spec" | "type_alias" => {
            let name = reader.field(node, "name").unwrap_or_default();
            let made_of = node.child_by_field_name("type");
            let is_struct = made_of.is_some_and(|made_of| made_of.kind() == "struct_type");
            let kind = if is_struct { Kind::Class } else { Kind::Type };
            let container = reader.container();
            let own = reader.define(node, name, kind, container, true);
            if let Some(made_of) = made_of.filter(|_| node.kind() == "type_alias") {
                reader.base(own, made_of);
            }
            true
        }
        // A type without a name in another one: its methods are methods of both.
        "field_declaration" | "type_elem" => {
            let base = node
                .child_by_field_name("type")
                .or_else(|| node.named_child(0));
            let within = reader.scopes.last().map(|scope| scope.symbol);
            let is_type = reader
                .within()
                .is_some_and(|own| matches!(own.kind, Kind::Class | Kind::Type));
            if let (Some(own), Some(base), None) = (within, base, node.child_by_field_name("name"))
                && is_type
            {
                reader.base(own, base);
            }
            true
        }
        "const_spec" | "var_spec" => {
            names(reader, node, "name");
            if reader.scopes.is_empty() {
                let mut cursor = node.walk();
                let all = node.children_by_field_name("name", &mut cursor);
                // The signs between the names stand in the same field.
                for (nth, name) in all.filter(Node::is_named).enumerate() {
                    let text = reader.text(name);
                    // What stands behind them belongs to the first one.
                    reader.define(node, text, Kind::Variable, String::new(), nth == 0);
                }
            }
            true
        }
        "short_var_declaration" | "range_clause" | "receive_statement" => {
            names(reader, node, "left");
            true
        }
        "parameter_declaration" | "variadic_parameter_declaration" => {
            let own = reader.own;
            names(reader, node, "name");
            // The receiver is one of them, and only a function inside of the method can hide it.
            if above(reader, 1).is_some_and(|of| of.kind() != "func_literal") {
                reader.own = own;
            }
            true
        }
        "type_switch_statement" => {
            names(reader, node, "alias");
            true
        }
        "call_expression" => {
            if let Some(callee) = node.child_by_field_name("function") {
                called(reader, node, callee);
            }
            true
        }
        "selector_expression" | "qualified_type" => {
            if !reader.is_called() {
                selected(reader, node, node, false);
            }
            node.kind() == "selector_expression"
        }
        "identifier" | "type_identifier" => {
            if !reader.is_called() && reader.part != "name" && !is_new(reader) {
                reader.uses(node, reader.text(node), "", false);
            }
            false
        }
        _ => true,
    }
}

/// `TestX`, `Test_x` and `Test`, and no `Testing`.
fn is_test(path: &str, name: &str) -> bool {
    let kinds = ["Test", "Benchmark", "Fuzz", "Example"];
    let mut rest = kinds.iter().filter_map(|kind| name.strip_prefix(kind));
    path.ends_with("_test.go") && rest.any(|rest| !rest.starts_with(char::is_lowercase))
}

fn import(reader: &mut Reader<'_>, node: Node<'_>) {
    let path = reader.field(node, "path").unwrap_or_default();
    let path = path.trim_matches(['"', '`']);
    match reader.field(node, "name") {
        Some(".") => reader.import("*", "*", path),
        Some(name) => reader.import(name, "", path),
        None => {
            // The package says its name itself. As a rule it is that of its folder, before `/v2` and `.v3`.
            let is_version = |part: &&str| {
                part.strip_prefix('v').is_some_and(|rest| {
                    !rest.is_empty() && rest.chars().all(|one| one.is_ascii_digit())
                })
            };
            let last = path
                .rsplit('/')
                .find(|part| !is_version(part))
                .unwrap_or(path);
            let last = last
                .rsplit_once('.')
                .filter(|(_, end)| is_version(end))
                .map_or(last, |(name, _)| name);
            reader.import(if is_word(last) { last } else { "" }, "", path);
        }
    }
}

/// A node around the present one. 0 is its parent.
fn above<'a>(reader: &Reader<'a>, steps: usize) -> Option<Node<'a>> {
    reader.levels.iter().rev().nth(steps)?.parent
}

/// True for a name on the left side of `:=` or `range`.
fn is_new(reader: &Reader<'_>) -> bool {
    let (list, around) = (above(reader, 0), above(reader, 1));
    around.is_some_and(|around| {
        ["short_var_declaration", "range_clause"].contains(&around.kind())
            && around.child_by_field_name("left") == list
    })
}

/// Keeps the names that a declaration makes. One of them can hide the value to which the method belongs.
fn names<'a>(reader: &mut Reader<'a>, node: Node<'a>, field: &str) {
    let mut cursor = node.walk();
    for part in node.children_by_field_name(field, &mut cursor) {
        for text in reader.text(part).split(',').map(str::trim) {
            if text == reader.own {
                reader.own = "";
            }
            reader.facts.locals.insert(text.to_owned());
        }
    }
}

/// `(*Money)` and `&money` are Money and money.
fn bare(text: &str) -> &str {
    let short = text
        .trim_start_matches(['(', '*', '&', ' '])
        .trim_end_matches([')', ' ']);
    if short.contains(['(', ')', ' ']) {
        text
    } else {
        short
    }
}

fn called<'a>(reader: &mut Reader<'a>, node: Node<'a>, callee: Node<'a>) {
    match callee.kind() {
        "identifier" => reader.uses(node, reader.text(callee), "", true),
        "selector_expression" => {
            selected(reader, node, callee, true);
            by_text(reader, node, callee);
        }
        _ => {}
    }
}

/// `before.name`
fn selected<'a>(reader: &mut Reader<'a>, node: Node<'a>, whole: Node<'a>, is_call: bool) {
    let (before, name) = if whole.kind() == "qualified_type" {
        ("package", "name")
    } else {
        ("operand", "field")
    };
    let before = bare(reader.field(whole, before).unwrap_or_default());
    let is_own = !before.is_empty() && before == reader.own;
    let name = reader.field(whole, name).unwrap_or_default();
    reader.uses(node, name, if is_own { "self" } else { before }, is_call);
}

/// `value.MethodByName("Run")`, `plugin.Lookup("Run")`, `template.Execute(…)`: here a text says what is called.
fn by_text<'a>(reader: &mut Reader<'a>, node: Node<'a>, callee: Node<'a>) {
    let has = |module: &str| {
        reader
            .facts
            .imports
            .iter()
            .any(|import| import.module.ends_with(module))
    };
    let name = reader.field(callee, "field").unwrap_or_default();
    let is_open = match name {
        "MethodByName" | "FieldByName" => true,
        "Lookup" => has("plugin"),
        "Method" => has("reflect"),
        "Execute" | "ExecuteTemplate" => has("/template"),
        _ => return,
    };
    let first = node
        .child_by_field_name("arguments")
        .and_then(|all| all.named_child(0));
    let text = first.filter(|first| first.kind().ends_with("string_literal"));
    let text = text.map(|first| reader.text(first).trim_matches(['"', '`']));
    match text.filter(|text| is_word(text) && !name.starts_with("Execute")) {
        Some(text) => reader.uses_via(Via::Name, node, text, "?", true),
        None if is_open => reader.gap(GapKind::DynamicCall, node),
        None => {}
    }
}
