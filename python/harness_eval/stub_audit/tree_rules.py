"""Rules for TypeScript and Rust, based on Tree-sitter."""

from __future__ import annotations

import re
from collections.abc import Iterator
from functools import lru_cache

import tree_sitter_rust
import tree_sitter_typescript
from tree_sitter import Language, Node, Parser

from harness_eval.stub_audit.model import Finding

TS_FUNCTIONS = {
    "function_declaration",
    "function_expression",
    "generator_function_declaration",
    "method_definition",
    "arrow_function",
}
RUST_MACROS = {"todo", "unimplemented"}
BLANK_TS = {"null", "undefined", "true", "false", '""', "''", "``", "0", "{}", "[]"}
BLANK_RUST = {
    "None",
    "true",
    "false",
    '""',
    "0",
    "()",
    "Ok(())",
    "Vec::new()",
    "String::new()",
    "Default::default()",
}
REASON = re.compile(r"(?i)intentionally empty:\s*\S+")
TEST_SKIP = re.compile(r"^(?:it|test|describe)(?:\.\w+)*\.(?:skip|only|todo|fixme)$")


@lru_cache(maxsize=4)
def parser_for(language: str) -> Parser:
    grammars = {
        "typescript": tree_sitter_typescript.language_typescript,
        "tsx": tree_sitter_typescript.language_tsx,
        "rust": tree_sitter_rust.language,
    }
    return Parser(Language(grammars[language]()))


def walk(node: Node) -> Iterator[Node]:
    stack = [node]
    while stack:
        current = stack.pop()
        yield current
        stack.extend(reversed(current.children))


def text_of(node: Node | None) -> str:
    return node.text.decode("utf-8", errors="replace") if node and node.text else ""


def line_of(node: Node) -> int:
    return node.start_point[0] + 1


def check(path: str, source: str, language: str, *, in_test: bool) -> list[Finding]:
    tree = parser_for(language).parse(source.encode("utf-8"))
    findings: list[Finding] = []
    if tree.root_node.has_error:
        broken = next((n for n in walk(tree.root_node) if n.is_error or n.is_missing), None)
        line = line_of(broken) if broken else 1
        findings.append(Finding(path, line, "syntax", "does not parse"))
    for node in walk(tree.root_node):
        if language == "rust":
            findings += check_rust(path, node, in_test=in_test)
        else:
            findings += check_typescript(path, node, in_test=in_test)
    return findings


def statements(block: Node) -> list[Node]:
    return [child for child in block.named_children if "comment" not in child.type]


def explains_empty(block: Node) -> bool:
    return any("comment" in c.type and REASON.search(text_of(c)) for c in block.named_children)


# TypeScript


def check_typescript(path: str, node: Node, *, in_test: bool) -> list[Finding]:
    if node.type in TS_FUNCTIONS:
        return check_ts_function(path, node, in_test=in_test)
    if node.type == "catch_clause":
        body = node.child_by_field_name("body")
        if body is not None and not statements(body) and not explains_empty(body):
            return [Finding(path, line_of(node), "silent-error", "catch block hides the error")]
    if node.type == "call_expression":
        function = text_of(node.child_by_field_name("function"))
        if in_test and TEST_SKIP.match(function):
            return [Finding(path, line_of(node), "skipped-test", f"{function} hides tests")]
        if function.endswith(".catch") and swallows_rejection(node):
            return [Finding(path, line_of(node), "silent-error", "promise error is dropped")]
    return []


def swallows_rejection(node: Node) -> bool:
    arguments = node.child_by_field_name("arguments")
    handler = arguments.named_children[0] if arguments and arguments.named_children else None
    if handler is None or handler.type != "arrow_function":
        return False
    body = handler.child_by_field_name("body")
    if body is None:
        return False
    if body.type == "statement_block":
        return not statements(body) and not explains_empty(body)
    return text_of(body) in {"undefined", "null", "void 0"}


def check_ts_function(path: str, node: Node, *, in_test: bool) -> list[Finding]:
    body = node.child_by_field_name("body")
    if body is None or body.type != "statement_block":
        return []
    name = text_of(node.child_by_field_name("name")) or "anonymous function"
    inner = statements(body)
    if not inner:
        if in_test or explains_empty(body) or is_property_constructor(node, name):
            return []
        return [Finding(path, line_of(node), "empty-body", f"{name} does nothing")]
    if len(inner) == 1 and inner[0].type == "return_statement" and not in_test:
        values = inner[0].named_children
        blank = not values or text_of(values[0]).strip("()") in BLANK_TS
        if blank and has_used_looking_parameters(node.child_by_field_name("parameters")):
            message = f"{name} ignores its input and returns a fixed blank value"
            return [Finding(path, line_of(node), "placeholder-return", message)]
    return []


def is_property_constructor(node: Node, name: str) -> bool:
    if name != "constructor":
        return False
    parameters = text_of(node.child_by_field_name("parameters"))
    return bool(re.search(r"\b(?:private|public|protected|readonly)\b", parameters))


def has_used_looking_parameters(parameters: Node | None) -> bool:
    if parameters is None:
        return False
    names = []
    for item in parameters.named_children:
        pattern = item.child_by_field_name("pattern")
        names.append(text_of(pattern) if pattern else text_of(item))
    return bool(names) and not all(name.startswith("_") for name in names)


# Rust


def check_rust(path: str, node: Node, *, in_test: bool) -> list[Finding]:
    if node.type == "macro_invocation":
        macro = text_of(node.child_by_field_name("macro"))
        if macro in RUST_MACROS:
            return [Finding(path, line_of(node), "missing-code", f"{macro}! instead of code")]
    if node.type == "attribute_item" and re.match(r"#\[\s*ignore\b", text_of(node)):
        return [Finding(path, line_of(node), "skipped-test", "ignored test never runs")]
    if node.type == "match_arm":
        return check_rust_arm(path, node)
    if node.type == "if_expression":
        return check_rust_if_let(path, node)
    if node.type == "function_item":
        return check_rust_function(path, node, in_test=in_test)
    return []


def check_rust_arm(path: str, node: Node) -> list[Finding]:
    pattern = text_of(node.child_by_field_name("pattern"))
    value = node.child_by_field_name("value")
    if not re.match(r"Err\(\s*_", pattern) or value is None:
        return []
    if value.type == "block":
        hides = not statements(value) and not explains_empty(value)
    else:
        hides = text_of(value) == "()"
    return (
        [Finding(path, line_of(node), "silent-error", "match arm hides the error")] if hides else []
    )


def check_rust_if_let(path: str, node: Node) -> list[Finding]:
    condition = text_of(node.child_by_field_name("condition"))
    body = node.child_by_field_name("consequence")
    if body is None or not re.match(r"let\s+Err\(", condition):
        return []
    if statements(body) or explains_empty(body):
        return []
    return [Finding(path, line_of(node), "silent-error", "`if let Err` hides the error")]


def check_rust_function(path: str, node: Node, *, in_test: bool) -> list[Finding]:
    body = node.child_by_field_name("body")
    if body is None or in_test:
        return []
    name = text_of(node.child_by_field_name("name"))
    inner = statements(body)
    if not inner:
        if explains_empty(body):
            return []
        return [Finding(path, line_of(node), "empty-body", f"fn {name} does nothing")]
    if len(inner) == 1 and text_of(inner[0]) in BLANK_RUST:
        parameters = node.child_by_field_name("parameters")
        names = [
            text_of(item.child_by_field_name("pattern"))
            for item in (parameters.named_children if parameters else [])
            if item.type == "parameter"
        ]
        if names and not all(item.startswith("_") for item in names):
            message = f"fn {name} ignores its input and returns a fixed blank value"
            return [Finding(path, line_of(node), "placeholder-return", message)]
    return []
