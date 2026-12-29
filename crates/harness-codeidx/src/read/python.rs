//! Python.

use super::{Reader, is_word};
use crate::facts::{GapKind, Kind, Language, Via};
use crate::resolve::Target;
use crate::rules::Rules;
use tree_sitter::Node;

pub(crate) const RULES: Rules = Rules {
    language: Language::Python,
    sample: &[
        (
            "bank/a.py",
            "def Alpha(x):\n    return x + 1\n\n\ndef Eta(): ...\n\n\ndef Theta(): ...\n\n\nclass Omega:\n    def Theta(self): ...\n",
        ),
        (
            "bank/b.py",
            "from bank import a\nfrom bank.a import Eta, Alpha\n\n\ndef Beta():\n    much = Alpha(1)\n    return much\n\n\ndef Iota():\n    return Eta\n\n\ndef Kappa(a):\n    a.Theta()\n",
        ),
        (
            "tests/test_c.py",
            "from bank.b import Beta\n\n\ndef test_gamma():\n    assert Beta() == 2\n",
        ),
    ],
    at_run_time: "\n\ndef Nu(x, name):\n    getattr(x, name)()\n",
    endings: &["py", "pyi"],
    inside: &["ipynb", "pyx"],
    grammar: |_| tree_sitter_python::LANGUAGE,
    enter,
    manifests: &[],
    module: |resolver, at, module| Target::of(resolver.python(at, module), false),
    is_foreign: |resolver, _, module, name| resolver.is_foreign_python(module, name),
    values: &[
        "bytes",
        "dict",
        "float",
        "frozenset",
        "int",
        "list",
        "object",
        "set",
        "str",
        "tuple",
    ],
    is_folder_whole: false,
    reaches: None,
    constructors: &["__init__", "__new__", "__post_init__"],
    is_special: |name| name.starts_with("__") && name.ends_with("__"),
    calls_from_above: true,
};

/// These look a name up at run time.
const DYNAMIC: [&str; 10] = [
    "getattr",
    "eval",
    "exec",
    "__import__",
    "globals",
    "locals",
    "vars",
    "import_module",
    "attrgetter",
    "methodcaller",
];
/// `getattr(value, "name")`, and `object` of `patch.object(value, "name")`.
const BY_SECOND_TEXT: [&str; 5] = ["getattr", "setattr", "delattr", "hasattr", "object"];
const BY_FIRST_TEXT: [&str; 2] = ["attrgetter", "methodcaller"];

fn is_test_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.starts_with("test_") || name.ends_with("_test.py") || name == "conftest.py"
}

/// Looks at a node. The answer says whether its children are looked at too.
fn enter<'a>(reader: &mut Reader<'a>, node: Node<'a>) -> bool {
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
            if is_test_file(reader.path) {
                fixtures(reader, node);
            }
            true
        }
        "class_definition" => {
            if let Some(name) = reader.field(node, "name") {
                let container = reader.container();
                let own = reader.define(node, name, Kind::Class, container, true);
                bases(reader, node, own);
            }
            true
        }
        "assignment" => {
            let left = node.child_by_field_name("left");
            // `a = b = 1` has the second one below the first.
            let is_top = reader.scopes.is_empty()
                || (reader.scopes.len() == 1
                    && reader.parent() == "assignment"
                    && reader
                        .within()
                        .is_some_and(|own| own.kind == Kind::Variable));
            if let Some(left) = left.filter(|left| left.kind() == "identifier" && is_top) {
                let name = reader.text(left);
                // Whoever uses the variable uses what it was made of.
                reader.define(node, name, Kind::Variable, String::new(), true);
            }
            true
        }
        "import_statement" => {
            let mut cursor = node.walk();
            for part in node.named_children(&mut cursor) {
                let (module, local) = named(reader, part);
                // `import a.b` loads `a` and `a.b` and binds `a`: the code then says `a.name` and `a.b.name`. With `as` it has the last one only.
                if local.is_none() {
                    for (end, _) in module.match_indices('.') {
                        reader.import(&module[..end], "", &module[..end]);
                    }
                }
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
            let parent = reader.parent();
            let is_bound = matches!(
                parent,
                "pattern_list" | "tuple_pattern" | "as_pattern_target"
            ) || (matches!(parent, "for_statement" | "for_in_clause")
                && reader.part == "left");
            let is_named = reader.levels.last().and_then(|level| level.before[0]);
            // In `case` nothing says whether `[name]`, `*name` and `x as name` ask for a value or make one.
            if matches!(parent, "dotted_name" | "splat_pattern")
                || is_named.is_some_and(|before| before.kind() == "as")
            {
                reader.local(node);
            }
            if is_a_use(reader) && !is_bound {
                reader.uses(node, reader.text(node), "", false);
            } else if !reader.is_called()
                && !matches!(
                    parent,
                    "keyword_argument" | "function_definition" | "class_definition"
                )
            {
                reader.local(node);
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
        "string_content" => {
            // `patch("package.module.name")` in a test. Most texts with a dot lead to nothing in the project, and then nothing is said.
            let text = reader.text(node);
            // `value: "Name"`, a type that is written as a text.
            let around = reader.above(1).map(|around| around.kind());
            if is_word(text) && around == Some("type") {
                reader.uses(node, text, "", false);
            }
            if let Some((before, name)) = text.rsplit_once('.')
                && text.split('.').all(is_word)
            {
                reader.uses_via(Via::Text, node, name, before, false);
            }
            false
        }
        "comment" => false,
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

/// What a class is made from: `Base`, `module.Base`, `Base[T]`.
fn bases(reader: &mut Reader<'_>, node: Node<'_>, own: u32) {
    let Some(list) = node.child_by_field_name("superclasses") else {
        return;
    };
    let mut cursor = list.walk();
    for base in list.named_children(&mut cursor) {
        if base.kind() != "keyword_argument" {
            reader.base(own, base);
        }
    }
}

/// `def test_x(vault)`: a function `vault` makes the value.
fn fixtures(reader: &mut Reader<'_>, node: Node<'_>) {
    let Some(list) = node.child_by_field_name("parameters") else {
        return;
    };
    let mut cursor = list.walk();
    for one in list.named_children(&mut cursor) {
        let name = match one.kind() {
            "typed_parameter" => one.named_child(0).unwrap_or(one),
            _ => one,
        };
        if name.kind() == "identifier" {
            reader.uses_via(Via::Fixture, name, reader.text(name), "", false);
        }
    }
}

/// The words of an argument that is a plain text.
fn text_of<'a>(reader: &Reader<'a>, arguments: Option<Node<'_>>, nth: u32) -> Option<&'a str> {
    let one = arguments?.named_child(nth)?;
    let content = one.named_child(1).filter(|_| one.kind() == "string")?;
    let is_plain = one.named_child_count() == 3 && content.kind() == "string_content";
    is_plain.then(|| reader.text(content))
}

fn call(reader: &mut Reader<'_>, node: Node<'_>, callee: Node<'_>) {
    match callee.kind() {
        "identifier" => {
            let name = reader.text(callee);
            reader.uses(node, name, "", true);
            by_text(reader, node, name);
        }
        "attribute" => {
            let before = reader.field(callee, "object").unwrap_or_default();
            let name = reader.field(callee, "attribute").unwrap_or_default();
            reader.uses(node, name, before, true);
            by_text(reader, node, name);
        }
        // `table[key]()` and `make()()`.
        _ => reader.gap(GapKind::DynamicCall, node),
    }
}

/// Calls that take the name of something as a text. When the text stands there it is a use of this name, and otherwise nobody knows.
fn by_text(reader: &mut Reader<'_>, node: Node<'_>, callee: &str) {
    let arguments = node.child_by_field_name("arguments");
    let said = if BY_SECOND_TEXT.contains(&callee) {
        let value = arguments.and_then(|all| all.named_child(0));
        let value = value.map_or("?", |value| reader.text(value));
        text_of(reader, arguments, 1).map(|text| (value, text))
    } else if BY_FIRST_TEXT.contains(&callee) {
        text_of(reader, arguments, 0).map(|text| ("?", text))
    } else {
        None
    };
    if let Some((value, text)) = said {
        let name = text.rsplit('.').next().unwrap_or(text);
        reader.uses(node, name, value, false);
    } else if DYNAMIC.contains(&callee) {
        reader.gap(GapKind::DynamicCall, node);
    }
    if callee == "usefixtures" {
        let count = arguments.map_or(0, |all| all.named_child_count());
        for nth in 0..u32::try_from(count).unwrap_or(0) {
            let text = text_of(reader, arguments, nth).unwrap_or_default();
            reader.uses_via(Via::Fixture, node, text, "", false);
        }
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
