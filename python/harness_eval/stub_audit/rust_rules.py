"""Rules for Rust."""

from __future__ import annotations

import re

from tree_sitter import Node

from harness_eval.stub_audit.model import Finding, Source
from harness_eval.stub_audit.tree import explained, line_of, parse, statements, text_of, walk

MACROS = {"todo", "unimplemented"}
BLANK = {
    "",
    "None",
    "true",
    "false",
    '""',
    "()",
    "vec![]",
    "Default::default()",
    "Self::default()",
    '"".into()',
    '"".to_owned()',
    '"".to_string()',
}
EMPTY_COLLECTION = re.compile(
    r"(?:\w+::)*(?:Vec|VecDeque|String|HashMap|HashSet|BTreeMap|BTreeSet)::(?:new|default)\(\)"
)
ZERO = re.compile(r"0(?:\.0)?(?:_?[iuf](?:\d+|size))?")
# An arm for every error. A pattern that names one kind of error is a decision, not a cover-up.
ANY_ERROR = re.compile(r"Err\(\s*(?:_?[a-z]\w*|_|\.\.)\s*\)")
TEST_ATTRIBUTE = re.compile(r"#\[\s*(?:\w+::)*test\b")


def check(file: Source, source: str) -> list[Finding]:
    root, findings = parse(file, source, "rust")
    rules = {
        "macro_invocation": check_macro,
        "attribute_item": check_attribute,
        "match_arm": check_arm,
        "if_expression": check_if_let,
        "let_declaration": check_dropped_result,
        "expression_statement": check_dropped_ok,
        "function_item": check_function,
    }
    for node in walk(root):
        rule = rules.get(node.type)
        if rule:
            findings += rule(file, node)
    return findings


def check_macro(file: Source, node: Node) -> list[Finding]:
    macro = text_of(node.child_by_field_name("macro")).split("::")[-1]
    if macro in MACROS:
        return [file.finding(line_of(node), "missing-code", f"{macro}! instead of code")]
    return []


def check_attribute(file: Source, node: Node) -> list[Finding]:
    if re.match(r"#\[\s*ignore\b", text_of(node)):
        return [file.finding(line_of(node), "skipped-test", "ignored test never runs")]
    return []


def attributes_of(node: Node) -> list[str]:
    found: list[str] = []
    before = node.prev_named_sibling
    while before is not None and before.type in {"attribute_item", "line_comment"}:
        found.append(text_of(before))
        before = before.prev_named_sibling
    return found


def is_test_code(file: Source, node: Node) -> bool:
    """True inside a test file or a `#[cfg(test)]` module, where fakes are normal."""
    if file.in_test:
        return True
    parent = node.parent
    while parent is not None:
        if parent.type == "mod_item":
            if any(re.match(r"#\[\s*cfg\(\s*test\b", text) for text in attributes_of(parent)):
                return True
        parent = parent.parent
    return False


def working_statements(block: Node) -> list[Node]:
    """Statements without `let _ = name;`, which only silences the compiler."""
    return [
        item
        for item in statements(block)
        if not re.fullmatch(r"(?:let\s+)?_\s*=\s*\w+;", text_of(item))
        and item.type != "empty_statement"
    ]


def is_blank(node: Node) -> bool:
    text = re.sub(r"\s+", "", re.sub(r"^\s*return\b", "", text_of(node))).rstrip(";")
    inner = re.fullmatch(r"Ok\((.*)\)", text)
    value = inner.group(1) if inner else text
    return value in BLANK or bool(EMPTY_COLLECTION.fullmatch(value) or ZERO.fullmatch(value))


def check_function(file: Source, node: Node) -> list[Finding]:
    body = node.child_by_field_name("body")
    is_test = any(TEST_ATTRIBUTE.match(text) for text in attributes_of(node))
    if body is None or explained(file, node) or (is_test_code(file, node) and not is_test):
        return []
    name = text_of(node.child_by_field_name("name"))
    work = working_statements(body)
    if not work:
        return [file.finding(line_of(node), "empty-body", f"fn {name} does nothing")]
    parameters = node.child_by_field_name("parameters")
    # `self` alone is no input: a method may answer with a constant about its own type.
    has_input = (
        any(item.type == "parameter" for item in parameters.named_children) if parameters else False
    )
    if len(work) == 1 and has_input and is_blank(work[0]):
        message = f"fn {name} ignores its input and returns a fixed blank value"
        return [file.finding(line_of(node), "placeholder-return", message)]
    return []


def check_arm(file: Source, node: Node) -> list[Finding]:
    pattern = text_of(node.child_by_field_name("pattern")).strip()
    value = node.child_by_field_name("value")
    if value is None or not ANY_ERROR.fullmatch(pattern) or explained(file, node):
        return []
    empty = not working_statements(value) if value.type == "block" else text_of(value) == "()"
    if empty:
        return [file.finding(line_of(node), "silent-error", "match arm hides the error")]
    return []


def check_if_let(file: Source, node: Node) -> list[Finding]:
    condition = text_of(node.child_by_field_name("condition"))
    body = node.child_by_field_name("consequence")
    if body is None or not re.match(r"let\s+Err\(", condition) or explained(file, node):
        return []
    if working_statements(body):
        return []
    return [file.finding(line_of(node), "silent-error", "`if let Err` hides the error")]


def check_dropped_result(file: Source, node: Node) -> list[Finding]:
    """`let _ = call();` throws an error away. Macros such as write! to a String cannot fail."""
    value = node.child_by_field_name("value")
    if text_of(node.child_by_field_name("pattern")) != "_" or value is None:
        return []
    if value.type not in {"call_expression", "await_expression"}:
        return []
    if is_test_code(file, node) or explained(file, node):
        return []
    return [file.finding(line_of(node), "silent-error", "`let _ =` throws the result away")]


def check_dropped_ok(file: Source, node: Node) -> list[Finding]:
    if not re.search(r"\.ok\(\)\s*;$", text_of(node)) or not node.named_children:
        return []
    call = node.named_children[0]
    if call.type != "call_expression" or is_test_code(file, node) or explained(file, node):
        return []
    return [file.finding(line_of(node), "silent-error", "`.ok();` throws the error away")]
