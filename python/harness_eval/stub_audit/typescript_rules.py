"""Rules for TypeScript, TSX and JavaScript."""

from __future__ import annotations

import re

from tree_sitter import Node

from harness_eval.stub_audit.model import Finding, Source
from harness_eval.stub_audit.tree import (
    explained,
    line_of,
    parse,
    statements,
    text_of,
    walk_with_parents,
)

DECLARED = {"function_declaration", "generator_function_declaration", "method_definition"}
INLINE = {"arrow_function", "function_expression", "generator_function"}
# An inline function with one of these parents has a name. Others are callbacks, which often
# answer with a fixed value for good reason.
NAMING_PARENTS = {
    "variable_declarator",
    "public_field_definition",
    "field_definition",
    "assignment_expression",
    "pair",
}
WRAPPERS = {
    "parenthesized_expression",
    "as_expression",
    "satisfies_expression",
    "non_null_expression",
}
BLANK = {"null", "undefined", "true", "false", '""', "''", "``", "0", "void 0"}
TEST_CALL = re.compile(r"^(?:it|test)(?:\.\w+)*(?:\(.*\))?$", re.DOTALL)
TEST_SKIP = re.compile(
    r"^(?:it|test|describe)(?:\.\w+)*\.(?:(?:skip|only|todo|fixme)\b|skipIf\(true\)|runIf\(false\))"
)
SKIP_OPTION = re.compile(r"\b(?:skip|only|todo):\s*true\b")


def check(file: Source, source: str, language: str) -> list[Finding]:
    root, findings = parse(file, source, language)
    for node, parent in walk_with_parents(root):
        if node.type in DECLARED | INLINE:
            findings += check_function(file, node, parent)
        elif node.type == "catch_clause":
            findings += check_catch(file, node)
        elif node.type == "call_expression":
            findings += check_call(file, node, parent)
    return findings


def working_statements(block: Node) -> list[Node]:
    """Statements without `void name;`, which only silences the compiler."""
    return [
        item
        for item in statements(block)
        if not re.fullmatch(r"void\s+[\w$]+;?", text_of(item)) and item.type != "empty_statement"
    ]


def is_blank(node: Node | None) -> bool:
    """True for a value that carries no information: null, false, "", [], {}, new Map() ..."""
    if node is None:
        return True
    parts = node.named_children
    if node.type in WRAPPERS:
        return bool(parts) and is_blank(parts[0])
    if node.type in {"array", "object"}:
        return not parts
    if node.type == "new_expression":
        name = text_of(node.child_by_field_name("constructor"))
        arguments = node.child_by_field_name("arguments")
        return name in {"Map", "Set", "Array"} and not (arguments and arguments.named_children)
    if node.type == "call_expression":
        arguments = node.child_by_field_name("arguments")
        values = arguments.named_children if arguments else []
        name = text_of(node.child_by_field_name("function"))
        return name == "Promise.resolve" and all(is_blank(value) for value in values)
    return text_of(node) in BLANK


def returns_blank(body: Node | None) -> bool:
    """True when a function body or catch block only returns a blank value."""
    if body is None:
        return False
    if body.type != "statement_block":
        return is_blank(body)
    work = working_statements(body)
    if len(work) != 1 or work[0].type != "return_statement":
        return False
    values = work[0].named_children
    return is_blank(values[0] if values else None)


def check_function(file: Source, node: Node, parent: Node | None) -> list[Finding]:
    body = node.child_by_field_name("body")
    # Fakes in tests may do nothing; check_call looks at the tests themselves.
    if body is None or file.in_test or explained(file, node):
        return []
    named = node.type in DECLARED or (parent is not None and parent.type in NAMING_PARENTS)
    name = text_of(node.child_by_field_name("name")) or "anonymous function"
    if body.type == "statement_block" and not working_statements(body):
        if is_declaring_constructor(node, name):
            return []
        return [file.finding(line_of(node), "empty-body", f"{name} does nothing")]
    if named and has_input(node) and returns_blank(body):
        message = f"{name} ignores its input and returns a fixed blank value"
        return [file.finding(line_of(node), "placeholder-return", message)]
    return []


def is_declaring_constructor(node: Node, name: str) -> bool:
    """A constructor may be empty when it declares fields or only closes the class."""
    if name != "constructor":
        return False
    head = text_of(node).split("{", 1)[0]
    return bool(re.search(r"\b(?:private|public|protected|readonly)\b", head))


def has_input(node: Node) -> bool:
    parameters = node.child_by_field_name("parameters")
    if parameters is None:
        return node.child_by_field_name("parameter") is not None
    return bool(statements(parameters))


def check_catch(file: Source, node: Node) -> list[Finding]:
    body = node.child_by_field_name("body")
    if body is None or explained(file, node):
        return []
    if not working_statements(body) or returns_blank(body):
        return [file.finding(line_of(node), "silent-error", "catch block hides the error")]
    return []


def check_call(file: Source, node: Node, parent: Node | None) -> list[Finding]:
    function = text_of(node.child_by_field_name("function"))
    arguments = node.child_by_field_name("arguments")
    values = statements(arguments) if arguments else []
    if function.endswith(".catch") and values and values[0].type in INLINE:
        body = values[0].child_by_field_name("body")
        empty = body and body.type == "statement_block" and not working_statements(body)
        if (empty or returns_blank(body)) and not explained(file, node):
            return [file.finding(line_of(node), "silent-error", "promise error is dropped")]
    if not file.in_test:
        return []
    is_called = parent is not None and parent.type == "call_expression"
    return check_test(file, node, function, values, is_called)


def check_test(
    file: Source, node: Node, function: str, values: list[Node], is_called: bool
) -> list[Finding]:
    """`is_called`: the node is the first half of a call such as `it.each(rows)("name", …)`."""
    line = line_of(node)
    if TEST_SKIP.match(function) and not is_called:
        return [file.finding(line, "skipped-test", f"{function} hides tests")]
    if not TEST_CALL.match(function) or not values or values[0].type in {"array", "object"}:
        return []
    if any(item.type == "object" and SKIP_OPTION.search(text_of(item)) for item in values):
        return [file.finding(line, "skipped-test", "an option hides this test")]
    bodies = [item.child_by_field_name("body") for item in values if item.type in INLINE]
    if len(values) == 1 and values[0].type in {"string", "template_string"}:
        return [file.finding(line, "skipped-test", "a test without a body never runs")]
    if any(body and body.type == "statement_block" and not statements(body) for body in bodies):
        return [file.finding(line, "empty-body", "this test does nothing")]
    return []
