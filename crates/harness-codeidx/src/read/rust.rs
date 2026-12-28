//! Rust.

use super::{Reader, is_word};
use crate::facts::{GapKind, Kind, Language, Via};
use crate::index::cargo;
use crate::names::Reach;
use crate::rules::Rules;
use tree_sitter::Node;

pub(crate) const RULES: Rules = Rules {
    language: Language::Rust,
    sample: &[
        (
            "src/a.rs",
            "pub fn Alpha(x: i64) -> i64 {\n    x + 1\n}\n\npub fn Eta() {}\n\npub fn Theta() {}\n\npub struct Omega;\n\nimpl Omega {\n    pub fn Theta(&self) {}\n}\n",
        ),
        (
            "src/b.rs",
            "use crate::a::{self, Alpha, Eta};\n\npub fn Beta() -> i64 {\n    let much = Alpha(1);\n    much\n}\n\npub fn Iota() -> fn() {\n    Eta\n}\n\npub fn Kappa(a: a::Omega) {\n    a.Theta();\n}\n",
        ),
        (
            "tests/c.rs",
            "use bank::b::Beta;\n\n#[test]\nfn gamma() {\n    assert_eq!(Beta(), 2);\n}\n",
        ),
        ("src/lib.rs", "pub mod a;\npub mod b;\n"),
        (
            "Cargo.toml",
            "[package]\nname = \"bank\"\nversion = \"1.0.0\"\n",
        ),
    ],
    // Nothing of the language takes a name at run time.
    at_run_time: "",
    endings: &["rs"],
    inside: &[],
    grammar: |_| tree_sitter_rust::LANGUAGE,
    enter,
    manifests: &[("Cargo.toml", cargo)],
    module: |resolver, at, module| resolver.rust(at, module),
    is_foreign: |resolver, _, module, name| resolver.is_foreign_rust(module, name),
    // Types that the prelude or the standard library gives.
    values: &[
        "Arc", "BTreeMap", "BTreeSet", "Box", "Duration", "HashMap", "HashSet", "Instant",
        "Option", "PathBuf", "Rc", "Result", "String", "Vec", "bool", "char", "f64", "i64", "str",
        "u32", "u64", "usize",
    ],
    is_folder_whole: false,
    // Macros go from file to file without an import.
    reaches: Some(Reach::Macros),
    constructors: &[],
    // The traits say it (`Facts::given`).
    is_special: |_| false,
    calls_from_above: false,
};

fn enter<'a>(reader: &mut Reader<'a>, node: Node<'a>) -> bool {
    let (is_marked, placed_at) = mark(reader, node);
    match node.kind() {
        "function_item" | "function_signature_item" => {
            let is_method = reader
                .within()
                .is_some_and(|symbol| matches!(symbol.kind, Kind::Type | Kind::Class));
            let kind = if is_marked {
                Kind::Test
            } else if is_method {
                Kind::Method
            } else {
                Kind::Function
            };
            let holder = reader.scopes.last().map(|scope| scope.symbol);
            let own = define(reader, node, "name", kind, true);
            let mut bases = reader.facts.bases.iter();
            let asked_by = bases.rfind(|(of, _)| Some(*of) == holder).cloned();
            if let (Some((_, name)), Some(own)) = (asked_by, own) {
                reader.facts.given.push((own, name));
            }
            true
        }
        "struct_item" | "enum_item" | "union_item" => {
            define(reader, node, "name", Kind::Class, true);
            true
        }
        "trait_item" | "type_item" => {
            define(reader, node, "name", Kind::Type, true);
            true
        }
        "mod_item" => {
            if let (Some(place), Some(name)) = (placed_at, reader.field(node, "name")) {
                let placed = (name.to_owned(), place.to_owned());
                reader.facts.placed.push(placed);
            }
            define(reader, node, "name", Kind::Module, true);
            true
        }
        // Whoever uses one of these uses what it was made of.
        "const_item" | "static_item" => {
            define(reader, node, "name", Kind::Variable, true);
            true
        }
        "macro_definition" => {
            define(reader, node, "name", Kind::Macro, true);
            true
        }
        // The names in a pattern are made up for this macro.
        "token_tree_pattern" => false,
        "attribute_item" | "inner_attribute_item" => {
            in_attribute(reader, node);
            true
        }
        // The methods belong to the type. The block itself is no name that anybody uses.
        "impl_item" => {
            if let Some(name) = reader.field(node, "type") {
                let name = name.split('<').next().unwrap_or(name);
                let name = name.rsplit("::").next().unwrap_or(name).trim();
                let container = reader.container();
                let own = reader.define(node, name, Kind::Type, container, true);
                if let Some(asked_by) = node.child_by_field_name("trait") {
                    reader.base(own, asked_by);
                }
            }
            true
        }
        "use_declaration" => {
            if let Some(what) = node.child_by_field_name("argument") {
                import(reader, what);
            }
            false
        }
        "call_expression" => {
            if let Some(callee) = node.child_by_field_name("function") {
                called(reader, node, callee);
            }
            true
        }
        "macro_invocation" => {
            let name = reader.field(node, "macro").unwrap_or_default();
            let (before, name) = name.rsplit_once("::").unwrap_or(("", name));
            reader.uses(node, name, before, true);
            true
        }
        "scoped_identifier" | "scoped_type_identifier" => {
            if !reader.is_called() {
                scoped(reader, node, node, false);
            }
            // `Vec::<Money>::new` has names between the signs.
            reader.text(node).contains('<')
        }
        "field_expression" => true,
        "identifier" | "type_identifier" | "self" | "crate" | "super" | "metavariable" => {
            let (via, before) = in_macro(reader, node);
            if node.kind().ends_with("identifier") && is_a_use(reader) {
                reader.uses_via(via, node, reader.text(node), before, false);
            }
            false
        }
        // Inside of a macro the grammar has only words. One before a bracket is a call.
        "token_tree" => {
            let level = reader.levels.last();
            if let Some((parent, [Some(name), sign], start)) =
                level.map(|level| (level.parent, level.before, level.path_start))
                && parent.is_some_and(|parent| parent.kind() == "token_tree")
                && name.kind() == "identifier"
                && reader.text(node).starts_with('(')
            {
                let sign = sign.filter(|sign| is_joint(reader, *sign));
                let before = sign.and_then(|sign| reader.source.get(start..sign.start_byte()));
                let before = before.unwrap_or_default().trim_start_matches('$');
                let via = via_of(reader, sign);
                reader.uses_via(via, name, reader.text(name), before, true);
            }
            true
        }
        // The grammar takes one without an end for a comment up to the end of the file.
        "block_comment" => {
            if !is_closed(reader.text(node)) {
                reader.gap(GapKind::Syntax, node);
            }
            false
        }
        "line_comment" | "string_literal" | "raw_string_literal" => false,
        _ => true,
    }
}

fn define(
    reader: &mut Reader<'_>,
    node: Node<'_>,
    field: &str,
    kind: Kind,
    is_scope: bool,
) -> Option<u32> {
    let name = reader.field(node, field)?;
    let container = reader.container();
    Some(reader.define(node, name, kind, container, is_scope))
}

/// `#[serde(default = "module::name")]` calls a function by a text.
fn in_attribute(reader: &mut Reader<'_>, node: Node<'_>) {
    let text = reader.text(node);
    for word in text.split('"').skip(1).step_by(2) {
        let (before, name) = word.rsplit_once("::").unwrap_or(("", word));
        if is_word(name)
            && before
                .split("::")
                .all(|part| part.is_empty() || is_word(part))
        {
            reader.uses(node, name, before, false);
        }
    }
}

/// `#[test]`, `#[tokio::test]` or `#[rstest]` marks the next item, and `#[path = "…"]` names the file of a module. The answer is what
/// stands before this node.
fn mark<'a>(reader: &mut Reader<'a>, node: Node<'a>) -> (bool, Option<&'a str>) {
    let text = match node.kind() {
        "attribute_item" => reader.text(node).trim_matches(['#', '[', ']']).trim(),
        _ => "",
    };
    let words = text.split('(').next().unwrap_or_default();
    let is_test = words.trim().ends_with("test");
    let place = text
        .strip_prefix("path")
        .and_then(|rest| rest.trim_start().strip_prefix('='))
        .and_then(|place| place.split('"').nth(1));
    let Some(level) = reader.levels.last_mut() else {
        return (false, None);
    };
    match node.kind() {
        "attribute_item" => {
            level.is_marked |= is_test;
            level.placed_at = place.or(level.placed_at);
        }
        "line_comment" | "block_comment" => {}
        _ => return (std::mem::take(&mut level.is_marked), level.placed_at.take()),
    }
    (false, None)
}

/// All names of `use a::{b, c as d, e::*}`. A stack in place of a function that calls itself.
fn import(reader: &mut Reader<'_>, what: Node<'_>) {
    let joined = |before: &str, name: &str| {
        if before.is_empty() {
            name.to_owned()
        } else {
            format!("{before}::{name}")
        }
    };
    let mut open = vec![(what, String::new())];
    while let Some((node, before)) = open.pop() {
        let (path, local) = match node.kind() {
            "use_as_clause" => {
                let path = reader.field(node, "path").unwrap_or_default();
                (path, reader.field(node, "alias"))
            }
            "use_wildcard" => {
                let path = node.named_child(0).map_or("", |path| reader.text(path));
                let module = joined(&before, path);
                reader.import("*", "*", &module);
                continue;
            }
            "scoped_use_list" => {
                let path = joined(&before, reader.field(node, "path").unwrap_or_default());
                if let Some(list) = node.child_by_field_name("list") {
                    open.push((list, path));
                }
                continue;
            }
            "use_list" => {
                let mut cursor = node.walk();
                let names = node.named_children(&mut cursor);
                open.extend(names.map(|one| (one, before.clone())));
                continue;
            }
            _ => (reader.text(node), None),
        };
        let whole = joined(&before, path);
        let (module, name) = whole.rsplit_once("::").unwrap_or(("", whole.as_str()));
        // `use a::b::{self}` is `b` itself.
        let (module, name) = if name == "self" {
            module.rsplit_once("::").unwrap_or(("", module))
        } else {
            (module, name)
        };
        reader.import(local.unwrap_or(name), name, module);
    }
}

/// `Vec::<Money>` without what stands between the signs. `<Money as Tag>` is a value that nobody knows here.
fn without_types(path: &str) -> String {
    if path.starts_with('<') {
        return "?".to_owned();
    }
    let mut depth = 0_usize;
    let mut left = String::new();
    for one in path.chars() {
        match one {
            '<' => depth += 1,
            '>' => depth = depth.saturating_sub(1),
            _ if depth == 0 => left.push(one),
            _ => {}
        }
    }
    left.trim_end_matches(':').replace("::::", "::")
}

fn scoped(reader: &mut Reader<'_>, place: Node<'_>, node: Node<'_>, is_call: bool) {
    let path = reader.field(node, "path").unwrap_or_default();
    let path = without_types(path);
    let name = reader.field(node, "name").unwrap_or_default();
    reader.uses(place, name, &path, is_call);
    // `Type::new` also uses `Type`.
    let (before, name) = path.rsplit_once("::").unwrap_or(("", &path));
    if is_word(name) {
        reader.uses(place, name, before, false);
    }
}

fn called(reader: &mut Reader<'_>, node: Node<'_>, callee: Node<'_>) {
    match callee.kind() {
        "identifier" => reader.uses(node, reader.text(callee), "", true),
        "scoped_identifier" => scoped(reader, node, callee, true),
        "field_expression" => {
            let before = reader.field(callee, "value").unwrap_or_default();
            let name = reader.field(callee, "field").unwrap_or_default();
            reader.uses_via(Via::Value, node, name, before, true);
        }
        "generic_function" => {
            if let Some(callee) = callee.child_by_field_name("function") {
                match callee.kind() {
                    "identifier" => reader.uses(node, reader.text(callee), "", true),
                    "scoped_identifier" => scoped(reader, node, callee, true),
                    _ => {
                        let before = reader.field(callee, "value").unwrap_or_default();
                        let name = reader.field(callee, "field").unwrap_or_default();
                        reader.uses_via(Via::Value, node, name, before, true);
                    }
                }
            }
        }
        // A closure in a variable or a field. The function that it holds is used where it is put in.
        _ => {}
    }
}

fn is_joint(reader: &Reader<'_>, sign: Node<'_>) -> bool {
    matches!(reader.text(sign), "::" | ".")
}

/// `/* a /* b */` is still open: in Rust one comment can stand in another one.
fn is_closed(comment: &str) -> bool {
    let (mut rest, mut depth) = (comment, 0_usize);
    while let Some(at) = rest.find(['/', '*']) {
        rest = &rest[at..];
        let step = if rest.starts_with("/*") {
            depth += 1;
            2
        } else if rest.starts_with("*/") {
            depth = depth.saturating_sub(1);
            2
        } else {
            1
        };
        rest = &rest[step..];
    }
    depth == 0
}

fn via_of(reader: &Reader<'_>, sign: Option<Node<'_>>) -> Via {
    match sign.map(|sign| reader.text(sign)) {
        Some(".") => Via::Value,
        _ => Via::Name,
    }
}

/// In a macro `a::b.c(…)` is only words and signs. The answer is the text of the path before this word, and the sign between them.
fn in_macro<'a>(reader: &mut Reader<'a>, node: Node<'a>) -> (Via, &'a str) {
    if reader.parent() != "token_tree" {
        return (Via::Name, "");
    }
    let sign = reader.levels.last().and_then(|level| level.before[0]);
    let sign = sign.filter(|sign| is_joint(reader, *sign));
    let via = via_of(reader, sign);
    let Some(level) = reader.levels.last_mut() else {
        return (via, "");
    };
    let Some(sign) = sign else {
        level.path_start = node.start_byte();
        return (via, "");
    };
    let path = level.path_start..sign.start_byte();
    // `$crate::a::b` in a macro is `crate::a::b` of the crate that has the macro.
    let path = reader.source.get(path).unwrap_or_default();
    (via, path.trim_start_matches('$'))
}

fn is_a_use(reader: &Reader<'_>) -> bool {
    let part = reader.part;
    match reader.parent() {
        "call_expression" | "generic_function" => part != "function",
        "macro_invocation" => part != "macro",
        "let_declaration" | "parameter" | "for_expression" | "let_condition" => part != "pattern",
        "closure_parameters" | "type_parameters" | "lifetime" | "label" | "tuple_pattern"
        | "captured_pattern" => false,
        "struct_expression" => true,
        _ => part != "name",
    }
}
